export type SupportedFiat = 'USD' | 'TWD' | 'EUR' | 'JPY' | 'SGD'

export const SUPPORTED_FIATS: readonly SupportedFiat[] = ['USD', 'TWD', 'EUR', 'JPY', 'SGD'] as const

const BASE58_MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const UPSTREAM_TIMEOUT_MS = 3500
const QUOTE_CACHE_TTL_MS = 25_000
const FX_CACHE_TTL_MS = 60_000
const IP_WINDOW_MS = 60_000
const IP_MAX_REQUESTS = 40

export interface TopPoolSummary {
  address: string
  name: string
  dex: string
  reserveUsd: string
  volume24hUsd: string | null
}

export interface ProxyQuoteV1 {
  schemaVersion: '1.0'
  network: 'mainnet-beta'
  mint: string
  fiat: SupportedFiat
  tokenFound: boolean
  symbol: string | null
  name: string | null
  decimals: number | null
  priceUsd: string | null
  priceFiat: string | null
  fxRatePerUsd: string
  topPool: TopPoolSummary | null
  totalReserveUsd: string | null
  volume24hUsd: string | null
  priceSourceTimestamp: string
  dataSource:
    | 'coingecko_pro'
    | 'coingecko_demo'
    | 'coingecko_public'
    | 'geckoterminal_coingecko'
    | 'fallback_snapshot'
  isLive: boolean
  staleWarning: string | null
  attribution: {
    text: string
    url: string
  }
}

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

const quoteCache = new Map<string, CacheEntry<ProxyQuoteV1>>()
const inflightQuotes = new Map<string, Promise<ProxyQuoteV1>>()
let fxCache: CacheEntry<FxSnapshot> | null = null
let inflightFx: Promise<FxSnapshot> | null = null
const ipHits = new Map<string, number[]>()

interface FxSnapshot {
  ratesPerUsd: Record<SupportedFiat, string>
  solUsd: string
  solByFiat: Record<SupportedFiat, string>
  solVolume24hUsd: string | null
  timestamp: string
  source: 'coingecko_pro' | 'coingecko_demo' | 'coingecko_public' | 'fallback_snapshot'
  isLive: boolean
}

const FALLBACK_FX_RATES: Record<SupportedFiat, string> = {
  USD: '1',
  TWD: '32.4',
  EUR: '0.92',
  JPY: '151.5',
  SGD: '1.34',
}

interface FallbackTokenInfo {
  symbol: string
  name: string
  decimals: number
  priceUsd: string
  topPool: TopPoolSummary
}

const FALLBACK_TOKENS: Record<string, FallbackTokenInfo> = {
  SOL: {
    symbol: 'SOL',
    name: 'Solana',
    decimals: 9,
    priceUsd: '58.91',
    topPool: {
      address: 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE',
      name: 'SOL / USDC',
      dex: 'Orca Whirlpool',
      reserveUsd: '48500000',
      volume24hUsd: '195000000',
    },
  },
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: {
    symbol: 'USDC',
    name: 'USD Coin',
    decimals: 6,
    priceUsd: '0.9998',
    topPool: {
      address: 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE',
      name: 'SOL / USDC',
      dex: 'Orca Whirlpool',
      reserveUsd: '48500000',
      volume24hUsd: '195000000',
    },
  },
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: {
    symbol: 'JUP',
    name: 'Jupiter',
    decimals: 6,
    priceUsd: '0.1928',
    topPool: {
      address: 'C1MgLjobBoHzKxhJsCuNAober4GNsj75SEnW5d2G754z',
      name: 'JUP / USDC',
      dex: 'Meteora DLMM',
      reserveUsd: '1340000',
      volume24hUsd: '12500000',
    },
  },
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: {
    symbol: 'BONK',
    name: 'Bonk',
    decimals: 5,
    priceUsd: '0.0000245',
    topPool: {
      address: '8QaXeHBrShJTdtN1rWHbp3pDT7X7t58584t7p2n8115L',
      name: 'BONK / SOL',
      dex: 'Raydium',
      reserveUsd: '9100000',
      volume24hUsd: '28600000',
    },
  },
}

