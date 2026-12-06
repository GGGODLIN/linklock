import type { SupportedFiat } from './types'

export const SCALE_DIGITS = 12
const SCALE = 10n ** BigInt(SCALE_DIGITS)
const MAX_SAFE_BPS = 1_000_000_000n // +/- 10,000,000.00%

const DECIMAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/

export function normalizeDecimalString(raw: string): string | null {
  const trimmed = raw.trim().replace(/,/g, '')
  if (!trimmed) return null
  if (/e/i.test(trimmed)) {
    const expanded = expandScientific(trimmed)
    return expanded && DECIMAL_RE.test(expanded) ? expanded : null
  }
  return DECIMAL_RE.test(trimmed) ? trimmed : null
}

function expandScientific(raw: string): string | null {
  const match = raw.match(/^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/)
  if (!match) return null
  const [, sign, intPart, fracPart = '', expStr] = match
  const exp = Number.parseInt(expStr, 10)
  if (!Number.isFinite(exp) || Math.abs(exp) > 36) return null
  const digits = `${intPart}${fracPart}`
  const decPos = intPart.length + exp
  if (decPos <= 0) {
    return `${sign}0.${'0'.repeat(-decPos)}${digits}`
  }
  if (decPos >= digits.length) {
    return `${sign}${digits}${'0'.repeat(decPos - digits.length)}`
  }
  return `${sign}${digits.slice(0, decPos)}.${digits.slice(decPos)}`
}

export function parseDecimalToScaled(raw: string): bigint | null {
  const norm = normalizeDecimalString(raw)
  if (!norm) return null
  const negative = norm.startsWith('-')
  const unsigned = norm.replace(/^[+-]/, '')
  const [wholeRaw, fracRaw = ''] = unsigned.split('.')
  const whole = wholeRaw || '0'
  const paddedFrac = fracRaw.slice(0, SCALE_DIGITS).padEnd(SCALE_DIGITS, '0')
  const val = BigInt(whole) * SCALE + BigInt(paddedFrac)
  return negative ? -val : val
}

export function isPositiveDecimal(raw: string): boolean {
  const scaled = parseDecimalToScaled(raw)
  return scaled !== null && scaled > 0n
}

export function isNonNegativeDecimal(raw: string): boolean {
  const scaled = parseDecimalToScaled(raw)
  return scaled !== null && scaled >= 0n
}

export function scaledToDecimal(
  val: bigint,
  maxDecimals = 6,
  rounding: 'half-up' | 'ceil' | 'floor' = 'half-up',
): string {
  const clampedDecimals = Math.max(0, Math.min(SCALE_DIGITS, maxDecimals))
  const dropDigits = SCALE_DIGITS - clampedDecimals
  const divisor = 10n ** BigInt(dropDigits)

  // Signed division toward zero: val = q * divisor + rem, where rem has same sign as val.
  let q = val / divisor
  const rem = val % divisor

  if (rem !== 0n) {
    if (rounding === 'ceil') {
      if (val > 0n) q += 1n
    } else if (rounding === 'floor') {
      if (val < 0n) q -= 1n
    } else {
      // half-up away from zero on ties
      const absRem = rem < 0n ? -rem : rem
      if (absRem * 2n >= divisor) {
        q += val >= 0n ? 1n : -1n
      }
    }
  }

  const negative = q < 0n
  const absUnits = negative ? -q : q
  const prefix = negative && absUnits > 0n ? '-' : ''

  if (clampedDecimals === 0) {
    return `${prefix}${absUnits.toString()}`
  }

  const raw = absUnits.toString().padStart(clampedDecimals + 1, '0')
  const whole = raw.slice(0, raw.length - clampedDecimals)
  const frac = raw.slice(raw.length - clampedDecimals).replace(/0+$/, '')
  return frac ? `${prefix}${whole}.${frac}` : `${prefix}${whole}`
}

export function multiplyDecimals(a: string, b: string, maxDecimals = 6): string | null {
  const sa = parseDecimalToScaled(a)
  const sb = parseDecimalToScaled(b)
  if (sa === null || sb === null) return null
  const prod = (sa * sb) / SCALE
  return scaledToDecimal(prod, maxDecimals, 'half-up')
}

export function divideDecimals(
  numerator: string,
  denominator: string,
  maxDecimals = 6,
  rounding: 'half-up' | 'ceil' | 'floor' = 'half-up',
): string | null {
  const sn = parseDecimalToScaled(numerator)
  const sd = parseDecimalToScaled(denominator)
  if (sn === null || sd === null || sd === 0n) return null

  const clampedDecimals = Math.max(0, Math.min(SCALE_DIGITS, maxDecimals))
  // Compute directly in target decimal units so there is no double-rounding at maxDecimals === 12.
  const unitFactor = 10n ** BigInt(clampedDecimals)
  let num = sn * unitFactor
  let den = sd
  if (den < 0n) {
    num = -num
    den = -den
  }

  let q = num / den
  const rem = num % den

  if (rem !== 0n) {
    if (rounding === 'ceil') {
      if (num > 0n) q += 1n
    } else if (rounding === 'floor') {
      if (num < 0n) q -= 1n
    } else {
      const absRem = rem < 0n ? -rem : rem
      if (absRem * 2n >= den) {
        q += num >= 0n ? 1n : -1n
      }
    }
  }

  const negative = q < 0n
  const absUnits = negative ? -q : q
  const prefix = negative && absUnits > 0n ? '-' : ''

  if (clampedDecimals === 0) {
    return `${prefix}${absUnits.toString()}`
  }
  const raw = absUnits.toString().padStart(clampedDecimals + 1, '0')
  const whole = raw.slice(0, raw.length - clampedDecimals)
  const frac = raw.slice(raw.length - clampedDecimals).replace(/0+$/, '')
  return frac ? `${prefix}${whole}.${frac}` : `${prefix}${whole}`
}

