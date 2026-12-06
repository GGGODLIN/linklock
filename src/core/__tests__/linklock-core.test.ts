import { describe, expect, it } from 'vitest'
import {
  assessPoolDepth,
  base64UrlToBytes,
  bytesToBase64Url,
  computeFiatDriftBps,
  computePoolImpactBps,
  decodeBase58,
  decodeSignedEnvelopeUri,
  encodeBase58,
  encodeSignedEnvelopeUri,
  evaluateMintAuthenticity,
  extractMwaSignature,
  formatBpsAsPercent,
  formatCompactUsd,
  formatFiatDisplay,
  isValidSolanaAddress,
  JUDGE_DEMO_SCENARIOS,
  multiplyDecimals,
  divideDecimals,
  parseSolanaPayUri,
  serializeCanonicalPayload,
  tamperEnvelopeOneDigit,
  utf8ToBytes,
  verifyEd25519Signature,
  verifySignedEnvelope,
} from '../index'
import type { PreSignCheckPayloadV1, ProxyQuoteV1, RateLockQuotePayloadV1 } from '../types'

async function createTestEd25519Identity(): Promise<{
  publicKeyBase58: string
  sign: (messageBytes: Uint8Array) => Promise<Uint8Array>
}> {
  const keyPair = (await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair
  const rawPub = new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', keyPair.publicKey))
  const publicKeyBase58 = encodeBase58(rawPub)
  return {
    publicKeyBase58,
    sign: async (messageBytes: Uint8Array) => {
      const sigBuf = await globalThis.crypto.subtle.sign(
        { name: 'Ed25519' },
        keyPair.privateKey,
        messageBytes as BufferSource,
      )
      return new Uint8Array(sigBuf)
    },
  }
}

describe('Base58 & Base64URL codecs', () => {
  it('round-trips arbitrary 32-byte keys with leading zero bytes', () => {
    const raw = new Uint8Array(32)
    raw[0] = 0
    raw[1] = 0
    raw[2] = 0xab
    raw[31] = 0xff
    const encoded = encodeBase58(raw)
    expect(encoded.startsWith('11')).toBe(true)
    const decoded = decodeBase58(encoded)
    expect(decoded).not.toBeNull()
    expect(Array.from(decoded!)).toEqual(Array.from(raw))
  })

  it('rejects non-Base58 characters (0, O, I, l)', () => {
    expect(decodeBase58('0OIl')).toBeNull()
    expect(isValidSolanaAddress('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toBe(true)
    expect(isValidSolanaAddress('not-a-solana-address')).toBe(false)
  })

  it('round-trips Base64URL safely without padding', () => {
    const sample = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255])
    const b64 = bytesToBase64Url(sample)
    expect(b64).not.toContain('=')
    expect(b64).not.toContain('+')
    expect(b64).not.toContain('/')
    expect(Array.from(base64UrlToBytes(b64)!)).toEqual(Array.from(sample))
  })
})

describe('Exact BigInt money math', () => {
  it('avoids floating-point drift on 0.1 * 0.2 and high-precision prices', () => {
    expect(multiplyDecimals('0.1', '0.2', 6)).toBe('0.02')
    expect(multiplyDecimals('1000000', '0.0000245', 4)).toBe('24.5')
    expect(divideDecimals('850', '1947.14', 6, 'ceil')).toBe('0.436538')
  })

  it('computes signed agreed-fiat drift in basis points accurately', () => {
    expect(computeFiatDriftBps('31.00', '25.00')).toBe(2400) // +24.00%
    expect(computeFiatDriftBps('24.50', '25.00')).toBe(-200) // -2.00%
    expect(computeFiatDriftBps('25.00', '0')).toBeNull()
    expect(formatBpsAsPercent(2400)).toBe('+24.00%')
    expect(formatBpsAsPercent(-200)).toBe('-2.00%')
  })

  it('computes pool impact bps and compact USD formatting', () => {
    expect(computePoolImpactBps('500', '20000')).toBe(250) // 2.50%
    expect(formatCompactUsd('8056871871.29')).toBe('$8.06B')
    expect(formatCompactUsd('1339416.34')).toBe('$1.34M')
    expect(formatCompactUsd('18500')).toBe('$18.5K')
    expect(formatFiatDisplay('1947.14', 'TWD')).toBe('NT$1,947')
    expect(formatFiatDisplay('49.99', 'USD')).toBe('$49.99')
  })
})

describe('Solana Pay URI parser & demo scenarios', () => {
  it('parses every built-in judge demo scenario cleanly', () => {
    for (const demo of JUDGE_DEMO_SCENARIOS) {
      const parsed = parseSolanaPayUri(demo.uri)
      expect(parsed.ok, `demo ${demo.id} failed: ${parsed.ok ? '' : parsed.message}`).toBe(true)
    }
  })

  it('rejects non-solana schemes, invalid amounts, invalid mints, and HTTPS tx requests', () => {
    expect(parseSolanaPayUri('https://example.com').ok).toBe(false)
    expect(parseSolanaPayUri('solana:https://merchant.example/pay').ok).toBe(false)
    expect(parseSolanaPayUri('solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=-5').ok).toBe(false)
    expect(parseSolanaPayUri('solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=1&spl-token=badmint').ok).toBe(
      false,
    )
  })
})

describe('Canonical mint authenticity (honest 3-state verdict) & pool depth', () => {
  const sampleQuote = (overrides: Partial<ProxyQuoteV1>): ProxyQuoteV1 => ({
    schemaVersion: '1.0',
    network: 'mainnet-beta',
    mint: 'SOL',
    fiat: 'USD',
    tokenFound: true,
    symbol: 'SOL',
    name: 'Solana',
    decimals: 9,
    priceUsd: '58.91',
    priceFiat: '58.91',
    fxRatePerUsd: '1',
    topPool: {
      address: 'pool1',
      name: 'SOL / USDC',
      dex: 'orca',
      reserveUsd: '50000000',
      volume24hUsd: '100000000',
    },
    totalReserveUsd: '50000000',
    volume24hUsd: '100000000',
    priceSourceTimestamp: '2026-12-06T04:00:00.000Z',
    priceTimestampSource: 'coingecko_upstream',
    dataSource: 'coingecko_public',
    isLive: true,
    staleWarning: null,
    attribution: { text: 'Data provided by CoinGecko', url: 'https://www.coingecko.com/en/api' },
    ...overrides,
  })

  it('verifies canonical SOL and canonical USDC', () => {
    const parsedSol = parseSolanaPayUri(JUDGE_DEMO_SCENARIOS[0].uri)
    expect(parsedSol.ok).toBe(true)
    if (!parsedSol.ok) return
    expect(evaluateMintAuthenticity(parsedSol.value, sampleQuote({})).verdict).toBe('MATCHES_CANONICAL')

    const parsedUsdc = parseSolanaPayUri(JUDGE_DEMO_SCENARIOS[3].uri)
    expect(parsedUsdc.ok).toBe(true)
    if (!parsedUsdc.ok) return
    expect(
      evaluateMintAuthenticity(
        parsedUsdc.value,
        sampleQuote({ mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', symbol: 'USDC' }),
      ).verdict,
    ).toBe('MATCHES_CANONICAL')
  })

  it('flags spoofed USDC lookalike mint as SPOOF_MISMATCH', () => {
    const parsedSpoof = parseSolanaPayUri(JUDGE_DEMO_SCENARIOS[1].uri)
    expect(parsedSpoof.ok).toBe(true)
    if (!parsedSpoof.ok) return
    const result = evaluateMintAuthenticity(
      parsedSpoof.value,
      sampleQuote({
        mint: parsedSpoof.value.splToken!,
        tokenFound: false,
        symbol: null,
        priceUsd: null,
        topPool: null,
        totalReserveUsd: null,
      }),
    )
    expect(result.verdict).toBe('SPOOF_MISMATCH')
    expect(result.claimedSymbol).toBe('USDC')
  })

  it('labels legitimate unknown long-tail mint neutrally as UNVERIFIED_LONG_TAIL (not spoof)', () => {
    const longTailUri =
      'solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=100&spl-token=So11111111111111111111111111111111111111112&label=Community%20Token&message=100%20FOO'
    const parsed = parseSolanaPayUri(longTailUri)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const result = evaluateMintAuthenticity(
      parsed.value,
      sampleQuote({
        mint: parsed.value.splToken!,
        symbol: 'FOO',
        topPool: { address: 'p', name: 'FOO/SOL', dex: 'raydium', reserveUsd: '12000', volume24hUsd: '5000' },
        totalReserveUsd: '12000',
        priceUsd: '2',
      }),
    )
    expect(result.verdict).toBe('UNVERIFIED_LONG_TAIL')
    const pool = assessPoolDepth(
      '100',
      sampleQuote({
        priceUsd: '2',
        topPool: { address: 'p', name: 'FOO/SOL', dex: 'raydium', reserveUsd: '12000', volume24hUsd: '5000' },
        totalReserveUsd: '12000',
      }),
    )
    expect(pool.tier).toBe('THIN')
    expect(pool.impactBps).toBe(166)
  })
})

describe('MWA signature extraction & OKP/Ed25519 offline verification', () => {
  it('extracts trailing 64-byte signature from MWA message||signature payload and rejects modified prefixes', async () => {
    const id = await createTestEd25519Identity()
    const msgBytes = utf8ToBytes('{"hello":"linklock"}')
    const sigBytes = await id.sign(msgBytes)

    const mwaCombined = new Uint8Array(msgBytes.length + sigBytes.length)
    mwaCombined.set(msgBytes, 0)
    mwaCombined.set(sigBytes, msgBytes.length)

    const extracted = extractMwaSignature(mwaCombined, msgBytes)
    expect(extracted.length).toBe(64)
    expect(await verifyEd25519Signature(id.publicKeyBase58, msgBytes, extracted)).toBe(true)

    const corruptedPrefix = new Uint8Array(mwaCombined)
    corruptedPrefix[0] ^= 0x01
    expect(() => extractMwaSignature(corruptedPrefix, msgBytes)).toThrow(/prefix does not match/i)
  })

  it('verifies valid RateLock & PreSignCheck envelopes offline, detects 1-digit tamper, expiry, wrong signer, and unsupported versions', async () => {
    const id = await createTestEd25519Identity()
    const otherId = await createTestEd25519Identity()
    const nowMs = Date.parse('2026-12-06T05:00:00.000Z')

    const rateLockPayload: RateLockQuotePayloadV1 = {
      schema: 'linklock:v1',
      kind: 'rate_lock',
      signerRole: 'PAYEE_SELF_ATTESTED',
      network: 'devnet',
      isDemo: false,
      signer: id.publicKeyBase58,
      recipient: id.publicKeyBase58,
      mint: 'SOL',
      symbol: 'SOL',
      tokenAmount: '0.436538',
      fiatCurrency: 'TWD',
      fiatAmount: '850',
      unitPriceFiat: '1947.14',
      refundRule: 'FIAT_EQUIVALENT',
      note: 'Face-to-face hardware handoff',
      priceSourceTimestamp: '2026-12-06T04:59:30.000Z',
      signedAt: '2026-12-06T05:00:00.000Z',
      expiresAt: '2026-12-06T05:15:00.000Z',
    }

    const canonical = serializeCanonicalPayload(rateLockPayload)
    const sig = await id.sign(utf8ToBytes(canonical))
    const uri = encodeSignedEnvelopeUri(canonical, sig)

    // 1. Valid within expiry window
    const okRes = await verifySignedEnvelope(uri, nowMs + 60_000)
    expect(okRes.status).toBe('VALID')
    expect(okRes.payload?.kind).toBe('rate_lock')
    expect(okRes.remainingMs).toBe(14 * 60_000)

    // 2. Valid signature, expired quote
    const expRes = await verifySignedEnvelope(uri, nowMs + 20 * 60_000)
    expect(expRes.status).toBe('VALID_EXPIRED')
    expect(expRes.expiredByMs).toBe(5 * 60_000)

    // 3. 1-digit tamper rejected immediately offline
    const tampered = tamperEnvelopeOneDigit(uri)
    expect(tampered).not.toBeNull()
    const tamperRes = await verifySignedEnvelope(tampered!, nowMs + 60_000)
    expect(tamperRes.status).toBe('INVALID_SIGNATURE')

    // 4. Wrong signer key rejected (both signer & recipient changed to otherId so PAYEE_SELF_ATTESTED rule passes decode, then Ed25519 fails!)
    const wrongSignerPayload: RateLockQuotePayloadV1 = {
      ...rateLockPayload,
      signer: otherId.publicKeyBase58,
      recipient: otherId.publicKeyBase58,
    }
    const wrongSignerUri = encodeSignedEnvelopeUri(serializeCanonicalPayload(wrongSignerPayload), sig)
    const wrongSignerRes = await verifySignedEnvelope(wrongSignerUri, nowMs + 60_000)
    expect(wrongSignerRes.status).toBe('INVALID_SIGNATURE')

    // 5. Unsupported version & unparseable
    expect((await verifySignedEnvelope('linklock://v2/abc.def', nowMs)).status).toBe('UNSUPPORTED_VERSION')
    expect((await verifySignedEnvelope('not-a-linklock-uri', nowMs)).status).toBe('UNPARSEABLE')
    expect(decodeSignedEnvelopeUri('linklock://v1/abc.short').ok).toBe(false)

    // 6. PreSignCheck payload includes mandatory UNVERIFIED_PRE_SIGN_ONLY field
    const preSignPayload: PreSignCheckPayloadV1 = {
      schema: 'linklock:v1',
      kind: 'pre_sign_check',
      paymentStatus: 'UNVERIFIED_PRE_SIGN_ONLY',
      network: 'devnet',
      isDemo: true,
      signer: id.publicKeyBase58,
      recipient: 'vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg',
      mint: 'SOL',
      symbol: 'SOL',
      tokenAmount: '0.43',
      fiatCurrency: 'TWD',
      fiatValue: '837.27',
      agreedFiatBudget: '850',
      fiatDriftBps: -149,
      unitPriceFiat: '1947.14',
      mintVerdict: 'MATCHES_CANONICAL',
      poolDepthTier: 'DEEP',
      topPoolReserveUsd: '1872504418.61',
      priceSourceTimestamp: '2026-12-06T04:59:30.000Z',
      signedAt: '2026-12-06T05:00:00.000Z',
      expiresAt: '2026-12-06T05:15:00.000Z',
    }
    const preCanonical = serializeCanonicalPayload(preSignPayload)
    const preSig = await id.sign(utf8ToBytes(preCanonical))
    const preUri = encodeSignedEnvelopeUri(preCanonical, preSig)
    const preRes = await verifySignedEnvelope(preUri, nowMs + 1000)
    expect(preRes.status).toBe('VALID')
    expect(preRes.headline).toContain('Payment NOT Verified')
    expect(preRes.payload?.kind === 'pre_sign_check' && preRes.payload.paymentStatus).toBe('UNVERIFIED_PRE_SIGN_ONLY')
  })
})