export function getUpstreamMode(): 'coingecko_pro' | 'coingecko_demo' | 'geckoterminal_keyless' {
  const key = process.env.COINGECKO_API_KEY?.trim()
  if (!key) return 'geckoterminal_keyless'
  const tier = (process.env.COINGECKO_API_TIER ?? 'demo').trim().toLowerCase()
  return tier === 'pro' ? 'coingecko_pro' : 'coingecko_demo'
}

export function isValidMintParam(mint: string): boolean {
  return mint === 'SOL' || BASE58_MINT_RE.test(mint)
}

export function isValidFiatParam(fiat: string): fiat is SupportedFiat {
  return (SUPPORTED_FIATS as readonly string[]).includes(fiat)
}

export function checkRateLimit(clientKey: string, nowMs = Date.now()): boolean {
  const cutoff = nowMs - IP_WINDOW_MS
  const hits = (ipHits.get(clientKey) ?? []).filter((ts) => ts > cutoff)
  if (hits.length >= IP_MAX_REQUESTS) {
    ipHits.set(clientKey, hits)
    return false
  }
  hits.push(nowMs)
  ipHits.set(clientKey, hits)
  // Keep map bounded in warm serverless instances.
  if (ipHits.size > 500) {
    const oldestKey = ipHits.keys().next().value
    if (oldestKey) ipHits.delete(oldestKey)
  }
  return true
}

function toDecimalString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return null
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed) || parsed < 0) return null
    return expandScientific(trimmed)
  }
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return expandScientific(String(value))
  }
  return null
}

function expandScientific(raw: string): string {
  const lower = raw.toLowerCase()
  if (!lower.includes('e')) return raw
  const [mantissa, expPart] = lower.split('e')
  const exp = Number.parseInt(expPart, 10)
  if (!Number.isFinite(exp)) return raw
  const [intPart, fracPart = ''] = mantissa.split('.')
  const digits = `${intPart}${fracPart}`
  const decimalPos = intPart.length + exp
  if (decimalPos <= 0) {
    return `0.${'0'.repeat(-decimalPos)}${digits}`.replace(/0+$/, '').replace(/\.$/, '') || '0'
  }
  if (decimalPos >= digits.length) {
    return `${digits}${'0'.repeat(decimalPos - digits.length)}`
  }
  return `${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`.replace(/0+$/, '').replace(/\.$/, '')
}

function multiplyDecimalStrings(a: string, b: string): string {
  const parse = (s: string): { n: bigint; scale: number } => {
    const clean = expandScientific(s.trim())
    const [whole, frac = ''] = clean.split('.')
    return {
      n: BigInt(`${whole || '0'}${frac}`),
      scale: frac.length,
    }
  }
  const pa = parse(a)
  const pb = parse(b)
  const prod = pa.n * pb.n
  const scale = pa.scale + pb.scale
  if (scale === 0) return prod.toString()
  const raw = prod.toString().padStart(scale + 1, '0')
  const whole = raw.slice(0, raw.length - scale)
  const frac = raw.slice(raw.length - scale, raw.length - scale + 10).replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : whole
}

function divideDecimalStrings(numerator: string, denominator: string, precision = 8): string | null {
  const parse = (s: string): { n: bigint; scale: number } => {
    const clean = expandScientific(s.trim())
    const [whole, frac = ''] = clean.split('.')
    return {
      n: BigInt(`${whole || '0'}${frac}`),
      scale: frac.length,
    }
  }
  const pn = parse(numerator)
  const pd = parse(denominator)
  if (pd.n === 0n) return null
  const shift = BigInt(precision + pd.scale - pn.scale)
  const scaled = shift >= 0n ? pn.n * 10n ** shift : pn.n / 10n ** -shift
  const q = scaled / pd.n
  const raw = q.toString().padStart(precision + 1, '0')
  const whole = raw.slice(0, raw.length - precision)
  const frac = raw.slice(raw.length - precision).replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : whole
}