/**
 * Computes signed drift in basis points (100 bps = 1.00%).
 * Returns null if agreed <= 0 or if result overflows safe representable bounds (prevents Infinity/NaN).
 */
export function computeFiatDriftBps(actualFiat: string, agreedFiat: string): number | null {
  const actual = parseDecimalToScaled(actualFiat)
  const agreed = parseDecimalToScaled(agreedFiat)
  if (actual === null || agreed === null || agreed <= 0n) return null
  const diff = actual - agreed
  const bps = (diff * 10_000n) / agreed
  if (bps > MAX_SAFE_BPS || bps < -MAX_SAFE_BPS) return null
  return Number(bps)
}

export function checkAmountWithinU64(amountStr: string, decimals: number): string | null {
  const norm = normalizeDecimalString(amountStr)
  if (!norm || norm.startsWith('-')) return 'Amount must be a non-negative decimal.'
  const unsigned = norm.replace(/^\+/, '')
  const [whole, frac = ''] = unsigned.split('.')
  if (frac.length > decimals) {
    return `Amount "${amountStr}" has ${frac.length} decimal places, exceeding token precision (${decimals}).`
  }
  const padded = frac.padEnd(decimals, '0')
  const baseUnits = BigInt(`${whole || '0'}${padded}`)
  if (baseUnits > 18_446_744_073_709_551_615n) {
    return `Amount "${amountStr}" exceeds Solana u64 base-unit maximum.`
  }
  return null
}

/**
 * Computes payment size relative to top Solana DEX pool reserve in basis points (100 bps = 1.00%).
 * Returns 'OVERFLOW' when ratio exceeds MAX_SAFE_BPS so risk classification never inverts to DEEP.
 */
export function computePoolImpactBps(paymentUsd: string, reserveUsd: string): number | 'OVERFLOW' | null {
  const pay = parseDecimalToScaled(paymentUsd)
  const res = parseDecimalToScaled(reserveUsd)
  if (pay === null || res === null || res <= 0n || pay < 0n) return null
  const bps = (pay * 10_000n) / res
  if (bps > MAX_SAFE_BPS) return 'OVERFLOW'
  return Number(bps)
}

const FIAT_SYMBOLS: Record<SupportedFiat, string> = {
  USD: '$',
  TWD: 'NT$',
  EUR: '€',
  JPY: '¥',
  SGD: 'S$',
}

const FIAT_DECIMALS: Record<SupportedFiat, number> = {
  USD: 2,
  TWD: 0,
  EUR: 2,
  JPY: 0,
  SGD: 2,
}

export function formatFiatDisplay(amountStr: string, fiat: SupportedFiat): string {
  const scaled = parseDecimalToScaled(amountStr)
  if (scaled === null) return `${FIAT_SYMBOLS[fiat]}—`
  const decimals = FIAT_DECIMALS[fiat]
  const abs = scaled < 0n ? -scaled : scaled
  const sign = scaled < 0n ? '-' : ''
  const dropDigits = SCALE_DIGITS - decimals
  const divisor = 10n ** BigInt(dropDigits)
  let units = abs / divisor
  const rem = abs % divisor
  if (rem * 2n >= divisor) units += 1n

  const raw = units.toString().padStart(decimals + 1, '0')
  const whole = decimals === 0 ? raw : raw.slice(0, raw.length - decimals)
  const frac = decimals === 0 ? '' : raw.slice(raw.length - decimals)
  const withCommas = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return decimals === 0
    ? `${sign}${FIAT_SYMBOLS[fiat]}${withCommas}`
    : `${sign}${FIAT_SYMBOLS[fiat]}${withCommas}.${frac}`
}

export function formatCompactUsd(amountStr: string | null): string {
  if (!amountStr) return 'No pool data'
  const scaled = parseDecimalToScaled(amountStr)
  if (scaled === null) return 'No pool data'
  const billion = 1_000_000_000n * SCALE
  const million = 1_000_000n * SCALE
  const thousand = 1_000n * SCALE

  if (scaled >= billion) {
    return `$${scaledToDecimal((scaled * SCALE) / billion, 2)}B`
  }
  if (scaled >= million) {
    return `$${scaledToDecimal((scaled * SCALE) / million, 2)}M`
  }
  if (scaled >= thousand) {
    return `$${scaledToDecimal((scaled * SCALE) / thousand, 1)}K`
  }
  return `$${scaledToDecimal(scaled, 2)}`
}

export function formatBpsAsPercent(bps: number): string {
  if (!Number.isFinite(bps)) return 'Out of range'
  const sign = bps > 0 ? '+' : bps < 0 ? '-' : ''
  const abs = Math.abs(Math.trunc(bps))
  const whole = Math.floor(abs / 100)
  const frac = String(abs % 100).padStart(2, '0')
  return `${sign}${whole}.${frac}%`
}
