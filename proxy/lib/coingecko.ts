export type SupportedFiat = 'USD' | 'TWD' | 'EUR' | 'JPY' | 'SGD'

export const SUPPORTED_FIATS: readonly SupportedFiat[] = ['USD', 'TWD', 'EUR', 'JPY', 'SGD'] as const

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const BASE58_MAP = new Int16Array(128).fill(-1)
for (let i = 0; i < BASE58_ALPHABET.length; i += 1) {
  BASE58_MAP[BASE58_ALPHABET.charCodeAt(i)] = i
}

const UPSTREAM_TIMEOUT_MS = 3200
const QUOTE_CACHE_TTL_MS = 25_000
const FX_CACHE_TTL_MS = 60_000
const MAX_CACHE_ENTRIES = 200
const IP_WINDOW_MS = 60_000
const IP_MAX_REQUESTS = 40
const ALLOWED_QUOTE_PARAMS = new Set(['mint', 'fiat'])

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
  priceSourceTimestamp: string | null
  priceTimestampSource: 'coingecko_upstream' | 'geckoterminal_spot_fetch' | 'fallback_snapshot' | 'unavailable'
  dataSource: 'coingecko_pro' | 'coingecko_demo' | 'coingecko_public' | 'geckoterminal_coingecko' | 'fallback_snapshot'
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

const COINGECKO_ID_BY_MINT: Record<string, string> = {
  SOL: 'solana',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'usd-coin',
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: 'jupiter-exchange-solana',
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: 'bonk',
}

interface TokenUpstreamPrice {
  usd: string | null
  byFiat: Partial<Record<SupportedFiat, string>>
  timestamp: string | null
  volume24hUsd: string | null
}

interface FxSnapshot {
  ratesPerUsd: Record<SupportedFiat, string>
  solUsd: string
  solByFiat: Record<SupportedFiat, string>
  solVolume24hUsd: string | null
  tokensByMint: Record<string, TokenUpstreamPrice>
  timestamp: string | null
  timestampSource: 'coingecko_upstream' | 'fallback_snapshot' | 'unavailable'
  source: 'coingecko_pro' | 'coingecko_demo' | 'coingecko_public' | 'fallback_snapshot'
  isLive: boolean
}

export function resetProxyCachesForTesting(): void {
  quoteCache.clear()
  inflightQuotes.clear()
  fxCache = null
  inflightFx = null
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

function decodeBase58(input: string): Uint8Array | null {
  if (!input || input.length > 64) return null
  let zeros = 0
  while (zeros < input.length && input[zeros] === '1') {
    zeros += 1
  }
  const size = Math.floor(((input.length - zeros) * 733) / 1000) + 1
  const b256 = new Uint8Array(size)
  let length = 0
  for (let i = zeros; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    if (code >= 128) return null
    let carry = BASE58_MAP[code]
    if (carry === -1) return null
    let j = 0
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k -= 1, j += 1) {
      carry += 58 * b256[k]
      b256[k] = carry % 256
      carry = Math.floor(carry / 256)
    }
    length = j
  }
  let it = size - length
  while (it < size && b256[it] === 0) it += 1
  const out = new Uint8Array(zeros + (size - it))
  let idx = zeros
  while (it < size) {
    out[idx++] = b256[it++]
  }
  return out
}

export function getUpstreamMode(): 'coingecko_pro' | 'coingecko_demo' | 'geckoterminal_keyless' {
  const key = process.env.COINGECKO_API_KEY?.trim()
  if (!key) return 'geckoterminal_keyless'
  const tier = (process.env.COINGECKO_API_TIER ?? 'demo').trim().toLowerCase()
  return tier === 'pro' ? 'coingecko_pro' : 'coingecko_demo'
}

export function isValidMintParam(mint: string): boolean {
  if (mint === 'SOL') return true
  const decoded = decodeBase58(mint)
  return decoded !== null && decoded.length === 32
}

export function isValidFiatParam(fiat: string): fiat is SupportedFiat {
  return (SUPPORTED_FIATS as readonly string[]).includes(fiat)
}

export type ParsedQuoteQueryResult =
  { ok: true; mint: string; fiat: SupportedFiat } | { ok: false; status: 400; code: string; error: string }

/**
 * Shared strict query parser used by BOTH Vercel serverless handler and local dev-server.
 * Rejects any unexpected parameter AND rejects duplicate mint/fiat parameters (Seat 7 + ts #15).
 */