async function fetchJsonWithTimeout(url: string, headers: Record<string, string>): Promise<{ status: number; data: unknown }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'LinkLock-Proxy/1.0',
        ...headers,
      },
      signal: controller.signal,
    })
    let data: unknown = null
    try {
      data = await response.json()
    } catch {
      data = null
    }
    return { status: response.status, data }
  } finally {
    clearTimeout(timer)
  }
}

function buildCoinGeckoHeaders(): { baseUrl: string; headers: Record<string, string>; source: 'coingecko_pro' | 'coingecko_demo' | 'coingecko_public' } {
  const key = process.env.COINGECKO_API_KEY?.trim()
  const mode = getUpstreamMode()
  if (key && mode === 'coingecko_pro') {
    return {
      baseUrl: 'https://pro-api.coingecko.com/api/v3',
      headers: { 'x-cg-pro-api-key': key },
      source: 'coingecko_pro',
    }
  }
  if (key && mode === 'coingecko_demo') {
    return {
      baseUrl: 'https://api.coingecko.com/api/v3',
      headers: { 'x-cg-demo-api-key': key },
      source: 'coingecko_demo',
    }
  }
  return {
    baseUrl: 'https://api.coingecko.com/api/v3',
    headers: {},
    source: 'coingecko_public',
  }
}

async function fetchFxSnapshot(): Promise<FxSnapshot> {
  const now = Date.now()
  if (fxCache && fxCache.expiresAt > now) {
    return fxCache.value
  }
  if (inflightFx) {
    return inflightFx
  }

  inflightFx = (async (): Promise<FxSnapshot> => {
    const cg = buildCoinGeckoHeaders()
    const url = `${cg.baseUrl}/simple/price?ids=solana,usd-coin&vs_currencies=usd,twd,eur,jpy,sgd&include_24hr_vol=true&include_last_updated_at=true`
    try {
      const res = await fetchJsonWithTimeout(url, cg.headers)
      if (res.status === 200 && res.data && typeof res.data === 'object') {
        const body = res.data as Record<string, Record<string, unknown>>
        const sol = body.solana
        const usdc = body['usd-coin']
        const solUsd = toDecimalString(sol?.usd)
        const solTwd = toDecimalString(sol?.twd)
        const solEur = toDecimalString(sol?.eur)
        const solJpy = toDecimalString(sol?.jpy)
        const solSgd = toDecimalString(sol?.sgd)

        if (solUsd && solTwd && solEur && solJpy && solSgd) {
          const usdcUsd = toDecimalString(usdc?.usd) ?? '1'
          const deriveRate = (fiatKey: 'twd' | 'eur' | 'jpy' | 'sgd', solFiat: string): string => {
            const usdcFiat = toDecimalString(usdc?.[fiatKey])
            if (usdcFiat && usdcUsd) {
              const fromUsdc = divideDecimalStrings(usdcFiat, usdcUsd, 6)
              if (fromUsdc) return fromUsdc
            }
            return divideDecimalStrings(solFiat, solUsd, 6) ?? FALLBACK_FX_RATES[fiatKey.toUpperCase() as SupportedFiat]
          }

          const lastUpdated =
            typeof sol?.last_updated_at === 'number' && Number.isFinite(sol.last_updated_at)
              ? new Date(sol.last_updated_at * 1000).toISOString()
              : new Date().toISOString()

          const snapshot: FxSnapshot = {
            ratesPerUsd: {
              USD: '1',
              TWD: deriveRate('twd', solTwd),
              EUR: deriveRate('eur', solEur),
              JPY: deriveRate('jpy', solJpy),
              SGD: deriveRate('sgd', solSgd),
            },
            solUsd,
            solByFiat: {
              USD: solUsd,
              TWD: solTwd,
              EUR: solEur,
              JPY: solJpy,
              SGD: solSgd,
            },
            solVolume24hUsd: toDecimalString(sol?.usd_24h_vol),
            timestamp: lastUpdated,
            source: cg.source,
            isLive: true,
          }
          fxCache = { value: snapshot, expiresAt: Date.now() + FX_CACHE_TTL_MS }
          return snapshot
        }
      }
    } catch {
      // Fallback handled below with explicit isLive: false metadata.
    }

    const fallbackSolUsd = FALLBACK_TOKENS.SOL.priceUsd
    return {
      ratesPerUsd: FALLBACK_FX_RATES,
      solUsd: fallbackSolUsd,
      solByFiat: {
        USD: fallbackSolUsd,
        TWD: multiplyDecimalStrings(fallbackSolUsd, FALLBACK_FX_RATES.TWD),
        EUR: multiplyDecimalStrings(fallbackSolUsd, FALLBACK_FX_RATES.EUR),
        JPY: multiplyDecimalStrings(fallbackSolUsd, FALLBACK_FX_RATES.JPY),
        SGD: multiplyDecimalStrings(fallbackSolUsd, FALLBACK_FX_RATES.SGD),
      },
      solVolume24hUsd: FALLBACK_TOKENS.SOL.topPool.volume24hUsd,
      timestamp: new Date().toISOString(),
      source: 'fallback_snapshot',
      isLive: false,
    }
  })().finally(() => {
    inflightFx = null
  })

  return inflightFx
}

