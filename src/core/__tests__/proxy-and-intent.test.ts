import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  checkRateLimit,
  getMarketQuote,
  isValidFiatParam,
  isValidMintParam,
  multiplyDecimalStrings,
  parseQuoteQueryParams,
  resetProxyCachesForTesting,
} from '../../../proxy/lib/coingecko'
import { validateProxyQuoteResponse } from '../../features/linklock/proxy-client'
import {
  assessPoolDepth,
  computeFiatDriftBps,
  computePoolImpactBps,
  divideDecimals,
  evaluateMintAuthenticity,
  formatBpsAsPercent,
  normalizeIncomingLinkLockPath,
  parseDecimalToScaled,
  parseSolanaPayUri,
  scaledToDecimal,
  serializeCanonicalPayload,
  tamperEnvelopeOneDigit,
  encodeSignedEnvelopeUri,
  verifySignedEnvelope,
  encodeBase58,
  utf8ToBytes,
} from '../index'
import type { ProxyQuoteV1, RateLockQuotePayloadV1 } from '../types'

async function makeKeyPair(): Promise<{
  pub: string
  sign: (bytes: Uint8Array) => Promise<Uint8Array>
}> {
  const kp = (await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair
  const raw = new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', kp.publicKey))
  return {
    pub: encodeBase58(raw),
    sign: async (bytes: Uint8Array) =>
      new Uint8Array(await globalThis.crypto.subtle.sign({ name: 'Ed25519' }, kp.privateKey, bytes as BufferSource)),
  }
}

describe('Proxy parameter validation, duplicate rejection, 32-byte mint check & rate limiting', () => {
  it('accepts SOL and valid 32-byte Base58 mints while rejecting 33-byte fake strings', () => {
    expect(isValidMintParam('SOL')).toBe(true)
    expect(isValidMintParam('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toBe(true)
    expect(isValidMintParam('bad-mint')).toBe(false)
    expect(isValidMintParam('1'.repeat(33))).toBe(false) // 33 zero bytes -> must fail!
    expect(isValidMintParam('0OIl11111111111111111111111111111111')).toBe(false)
  })

  it('rejects unexpected PII params and duplicate mint/fiat params consistently', () => {
    const pii = parseQuoteQueryParams([
      ['mint', 'SOL'],
      ['fiat', 'USD'],
      ['recipient', 'vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg'],
    ])
    expect(pii.ok).toBe(false)
    if (!pii.ok) expect(pii.code).toBe('DISALLOWED_QUERY_PARAM')

    const dup = parseQuoteQueryParams([
      ['mint', 'SOL'],
      ['mint', 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'],
    ])
    expect(dup.ok).toBe(false)
    if (!dup.ok) expect(dup.code).toBe('DUPLICATE_QUERY_PARAM')

    const ok = parseQuoteQueryParams([
      ['mint', 'SOL'],
      ['fiat', 'twd'],
    ])
    expect(ok).toEqual({ ok: true, mint: 'SOL', fiat: 'TWD' })
  })

  it('accepts only supported fiat currencies', () => {
    for (const fiat of ['USD', 'TWD', 'EUR', 'JPY', 'SGD']) {
      expect(isValidFiatParam(fiat)).toBe(true)
    }
    expect(isValidFiatParam('BTC')).toBe(false)
    expect(isValidFiatParam('usd')).toBe(false)
  })

  it('enforces per-IP sliding window cap', () => {
    const testIp = `test-ip-${Date.now()}`
    const baseTime = 1_800_000_000_000
    for (let i = 0; i < 40; i += 1) {
      expect(checkRateLimit(testIp, baseTime + i)).toBe(true)
    }
    expect(checkRateLimit(testIp, baseTime + 50)).toBe(false)
    expect(checkRateLimit(testIp, baseTime + 61_000)).toBe(true)
  })
})

describe('Mobile proxy client strict response validation (ts #8)', () => {
  const validQuote: ProxyQuoteV1 = {
    schemaVersion: '1.0',
    network: 'mainnet-beta',
    mint: 'SOL',
    fiat: 'TWD',
    tokenFound: true,
    symbol: 'SOL',
    name: 'Solana',
    decimals: 9,
    priceUsd: '58.91',
    priceFiat: '1937',
    fxRatePerUsd: '32.88',
    topPool: null,
    totalReserveUsd: null,
    volume24hUsd: null,
    priceSourceTimestamp: '2026-12-06T05:00:00.000Z',
    priceTimestampSource: 'coingecko_upstream',
    dataSource: 'coingecko_public',
    isLive: true,
    staleWarning: null,
    attribution: { text: 'Data provided by CoinGecko', url: 'https://www.coingecko.com/en/api' },
  }

  it('accepts valid matching quote and rejects mint/fiat mismatch or fake live fallback', () => {
    expect(validateProxyQuoteResponse(validQuote, 'SOL', 'TWD').ok).toBe(true)
    expect(validateProxyQuoteResponse(validQuote, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'TWD').ok).toBe(false)
    expect(validateProxyQuoteResponse(validQuote, 'SOL', 'USD').ok).toBe(false)
    expect(
      validateProxyQuoteResponse({ ...validQuote, dataSource: 'fallback_snapshot', isLive: true }, 'SOL', 'TWD').ok,
    ).toBe(false)
    expect(validateProxyQuoteResponse({ ...validQuote, isLive: undefined }, 'SOL', 'TWD').ok).toBe(false)
    expect(validateProxyQuoteResponse({ ...validQuote, symbol: 123 as unknown as string }, 'SOL', 'TWD').ok).toBe(false)
    expect(
      validateProxyQuoteResponse({ ...validQuote, topPool: { name: 'SOL/USDC' } as unknown as null }, 'SOL', 'TWD').ok,
    ).toBe(false)
    expect(
      validateProxyQuoteResponse({ ...validQuote, tokenFound: false, priceFiat: null, isLive: true }, 'SOL', 'TWD').ok,
    ).toBe(false)
    expect(validateProxyQuoteResponse({ ...validQuote, priceFiat: '0', isLive: true }, 'SOL', 'TWD').ok).toBe(false)
    // Preserve 12 fractional digits on low-price long-tail tokens (tv §2.6): 0.00000000001 * 1 !== 0
    expect(multiplyDecimalStrings('0.00000000001', '1')).toBe('0.00000000001')
  })
})

describe('Solana Pay spec edge cases & canonical conflict detection (ts #6, #12, tv §2.5)', () => {
  it('rejects scientific notation, excess SOL decimals, duplicate params, and invalid references', () => {
    expect(parseSolanaPayUri('solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=1e-2').ok).toBe(false)
    expect(parseSolanaPayUri('solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=0.1234567891').ok).toBe(false)
    expect(parseSolanaPayUri('solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=1&amount=2').ok).toBe(false)
    expect(parseSolanaPayUri('solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=1&reference=badref').ok).toBe(
      false,
    )
    // Spec allows amount=0 as valid parse (signing UI still requires > 0)
    expect(parseSolanaPayUri('solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=0').ok).toBe(true)
  })

  it('rejects u64 base-unit overflow on SOL amount', () => {
    // 20_000_000_000 SOL * 10^9 > u64 max (18.446e18)
    expect(parseSolanaPayUri('solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=20000000000').ok).toBe(false)
  })

  it('catches canonical USDC mint with conflicting JUP label as SPOOF_MISMATCH', () => {
    const usdcClaimingJup = parseSolanaPayUri(
      'solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=50&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&label=JUP',
    )
    expect(usdcClaimingJup.ok).toBe(true)
    if (usdcClaimingJup.ok) {
      expect(evaluateMintAuthenticity(usdcClaimingJup.value, null).verdict).toBe('SPOOF_MISMATCH')
    }
  })

  it('catches canonical JUP mint disguised with USDC label and fake SPL mint claiming SOL', () => {
    const jupClaimingUsdc = parseSolanaPayUri(
      'solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=100&spl-token=JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN&label=USDC%20Invoice',
    )
    expect(jupClaimingUsdc.ok).toBe(true)
    if (jupClaimingUsdc.ok) {
      expect(evaluateMintAuthenticity(jupClaimingUsdc.value, null).verdict).toBe('SPOOF_MISMATCH')
    }

    const fakeSplClaimingSol = parseSolanaPayUri(
      'solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=2&spl-token=FakeUSDCMint1111111111111111111111111111111&label=SOL%20Transfer',
    )
    expect(fakeSplClaimingSol.ok).toBe(true)
    if (fakeSplClaimingSol.ok) {
      expect(evaluateMintAuthenticity(fakeSplClaimingSol.value, null).verdict).toBe('SPOOF_MISMATCH')
    }
  })
})

describe('Signed money rounding & overflow bounds (ts #16, tv §2.6)', () => {
  it('handles negative floor and negative/negative 12-decimal ceil accurately', () => {
    const negOneHalf = parseDecimalToScaled('-1.5')!
    expect(scaledToDecimal(negOneHalf, 0, 'floor')).toBe('-2')
    expect(scaledToDecimal(negOneHalf, 0, 'ceil')).toBe('-1')
    expect(divideDecimals('-1', '-3', 12, 'ceil')).toBe('0.333333333334')
  })

  it('returns OVERFLOW for extreme pool impact and classifies huge payment as THIN (never DEEP)', () => {
    expect(computeFiatDriftBps('999999999999', '0.000001')).toBeNull()
    expect(computePoolImpactBps('999999999999', '0.000001')).toBe('OVERFLOW')
    expect(formatBpsAsPercent(Number.POSITIVE_INFINITY)).toBe('Out of range')

    const hugePoolAssess = assessPoolDepth('200000000000', {
      schemaVersion: '1.0',
      network: 'mainnet-beta',
      mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      fiat: 'USD',
      tokenFound: true,
      symbol: 'USDC',
      name: 'USD Coin',
      decimals: 6,
      priceUsd: '1',
      priceFiat: '1',
      fxRatePerUsd: '1',
      topPool: { address: 'p', name: 'SOL/USDC', dex: 'orca', reserveUsd: '500000', volume24hUsd: '1000000' },
      totalReserveUsd: '500000',
      volume24hUsd: '1000000',
      priceSourceTimestamp: '2026-12-06T05:00:00.000Z',
      priceTimestampSource: 'coingecko_upstream',
      dataSource: 'coingecko_public',
      isLive: true,
      staleWarning: null,
      attribution: { text: 'Data provided by CoinGecko', url: 'https://www.coingecko.com/en/api' },
    })
    expect(hugePoolAssess.tier).toBe('THIN')
  })

  it('keeps NO_POOL when topPool is null even if totalReserveUsd is populated (tv §2.6)', () => {
    const assess = assessPoolDepth('10', {
      schemaVersion: '1.0',
      network: 'mainnet-beta',
      mint: 'SOL',
      fiat: 'USD',
      tokenFound: true,
      symbol: 'SOL',
      name: 'Solana',
      decimals: 9,
      priceUsd: '60',
      priceFiat: '60',
      fxRatePerUsd: '1',
      topPool: null,
      totalReserveUsd: '900000',
      volume24hUsd: '1000000',
      priceSourceTimestamp: '2026-12-06T05:00:00.000Z',
      priceTimestampSource: 'coingecko_upstream',
      dataSource: 'coingecko_public',
      isLive: true,
      staleWarning: null,
      attribution: { text: 'Data provided by CoinGecko', url: 'https://www.coingecko.com/en/api' },
    })
    expect(assess.tier).toBe('NO_POOL')
    expect(assess.impactBps).toBeNull()
  })
})

describe('Envelope strict decode invariants (ts #2, #3)', () => {
  it('rejects rate_lock with signer !== recipient, zero/negative amounts, or expiresAt <= signedAt', async () => {
    const k1 = await makeKeyPair()
    const k2 = await makeKeyPair()
    const base: RateLockQuotePayloadV1 = {
      schema: 'linklock:v1',
      kind: 'rate_lock',
      signerRole: 'PAYEE_SELF_ATTESTED',
      network: 'devnet',
      isDemo: true,
      signer: k1.pub,
      recipient: k1.pub,
      mint: 'SOL',
      symbol: 'SOL',
      tokenAmount: '0.5',
      fiatCurrency: 'USD',
      fiatAmount: '30',
      unitPriceFiat: '60',
      refundRule: 'FIXED_TOKEN',
      note: null,
      priceSourceTimestamp: '2026-12-06T05:00:00.000Z',
      signedAt: '2026-12-06T05:00:00.000Z',
      expiresAt: '2026-12-06T05:15:00.000Z',
    }

    const signIt = async (p: RateLockQuotePayloadV1) => {
      const msg = serializeCanonicalPayload(p)
      const sig = await k1.sign(utf8ToBytes(msg))
      return encodeSignedEnvelopeUri(msg, sig)
    }

    // Mismatched signer vs recipient -> UNPARSEABLE
    expect(
      (await verifySignedEnvelope(await signIt({ ...base, recipient: k2.pub }), Date.parse('2026-12-06T05:01:00.000Z')))
        .status,
    ).toBe('UNPARSEABLE')
    // Zero tokenAmount -> UNPARSEABLE
    expect(
      (await verifySignedEnvelope(await signIt({ ...base, tokenAmount: '0' }), Date.parse('2026-12-06T05:01:00.000Z')))
        .status,
    ).toBe('UNPARSEABLE')
    // Negative fiatAmount -> UNPARSEABLE
    expect(
      (await verifySignedEnvelope(await signIt({ ...base, fiatAmount: '-10' }), Date.parse('2026-12-06T05:01:00.000Z')))
        .status,
    ).toBe('UNPARSEABLE')
    // expiresAt <= signedAt -> UNPARSEABLE
    expect(
      (
        await verifySignedEnvelope(
          await signIt({ ...base, expiresAt: base.signedAt }),
          Date.parse('2026-12-06T05:01:00.000Z'),
        )
      ).status,
    ).toBe('UNPARSEABLE')

    // Exact expiresAt and before signedAt -> VALID_EXPIRED (half-open [signedAt, expiresAt))
    const validUri = await signIt({ ...base, tokenAmount: '9' })
    expect((await verifySignedEnvelope(validUri, Date.parse(base.expiresAt))).status).toBe('VALID_EXPIRED')
    expect((await verifySignedEnvelope(validUri, Date.parse(base.signedAt) - 1000)).status).toBe('VALID_EXPIRED')

    // Tampering amount "9" produces valid positive "1" -> INVALID_SIGNATURE (never UNPARSEABLE "0")
    const tampered9 = tamperEnvelopeOneDigit(validUri)
    expect(tampered9).not.toBeNull()
    expect((await verifySignedEnvelope(tampered9!, Date.parse('2026-12-06T05:01:00.000Z'))).status).toBe(
      'INVALID_SIGNATURE',
    )
  })
})

describe('Android native intent path normalization', () => {
  it('routes solana: URIs to Guard (/) preserving full URI', () => {
    const uri = 'solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=0.43&label=Coffee'
    expect(normalizeIncomingLinkLockPath(uri)).toEqual({ target: '/', uri })
  })

  it('routes both full and scheme-stripped linklock://v1 URIs to Verify (/verify)', () => {
    const full = 'linklock://v1/eyJhIjoxfQ.abcdef123456'
    expect(normalizeIncomingLinkLockPath(full)).toEqual({ target: '/verify', uri: full })
    expect(normalizeIncomingLinkLockPath('/v1/eyJhIjoxfQ.abcdef123456')).toEqual({
      target: '/verify',
      uri: full,
    })
    expect(normalizeIncomingLinkLockPath('v1/eyJhIjoxfQ.abcdef123456')).toEqual({
      target: '/verify',
      uri: full,
    })
  })

  it('leaves normal app routes untouched', () => {
    expect(normalizeIncomingLinkLockPath('/ratelock')).toEqual({ target: null, uri: null })
  })
})

describe('Proxy getMarketQuote upstream isolation & fallback regression tests (ts R4)', () => {
  beforeEach(() => {
    vi.stubEnv('COINGECKO_API_KEY', '')
    resetProxyCachesForTesting()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    resetProxyCachesForTesting()
  })

  it('preserves live USDC/TWD price and per-token timestamp even when SOL omits SGD and GeckoTerminal price_usd is null', async () => {
    const solTs = 1_796_520_000
    const usdcTs = 1_796_530_000
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input)
        if (url.includes('/simple/price')) {
          return new Response(
            JSON.stringify({
              solana: { usd: 60, twd: 1940, eur: 55, jpy: 9000, last_updated_at: solTs },
              'usd-coin': { usd: 1, twd: 31.35, last_updated_at: usdcTs },
            }),
            { status: 200 },
          )
        }
        return new Response(
          JSON.stringify({
            data: { attributes: { symbol: 'USDC', name: 'USD Coin', decimals: 6, price_usd: null } },
            included: [],
          }),
          { status: 200 },
        )
      }),
    )

    const res = await getMarketQuote('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'TWD')
    expect(res.status).toBe(200)
    expect('isLive' in res.body && res.body.isLive).toBe(true)
    expect('priceFiat' in res.body && res.body.priceFiat).toBe('31.35')
    expect('priceSourceTimestamp' in res.body && res.body.priceSourceTimestamp).toBe(
      new Date(usdcTs * 1000).toISOString(),
    )
  })

  it('labels on-chain USD-only long-tail mint as geckoterminal_coingecko (never coingecko_public)', async () => {
    const longTailMint = 'So11111111111111111111111111111111111111112'
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input)
        if (url.includes('/simple/price')) {
          return new Response(
            JSON.stringify({
              solana: { usd: 60, twd: 1940, eur: 55, jpy: 9000, sgd: 80, last_updated_at: 1_796_530_000 },
            }),
            { status: 200 },
          )
        }
        return new Response(
          JSON.stringify({
            data: { attributes: { symbol: 'FOO', name: 'Foo', decimals: 6, price_usd: '0.94' } },
            included: [],
          }),
          { status: 200 },
        )
      }),
    )

    const res = await getMarketQuote(longTailMint, 'USD')
    expect(res.status).toBe(200)
    expect('dataSource' in res.body && res.body.dataSource).toBe('geckoterminal_coingecko')
    expect('isLive' in res.body && res.body.isLive).toBe(false)
    expect('priceFiat' in res.body && res.body.priceFiat).toBe('0.94')
  })

  it('strips pool reserves from SOL fallback_snapshot even when on-chain pool lookup succeeds', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input)
        if (url.includes('/simple/price')) {
          return new Response('rate limited', { status: 503 })
        }
        return new Response(
          JSON.stringify({
            data: { attributes: { symbol: 'WSOL', total_reserve_in_usd: '750000', price_usd: '60' } },
            included: [
              {
                type: 'pool',
                id: 'pool-1',
                attributes: { address: 'pool1', name: 'SOL/USDC', reserve_in_usd: '750000' },
              },
            ],
          }),
          { status: 200 },
        )
      }),
    )

    const res = await getMarketQuote('SOL', 'USD')
    expect(res.status).toBe(200)
    expect('dataSource' in res.body && res.body.dataSource).toBe('fallback_snapshot')
    expect('isLive' in res.body && res.body.isLive).toBe(false)
    expect('topPool' in res.body && res.body.topPool).toBeNull()
    expect('totalReserveUsd' in res.body && res.body.totalReserveUsd).toBeNull()
  })

  it('marks partial HTTP 200 omitting SOL as fallback_snapshot without caching the degraded FX snapshot', async () => {
    let callCount = 0
    const healthyTs = 1_796_540_000
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL) => {
        const url = String(input)
        if (url.includes('/simple/price')) {
          callCount += 1
          if (callCount === 1) {
            return new Response(
              JSON.stringify({
                'usd-coin': { usd: 1, twd: 31.35, last_updated_at: 1_796_530_000 },
              }),
              { status: 200 },
            )
          }
          return new Response(
            JSON.stringify({
              solana: { usd: 62.5, twd: 1960, eur: 57, jpy: 9300, sgd: 83, last_updated_at: healthyTs },
            }),
            { status: 200 },
          )
        }
        return new Response(
          JSON.stringify({
            data: { attributes: { symbol: 'WSOL', total_reserve_in_usd: '750000', price_usd: '62.5' } },
            included: [
              {
                type: 'pool',
                id: 'pool-1',
                attributes: { address: 'pool1', name: 'SOL/USDC', reserve_in_usd: '750000' },
              },
            ],
          }),
          { status: 200 },
        )
      }),
    )

    const first = await getMarketQuote('SOL', 'USD')
    expect(first.status).toBe(200)
    expect('dataSource' in first.body && first.body.dataSource).toBe('fallback_snapshot')
    expect('isLive' in first.body && first.body.isLive).toBe(false)
    expect('topPool' in first.body && first.body.topPool).toBeNull()

    const second = await getMarketQuote('SOL', 'USD')
    expect(second.status).toBe(200)
    expect('dataSource' in second.body && second.body.dataSource).toBe('coingecko_public')
    expect('isLive' in second.body && second.body.isLive).toBe(true)
    expect('priceFiat' in second.body && second.body.priceFiat).toBe('62.5')
    expect('priceSourceTimestamp' in second.body && second.body.priceSourceTimestamp).toBe(
      new Date(healthyTs * 1000).toISOString(),
    )
  })
})
