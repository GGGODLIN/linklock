import { decodeBase58 } from './base58'
import { normalizeDecimalString, parseDecimalToScaled } from './money'
import type { ParsedSolanaPayUri } from './types'

export function isValidSolanaAddress(value: string): boolean {
  const decoded = decodeBase58(value.trim())
  return decoded !== null && decoded.length === 32
}

export type ParseSolanaPayResult =
  | { ok: true; value: ParsedSolanaPayUri }
  | { ok: false; code: 'EMPTY' | 'INVALID_SCHEME' | 'INVALID_RECIPIENT' | 'INVALID_AMOUNT' | 'INVALID_MINT' | 'UNSUPPORTED_TRANSACTION_REQUEST'; message: string }

/**
 * Single Solana Pay transfer request parser shared across Android ACTION_VIEW,
 * clipboard paste, and built-in demo scenarios.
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
      message: 'Payment links must start with "solana:". Signed quotes starting with "linklock://" belong in the Verify tab.',
    }
  }

  const withoutScheme = trimmed.slice('solana:'.length)
  if (/^https?:/i.test(withoutScheme)) {
    return {
      ok: false,
      code: 'UNSUPPORTED_TRANSACTION_REQUEST',
      message: 'Interactive Solana Pay HTTPS transaction requests are not inspected by LinkLock v1; transfer links (solana:<address>?...) are supported.',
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
  let amount: string | null = null
  const amountRaw = params.get('amount')?.[0]
  if (amountRaw !== undefined && amountRaw !== '') {
    const norm = normalizeDecimalString(amountRaw)
    const scaled = norm ? parseDecimalToScaled(norm) : null
    if (!norm || scaled === null || scaled <= 0n) {
      return {
        ok: false,
        code: 'INVALID_AMOUNT',
        message: `Invalid payment amount "${amountRaw}". Expected a positive decimal number.`,
      }
    }
    amount = norm.replace(/^\+/, '')
  }

  let splToken: string | null = null
  const splRaw = params.get('spl-token')?.[0]
  if (splRaw !== undefined && splRaw !== '') {
    if (!isValidSolanaAddress(splRaw)) {
      return {
        ok: false,
        code: 'INVALID_MINT',
        message: 'spl-token parameter is not a valid 32-byte Solana Base58 mint address.',
      }
    }
    splToken = splRaw
  }

  const references = (params.get('reference') ?? []).filter((r) => isValidSolanaAddress(r))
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