function parseTopPoolFromOnchainResponse(included: unknown): TopPoolSummary | null {
  if (!Array.isArray(included)) return null
  let best: TopPoolSummary | null = null
  let bestReserve = -1

  for (const item of included) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (rec.type !== 'pool') continue
    const attrs = rec.attributes as Record<string, unknown> | undefined
    if (!attrs) continue
    const reserveUsd = toDecimalString(attrs.reserve_in_usd)
    const reserveNum = reserveUsd ? Number(reserveUsd) : -1
    if (reserveUsd && reserveNum > bestReserve) {
      bestReserve = reserveNum
      const rels = rec.relationships as Record<string, { data?: { id?: string } }> | undefined
      const vol = attrs.volume_usd as Record<string, unknown> | undefined
      best = {
        address: typeof attrs.address === 'string' ? attrs.address : String(rec.id ?? ''),
        name: typeof attrs.name === 'string' ? attrs.name : 'Solana DEX Pool',
        dex: typeof rels?.dex?.data?.id === 'string' ? rels.dex.data.id : 'solana-dex',
        reserveUsd,
        volume24hUsd: toDecimalString(vol?.h24),
      }
    }
  }
  return best
}

async function fetchOnchainToken(mint: string): Promise<{
  found: boolean
  upstreamFailed: boolean
  status: number
  source: 'coingecko_pro' | 'coingecko_demo' | 'geckoterminal_coingecko'
  symbol: string | null
  name: string | null
  decimals: number | null
  priceUsd: string | null
  totalReserveUsd: string | null
  volume24hUsd: string | null
  topPool: TopPoolSummary | null
}> {
  const mode = getUpstreamMode()
  const key = process.env.COINGECKO_API_KEY?.trim()

  const target: {
    url: string
    headers: Record<string, string>
    source: 'coingecko_pro' | 'coingecko_demo' | 'geckoterminal_coingecko'
  } =
    key && mode === 'coingecko_pro'
      ? {
          url: `https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/${mint}?include=top_pools`,
          headers: { 'x-cg-pro-api-key': key },
          source: 'coingecko_pro',
        }
      : key && mode === 'coingecko_demo'
        ? {
            url: `https://api.coingecko.com/api/v3/onchain/networks/solana/tokens/${mint}?include=top_pools`,
            headers: { 'x-cg-demo-api-key': key },
            source: 'coingecko_demo',
          }
        : {
            url: `https://api.geckoterminal.com/api/v2/networks/solana/tokens/${mint}?include=top_pools`,
            headers: {},
            source: 'geckoterminal_coingecko',
          }

  try {
    const res = await fetchJsonWithTimeout(target.url, target.headers)
    if (res.status === 404) {
      return {
        found: false,
        upstreamFailed: false,
        status: 404,
        source: target.source,
        symbol: null,
        name: null,
        decimals: null,
        priceUsd: null,
        totalReserveUsd: null,
        volume24hUsd: null,
        topPool: null,
      }
    }
    if (res.status === 200 && res.data && typeof res.data === 'object') {
      const root = res.data as {
        data?: { attributes?: Record<string, unknown> }
        included?: unknown
      }
      const attrs = root.data?.attributes
      if (attrs) {
        const vol = attrs.volume_usd as Record<string, unknown> | undefined
        const topPool = parseTopPoolFromOnchainResponse(root.included)
        return {
          found: true,
          upstreamFailed: false,
          status: 200,
          source: target.source,
          symbol: typeof attrs.symbol === 'string' ? attrs.symbol : null,
          name: typeof attrs.name === 'string' ? attrs.name : null,
          decimals: typeof attrs.decimals === 'number' ? attrs.decimals : null,
          priceUsd: toDecimalString(attrs.price_usd),
          totalReserveUsd: toDecimalString(attrs.total_reserve_in_usd) ?? topPool?.reserveUsd ?? null,
          volume24hUsd: toDecimalString(vol?.h24) ?? topPool?.volume24hUsd ?? null,
          topPool,
        }
      }
    }
    return {
      found: false,
      upstreamFailed: true,
      status: res.status,
      source: target.source,
      symbol: null,
      name: null,
      decimals: null,
      priceUsd: null,
      totalReserveUsd: null,
      volume24hUsd: null,
      topPool: null,
    }
  } catch {
    return {
      found: false,
      upstreamFailed: true,
      status: 504,
      source: target.source,
      symbol: null,
      name: null,
      decimals: null,
      priceUsd: null,
      totalReserveUsd: null,
      volume24hUsd: null,
      topPool: null,
    }
  }
}

