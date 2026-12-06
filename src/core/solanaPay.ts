import { decodeBase58 } from './base58'
import { findCanonicalByMint } from './registry'
import type { ParsedSolanaPayUri } from './types'

const MAX_U64 = 18_446_744_073_709_551_615n
// Solana Pay spec forbids scientific notation and signs in `amount`.
const SOLANA_PAY_AMOUNT_RE = /^\d+(?:\.\d+)?$/
const SINGLE_VALUE_KEYS = new Set(['amount', 'spl-token', 'label', 'message', 'memo'])

export function isValidSolanaAddress(value: string): boolean {
  const decoded = decodeBase58(value.trim())
  return decoded !== null && decoded.length === 32
}

export type ParseSolanaPayResult =
  | { ok: true; value: ParsedSolanaPayUri }
  | {
      ok: false
      code:
        | 'EMPTY'
        | 'INVALID_SCHEME'
        | 'INVALID_RECIPIENT'
        | 'INVALID_AMOUNT'
        | 'INVALID_MINT'
        | 'INVALID_REFERENCE'
        | 'DUPLICATE_PARAM'
        | 'UNSUPPORTED_TRANSACTION_REQUEST'
      message: string
    }

function checkBaseUnitBounds(amountStr: string, decimals: number): string | null {
  const [whole, frac = ''] = amountStr.split('.')
  if (frac.length > decimals) {
    return `Amount "${amountStr}" has ${frac.length} decimal places, exceeding token precision (${decimals}).`
  }
  const padded = frac.padEnd(decimals, '0')
  const baseUnits = BigInt(`${whole}${padded}`)
  if (baseUnits > MAX_U64) {
    return `Amount "${amountStr}" exceeds Solana u64 base-unit maximum.`
  }
  return null
}

/**
 * Single Solana Pay transfer request parser shared across Android ACTION_VIEW,
 * clipboard paste, and built-in demo scenarios. Strictly follows Solana Pay spec.
 */
export function parseSolanaPayUri(rawInput: string): ParseSolanaPayResult {
  const trimmed = rawInput.trim()
  if (!trimmed) {
    return { ok: false, code: 'EMPTY', message: 'Paste or open a solana: payment link to inspect.' }
  }

  if (!/^solana:/i.test(trimmed)) {
    return {
      ok: false,
      code: 'INVALID_SCHEME',
      message:
        'Payment links must start with "solana:". Signed quotes starting with "linklock://" belong in the Verify tab.',
    }
  }

  const withoutScheme = trimmed.slice('solana:'.length)
  if (/^https?:/i.test(withoutScheme)) {
    return {
      ok: false,
      code: 'UNSUPPORTED_TRANSACTION_REQUEST',
      message:
        'Interactive Solana Pay HTTPS transaction requests are not inspected by LinkLock v1; transfer links (solana:<address>?...) are supported.',
    }
  }

  const qIndex = withoutScheme.indexOf('?')
  const recipientRaw = (qIndex === -1 ? withoutScheme : withoutScheme.slice(0, qIndex)).replace(/^\/\//, '').trim()
  const queryString = qIndex === -1 ? '' : withoutScheme.slice(qIndex + 1)

  if (!isValidSolanaAddress(recipientRaw)) {
    return {
      ok: false,
      code: 'INVALID_RECIPIENT',
      message: 'Recipient is not a valid 32-byte Solana Base58 address.',
    }
  }

  const params = parseQueryString(queryString)

  for (const key of SINGLE_VALUE_KEYS) {
    const vals = params.get(key)
    if (vals && vals.length > 1) {
      return {
        ok: false,
        code: 'DUPLICATE_PARAM',
        message: `Duplicate "${key}" parameter is forbidden by the Solana Pay specification.`,
      }
    }
  }

  let splToken: string | null = null
  const splRaw = params.get('spl-token')?.[0]
  if (splRaw !== undefined) {
    if (!splRaw || !isValidSolanaAddress(splRaw)) {
      return {
        ok: false,
        code: 'INVALID_MINT',
        message: 'spl-token parameter is not a valid 32-byte Solana Base58 mint address.',
      }
    }
    splToken = splRaw
  }

  let amount: string | null = null
  const amountRaw = params.get('amount')?.[0]
  if (amountRaw !== undefined) {
    if (!SOLANA_PAY_AMOUNT_RE.test(amountRaw)) {
      return {
        ok: false,
        code: 'INVALID_AMOUNT',
        message: `Invalid Solana Pay amount "${amountRaw}". Expected a non-negative plain decimal (no signs or scientific notation).`,
      }
    }
    const canonical = findCanonicalByMint(splToken ?? 'SOL')
    if (canonical) {
      const boundErr = checkBaseUnitBounds(amountRaw, canonical.decimals)
      if (boundErr) {
        return { ok: false, code: 'INVALID_AMOUNT', message: boundErr }
      }
    } else if ((amountRaw.split('.')[1]?.length ?? 0) > 12) {
      return {
        ok: false,
        code: 'INVALID_AMOUNT',
        message: `Amount "${amountRaw}" exceeds maximum supported precision (12 decimal places).`,
      }
    }
    amount = amountRaw
  }

  const rawReferences = params.get('reference') ?? []
  const references: string[] = []
  for (const ref of rawReferences) {
    if (!isValidSolanaAddress(ref)) {
      return {
        ok: false,
        code: 'INVALID_REFERENCE',
        message: `Invalid reference public key "${ref}". Solana Pay requires 32-byte Base58 reference keys.`,
      }
    }
    references.push(ref)
  }

  const label = params.get('label')?.[0] ?? null
  const message = params.get('message')?.[0] ?? null
  const memo = params.get('memo')?.[0] ?? null

  return {
    ok: true,
    value: {
      rawUri: trimmed,
      recipient: recipientRaw,
      amount,
      splToken,
      references,
      label,
      message,
      memo,
      isNativeSol: splToken === null,
    },
  }
}

function parseQueryString(query: string): Map<string, string[]> {
  const map = new Map<string, string[]>()
  if (!query) return map
  for (const part of query.split('&')) {
    if (!part) continue
    const eq = part.indexOf('=')
    const rawKey = eq === -1 ? part : part.slice(0, eq)
    const rawVal = eq === -1 ? '' : part.slice(eq + 1)
    let key: string
    let val: string
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, ' '))
      val = decodeURIComponent(rawVal.replace(/\+/g, ' '))
    } catch {
      key = rawKey
      val = rawVal
    }
    const existing = map.get(key)
    if (existing) {
      existing.push(val)
    } else {
      map.set(key, [val])
    }
  }
  return map
}

export function normalizeIncomingLinkLockPath(rawPath: string): {
  target: '/' | '/verify' | null
  uri: string | null
} {
  const trimmed = rawPath.trim()
  if (!trimmed) return { target: null, uri: null }

  if (/^solana:/i.test(trimmed)) {
    return { target: '/', uri: trimmed }
  }

  if (/^linklock:\/\/v\d+\//i.test(trimmed)) {
    return { target: '/verify', uri: trimmed }
  }

  // Expo Router strips the registered app scheme ("linklock://") before calling redirectSystemPath.
  const strippedMatch = trimmed.match(/^\/?(v\d+\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/i)
  if (strippedMatch) {
    return { target: '/verify', uri: `linklock://${strippedMatch[1]}` }
  }

  return { target: null, uri: null }
}