export function parseQuoteQueryParams(entries: Iterable<[string, string]>): ParsedQuoteQueryResult {
  const seen = new Map<string, string>()

  for (const [key, rawVal] of entries) {
    if (!ALLOWED_QUOTE_PARAMS.has(key)) {
      return {
        ok: false,
        status: 400,
        code: 'DISALLOWED_QUERY_PARAM',
        error: `Unexpected query parameter "${key}". Only "mint" and "fiat" are accepted.`,
      }
    }
    if (seen.has(key)) {
      return {
        ok: false,
        status: 400,
        code: 'DUPLICATE_QUERY_PARAM',
        error: `Duplicate "${key}" query parameter is not allowed.`,
      }
    }
    seen.set(key, rawVal.trim())
  }

  const mintRaw = seen.get('mint') ?? 'SOL'
  const fiatRaw = (seen.get('fiat') ?? 'USD').toUpperCase()

  if (!isValidMintParam(mintRaw)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_MINT',
      error: 'Invalid "mint" parameter. Expected "SOL" or a valid 32-byte Solana Base58 mint address.',
    }
  }

  if (!isValidFiatParam(fiatRaw)) {
    return {
      ok: false,
      status: 400,
      code: 'INVALID_FIAT',
      error: 'Invalid "fiat" parameter. Supported values: USD, TWD, EUR, JPY, SGD.',
    }
  }

  return { ok: true, mint: mintRaw, fiat: fiatRaw }
}