function buildFallbackQuote(mint: string, fiat: SupportedFiat, reason: string): ProxyQuoteV1 | null {
  const fb = FALLBACK_TOKENS[mint]
  if (!fb) return null
  const fx = FALLBACK_FX_RATES[fiat]
  return {
    schemaVersion: '1.0',
    network: 'mainnet-beta',
    mint,
    fiat,
    tokenFound: true,
    symbol: fb.symbol,
    name: fb.name,
    decimals: fb.decimals,
    priceUsd: fb.priceUsd,
    priceFiat: multiplyDecimalStrings(fb.priceUsd, fx),
    fxRatePerUsd: fx,
    topPool: fb.topPool,
    totalReserveUsd: fb.topPool.reserveUsd,
    volume24hUsd: fb.topPool.volume24hUsd,
    priceSourceTimestamp: new Date().toISOString(),
    dataSource: 'fallback_snapshot',
    isLive: false,
    staleWarning: reason,
    attribution: {
      text: 'Data provided by CoinGecko',
      url: 'https://www.coingecko.com/en/api',
    },
  }
}

export async function getMarketQuote(mint: string, fiat: SupportedFiat): Promise<{ status: number; body: ProxyQuoteV1 | { error: string; code: string } }> {
  const cacheKey = `${mint}:${fiat}`
  const now = Date.now()
  const cached = quoteCache.get(cacheKey)
  if (cached && cached.expiresAt > now) {
    return { status: 200, body: cached.value }
  }

  let promise = inflightQuotes.get(cacheKey)
  if (!promise) {
    promise = (async (): Promise<ProxyQuoteV1> => {
      const fx = await fetchFxSnapshot()

      if (mint === 'SOL') {
        const wsolPool = await fetchOnchainToken('So11111111111111111111111111111111111111112')
        const result: ProxyQuoteV1 = {
          schemaVersion: '1.0',
          network: 'mainnet-beta',
          mint: 'SOL',
          fiat,
          tokenFound: true,
          symbol: 'SOL',
          name: 'Solana',
          decimals: 9,
          priceUsd: fx.solUsd,
          priceFiat: fx.solByFiat[fiat],
          fxRatePerUsd: fx.ratesPerUsd[fiat],
          topPool: wsolPool.topPool ?? FALLBACK_TOKENS.SOL.topPool,
          totalReserveUsd: wsolPool.totalReserveUsd ?? FALLBACK_TOKENS.SOL.topPool.reserveUsd,
          volume24hUsd: fx.solVolume24hUsd ?? wsolPool.volume24hUsd,
          priceSourceTimestamp: fx.timestamp,
          dataSource: fx.source,
          isLive: fx.isLive,
          staleWarning: fx.isLive
            ? null
            : 'CoinGecko public endpoint rate-limited; showing labeled reference snapshot (live rate-lock signing disabled).',
          attribution: {
            text: 'Data provided by CoinGecko',
            url: 'https://www.coingecko.com/en/api',
          },
        }
        quoteCache.set(cacheKey, { value: result, expiresAt: Date.now() + QUOTE_CACHE_TTL_MS })
        return result
      }

      const token = await fetchOnchainToken(mint)
      if (!token.found && !token.upstreamFailed) {
        const notFoundResult: ProxyQuoteV1 = {
          schemaVersion: '1.0',
          network: 'mainnet-beta',
          mint,
          fiat,
          tokenFound: false,
          symbol: null,
          name: null,
          decimals: null,
          priceUsd: null,
          priceFiat: null,
          fxRatePerUsd: fx.ratesPerUsd[fiat],
          topPool: null,
          totalReserveUsd: null,
          volume24hUsd: null,
          priceSourceTimestamp: new Date().toISOString(),
          dataSource: token.source,
          isLive: true,
          staleWarning: null,
          attribution: {
            text: 'Data provided by CoinGecko',
            url: 'https://www.coingecko.com/en/api',
          },
        }
        quoteCache.set(cacheKey, { value: notFoundResult, expiresAt: Date.now() + QUOTE_CACHE_TTL_MS })
        return notFoundResult
      }

      if (token.found && token.priceUsd) {
        const fxRate = fx.ratesPerUsd[fiat]
        const result: ProxyQuoteV1 = {
          schemaVersion: '1.0',
          network: 'mainnet-beta',
          mint,
          fiat,
          tokenFound: true,
          symbol: token.symbol,
          name: token.name,
          decimals: token.decimals,
          priceUsd: token.priceUsd,
          priceFiat: multiplyDecimalStrings(token.priceUsd, fxRate),
          fxRatePerUsd: fxRate,
          topPool: token.topPool,
          totalReserveUsd: token.totalReserveUsd,
          volume24hUsd: token.volume24hUsd,
          priceSourceTimestamp: new Date().toISOString(),
          dataSource: token.source,
          isLive: fx.isLive,
          staleWarning: fx.isLive
            ? null
            : 'FX reference used fallback rate while CoinGecko simple/price was rate-limited.',
          attribution: {
            text: 'Data provided by CoinGecko',
            url: 'https://www.coingecko.com/en/api',
          },
        }
        quoteCache.set(cacheKey, { value: result, expiresAt: Date.now() + QUOTE_CACHE_TTL_MS })
        return result
      }

      const fallback = buildFallbackQuote(
        mint,
        fiat,
        `Upstream market data unavailable (HTTP ${token.status}); showing labeled fallback snapshot.`,
      )
      if (fallback) {
        return fallback
      }

      throw new Error(`UPSTREAM_UNAVAILABLE:${token.status}`)
    })().finally(() => {
      inflightQuotes.delete(cacheKey)
    })
    inflightQuotes.set(cacheKey, promise)
  }

  try {
    const body = await promise
    return { status: 200, body }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Upstream market data unavailable'
    return {
      status: 503,
      body: {
        error: message,
        code: 'UPSTREAM_UNAVAILABLE',
      },
    }
  }
}
