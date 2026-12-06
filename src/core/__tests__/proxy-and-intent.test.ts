import { describe, expect, it } from 'vitest'
import { checkRateLimit, isValidFiatParam, isValidMintParam } from '../../../proxy/lib/coingecko'
import { normalizeIncomingLinkLockPath } from '../solanaPay'

describe('Proxy parameter validation & rate limiting (Seat 2 & Seat 7)', () => {
  it('accepts SOL and valid Solana Base58 mints while rejecting invalid strings', () => {
    expect(isValidMintParam('SOL')).toBe(true)
    expect(isValidMintParam('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')).toBe(true)
    expect(isValidMintParam('bad-mint')).toBe(false)
    expect(isValidMintParam('0OIl11111111111111111111111111111111')).toBe(false)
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
    // After 60s window expires, requests succeed again.
    expect(checkRateLimit(testIp, baseTime + 61_000)).toBe(true)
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