function setBoundedCache(key: string, value: ProxyQuoteV1, nowMs = Date.now()): void {
  // Evict expired entries first so long-tail queries cannot leak memory.
  for (const [k, entry] of quoteCache.entries()) {
    if (entry.expiresAt <= nowMs) {
      quoteCache.delete(k)
    }
  }
  while (quoteCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = quoteCache.keys().next().value
    if (!oldest) break
    quoteCache.delete(oldest)
  }
  quoteCache.set(key, { value, expiresAt: nowMs + QUOTE_CACHE_TTL_MS })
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

export function multiplyDecimalStrings(a: string, b: string): string {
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
  // Preserve 12 fractional digits to align with mobile BigInt SCALE_DIGITS=12 (tv §2.6).
  const frac = raw.slice(raw.length - scale, raw.length - scale + 12).replace(/0+$/, '')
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

async function fetchJsonWithTimeout(
  url: string,
  headers: Record<string, string>,
): Promise<{ status: number; data: unknown }> {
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

function buildCoinGeckoHeaders(): {
  baseUrl: string
  headers: Record<string, string>
  source: 'coingecko_pro' | 'coingecko_demo' | 'coingecko_public'
} {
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
    const url = `${cg.baseUrl}/simple/price?ids=solana,usd-coin,jupiter-exchange-solana,bonk&vs_currencies=usd,twd,eur,jpy,sgd&include_24hr_vol=true&include_last_updated_at=true`
    try {
      const res = await fetchJsonWithTimeout(url, cg.headers)
      if (res.status === 200 && res.data && typeof res.data === 'object') {
        const body = res.data as Record<string, Record<string, unknown>>
        const sol = body.solana
        const usdc = body['usd-coin']

        // Parse every token's per-fiat prices & timestamps independently of SOL fiat completeness (ts R4 #1).
        const tokensByMint: Record<string, TokenUpstreamPrice> = {}
        const fiatPairs: Array<[SupportedFiat, string]> = [
          ['USD', 'usd'],
          ['TWD', 'twd'],
          ['EUR', 'eur'],
          ['JPY', 'jpy'],
          ['SGD', 'sgd'],
        ]
        for (const [mintKey, cgId] of Object.entries(COINGECKO_ID_BY_MINT)) {
          const entry = body[cgId]
          if (!entry) continue
          const byFiat: Partial<Record<SupportedFiat, string>> = {}
          for (const [fiatCode, field] of fiatPairs) {
            const val = toDecimalString(entry[field])
            if (val) byFiat[fiatCode] = val
          }
          if (Object.keys(byFiat).length > 0) {
            const tsValid =
              typeof entry.last_updated_at === 'number' &&
              Number.isFinite(entry.last_updated_at) &&
              entry.last_updated_at > 0
            tokensByMint[mintKey] = {
              usd: byFiat.USD ?? null,
              byFiat,
              timestamp: tsValid ? new Date((entry.last_updated_at as number) * 1000).toISOString() : null,
              volume24hUsd: toDecimalString(entry.usd_24h_vol),
            }
          }
        }

        const solUsd = toDecimalString(sol?.usd)
        const solTwd = toDecimalString(sol?.twd)
        const solEur = toDecimalString(sol?.eur)
        const solJpy = toDecimalString(sol?.jpy)
        const solSgd = toDecimalString(sol?.sgd)

        if (solUsd || Object.keys(tokensByMint).length > 0) {
          const usdcUsd = toDecimalString(usdc?.usd) ?? '1'
          const deriveRate = (fiatKey: 'twd' | 'eur' | 'jpy' | 'sgd', solFiat: string | null): string => {
            const usdcFiat = toDecimalString(usdc?.[fiatKey])
            if (usdcFiat && usdcUsd) {
              const fromUsdc = divideDecimalStrings(usdcFiat, usdcUsd, 6)
              if (fromUsdc) return fromUsdc
            }
            if (solFiat && solUsd) {
              const fromSol = divideDecimalStrings(solFiat, solUsd, 6)
              if (fromSol) return fromSol
            }
            return FALLBACK_FX_RATES[fiatKey.toUpperCase() as SupportedFiat]
          }

          const hasSolAllFiats = Boolean(solUsd && solTwd && solEur && solJpy && solSgd)
          const hasUpstreamTs =
            hasSolAllFiats &&
            typeof sol?.last_updated_at === 'number' &&
            Number.isFinite(sol.last_updated_at) &&
            sol.last_updated_at > 0
          const effectiveSolUsd = solUsd ?? FALLBACK_TOKENS.SOL.priceUsd
          const ratesPerUsd: Record<SupportedFiat, string> = {
            USD: '1',
            TWD: deriveRate('twd', solTwd),
            EUR: deriveRate('eur', solEur),
            JPY: deriveRate('jpy', solJpy),
            SGD: deriveRate('sgd', solSgd),
          }

          const snapshot: FxSnapshot = {
            ratesPerUsd,
            solUsd: effectiveSolUsd,
            solByFiat: {
              USD: effectiveSolUsd,
              TWD: solTwd ?? multiplyDecimalStrings(effectiveSolUsd, ratesPerUsd.TWD),
              EUR: solEur ?? multiplyDecimalStrings(effectiveSolUsd, ratesPerUsd.EUR),
              JPY: solJpy ?? multiplyDecimalStrings(effectiveSolUsd, ratesPerUsd.JPY),
              SGD: solSgd ?? multiplyDecimalStrings(effectiveSolUsd, ratesPerUsd.SGD),
            },
            solVolume24hUsd: toDecimalString(sol?.usd_24h_vol),
            tokensByMint,
            timestamp: hasUpstreamTs ? new Date((sol.last_updated_at as number) * 1000).toISOString() : null,
            timestampSource: hasUpstreamTs ? 'coingecko_upstream' : 'unavailable',
            source: cg.source,
            isLive: hasUpstreamTs,
          }
          // Only cache FX snapshot when SOL prices & upstream timestamp are complete so partial responses recover immediately.
          if (hasSolAllFiats && hasUpstreamTs) {
            fxCache = { value: snapshot, expiresAt: Date.now() + FX_CACHE_TTL_MS }
          }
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
      solVolume24hUsd: null,
      tokensByMint: {},
      timestamp: null,
      timestampSource: 'fallback_snapshot',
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
    // Never inject hardcoded pool liquidity on fallback snapshots (ts M5).
    topPool: null,
    totalReserveUsd: null,
    volume24hUsd: null,
    priceSourceTimestamp: null,
    priceTimestampSource: 'fallback_snapshot',
    dataSource: 'fallback_snapshot',
    isLive: false,
    staleWarning: reason,
    attribution: {
      text: 'Data provided by CoinGecko',
      url: 'https://www.coingecko.com/en/api',
    },
  }
}

export async function getMarketQuote(
  mint: string,
  fiat: SupportedFiat,
): Promise<{ status: number; body: ProxyQuoteV1 | { error: string; code: string } }> {
  const cacheKey = `${mint}:${fiat}`
  const now = Date.now()
  const cached = quoteCache.get(cacheKey)
  if (cached && cached.expiresAt > now) {
    return { status: 200, body: cached.value }
  }

  let promise = inflightQuotes.get(cacheKey)
  if (!promise) {
    promise = (async (): Promise<ProxyQuoteV1> => {
      // Parallelize FX + onchain pool fetch so cold-cache fits comfortably under mobile 5s timeout (ts #13).
      const onchainTargetMint = mint === 'SOL' ? 'So11111111111111111111111111111111111111112' : mint
      const [fx, token] = await Promise.all([fetchFxSnapshot(), fetchOnchainToken(onchainTargetMint)])

      if (mint === 'SOL') {
        const solHasRequestedFiat = Boolean(fx.tokensByMint.SOL?.byFiat[fiat])
        const isFallback = fx.source === 'fallback_snapshot' || !solHasRequestedFiat
        const poolMissingWarning =
          token.upstreamFailed || !token.topPool ? 'Top wrapped-SOL DEX pool reserve could not be fetched live.' : null
        const staleWarning =
          isFallback || !fx.isLive
            ? !isFallback && fx.timestampSource === 'unavailable'
              ? 'CoinGecko response omitted last_updated_at timestamp; live Rate-Lock signing is disabled.'
              : 'CoinGecko public endpoint rate-limited or omitted SOL price; showing labeled reference snapshot (live Rate-Lock disabled).'
            : poolMissingWarning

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
          // Fallback snapshots must never carry pool reserves; live SOL uses only real pool data (ts #7 + R5 #1).
          topPool: isFallback ? null : token.topPool,
          totalReserveUsd: isFallback ? null : token.totalReserveUsd,
          volume24hUsd: isFallback ? null : (fx.solVolume24hUsd ?? token.volume24hUsd),
          priceSourceTimestamp: isFallback ? null : fx.timestamp,
          priceTimestampSource: isFallback ? 'fallback_snapshot' : fx.timestampSource,
          dataSource: isFallback ? 'fallback_snapshot' : fx.source,
          isLive: !isFallback && fx.isLive,
          staleWarning,
          attribution: {
            text: 'Data provided by CoinGecko',
            url: 'https://www.coingecko.com/en/api',
          },
        }
        if (result.isLive) {
          setBoundedCache(cacheKey, result)
        }
        return result
      }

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
          // Unlisted/404 mints have no token price and cannot be treated as live priced quotes (ts #2).
          priceSourceTimestamp: null,
          priceTimestampSource: 'unavailable',
          dataSource: token.source,
          isLive: false,
          staleWarning: null,
          attribution: {
            text: 'Data provided by CoinGecko',
            url: 'https://www.coingecko.com/en/api',
          },
        }
        setBoundedCache(cacheKey, notFoundResult)
        return notFoundResult
      }

      const cgTokenPrice = fx.tokensByMint[mint] ?? null
      const cgFiatDirect = cgTokenPrice?.byFiat[fiat] ?? null
      const resolvedPriceUsd = cgTokenPrice?.usd ?? token.priceUsd
      const fxRate = fx.ratesPerUsd[fiat]
      const resolvedPriceFiat =
        cgFiatDirect ?? (resolvedPriceUsd ? multiplyDecimalStrings(resolvedPriceUsd, fxRate) : null)

      if ((token.found || cgTokenPrice !== null) && resolvedPriceFiat !== null) {
        // Use the token's own upstream CoinGecko price & last_updated_at when available (SOL/USDC/JUP/BONK);
        // never borrow SOL's last_updated_at for another token (ts #3 + R3 #2).
        const tokenTs = cgTokenPrice?.timestamp ?? null
        const hasRequestedFiatFromCg = cgFiatDirect !== null
        const tokenHasUpstreamTs = tokenTs !== null && hasRequestedFiatFromCg
        const fbMeta = FALLBACK_TOKENS[mint]
        const result: ProxyQuoteV1 = {
          schemaVersion: '1.0',
          network: 'mainnet-beta',
          mint,
          fiat,
          tokenFound: true,
          symbol: token.symbol ?? fbMeta?.symbol ?? null,
          name: token.name ?? fbMeta?.name ?? null,
          decimals: token.decimals ?? fbMeta?.decimals ?? null,
          priceUsd: resolvedPriceUsd,
          priceFiat: resolvedPriceFiat,
          fxRatePerUsd: fxRate,
          topPool: token.topPool,
          totalReserveUsd: token.totalReserveUsd,
          volume24hUsd: cgTokenPrice?.volume24hUsd ?? token.volume24hUsd,
          priceSourceTimestamp: tokenHasUpstreamTs ? tokenTs : null,
          priceTimestampSource: tokenHasUpstreamTs ? 'coingecko_upstream' : 'unavailable',
          dataSource: hasRequestedFiatFromCg ? fx.source : token.source,
          isLive: tokenHasUpstreamTs,
          staleWarning: tokenHasUpstreamTs
            ? null
            : 'Token on-chain spot quote lacks an upstream per-token timestamp; live Rate-Lock signing is disabled for this asset.',
          attribution: {
            text: 'Data provided by CoinGecko',
            url: 'https://www.coingecko.com/en/api',
          },
        }
        if (result.isLive) {
          setBoundedCache(cacheKey, result)
        }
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
