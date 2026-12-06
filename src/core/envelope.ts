import { base64UrlToBytes, bytesToBase64Url, bytesToUtf8, utf8ToBytes } from './base58'
import { isNonNegativeDecimal, isPositiveDecimal } from './money'
import { isValidSolanaAddress } from './solanaPay'
import type {
  CanonicalVerdictCode,
  LinkLockPayloadV1,
  PoolDepthTier,
  PreSignCheckPayloadV1,
  RateLockQuotePayloadV1,
  RefundRule,
  SolanaNetwork,
  SupportedFiat,
} from './types'
import { SUPPORTED_FIATS } from './types'

export const LINKLOCK_URI_PREFIX = 'linklock://v1/'

/**
 * Produces deterministic canonical JSON with fixed field order for Ed25519 signing.
 * Both signing and offline verification run through this exact function (Seat 6 invariant).
 */
export function serializeCanonicalPayload(payload: LinkLockPayloadV1): string {
  if (payload.kind === 'pre_sign_check') {
    const ordered: PreSignCheckPayloadV1 = {
      schema: 'linklock:v1',
      kind: 'pre_sign_check',
      paymentStatus: 'UNVERIFIED_PRE_SIGN_ONLY',
      network: payload.network,
      isDemo: payload.isDemo,
      signer: payload.signer,
      recipient: payload.recipient,
      mint: payload.mint,
      symbol: payload.symbol,
      tokenAmount: payload.tokenAmount,
      fiatCurrency: payload.fiatCurrency,
      fiatValue: payload.fiatValue,
      agreedFiatBudget: payload.agreedFiatBudget,
      fiatDriftBps: payload.fiatDriftBps,
      unitPriceFiat: payload.unitPriceFiat,
      mintVerdict: payload.mintVerdict,
      poolDepthTier: payload.poolDepthTier,
      topPoolReserveUsd: payload.topPoolReserveUsd,
      priceSourceTimestamp: payload.priceSourceTimestamp,
      signedAt: payload.signedAt,
      expiresAt: payload.expiresAt,
    }
    return JSON.stringify(ordered)
  }

  const ordered: RateLockQuotePayloadV1 = {
    schema: 'linklock:v1',
    kind: 'rate_lock',
    signerRole: 'PAYEE_SELF_ATTESTED',
    network: payload.network,
    isDemo: payload.isDemo,
    signer: payload.signer,
    recipient: payload.recipient,
    mint: payload.mint,
    symbol: payload.symbol,
    tokenAmount: payload.tokenAmount,
    fiatCurrency: payload.fiatCurrency,
    fiatAmount: payload.fiatAmount,
    unitPriceFiat: payload.unitPriceFiat,
    refundRule: payload.refundRule,
    note: payload.note,
    priceSourceTimestamp: payload.priceSourceTimestamp,
    signedAt: payload.signedAt,
    expiresAt: payload.expiresAt,
  }
  return JSON.stringify(ordered)
}

export function encodeSignedEnvelopeUri(canonicalMessage: string, signatureBytes: Uint8Array): string {
  const payloadB64 = bytesToBase64Url(utf8ToBytes(canonicalMessage))
  const sigB64 = bytesToBase64Url(signatureBytes)
  return `${LINKLOCK_URI_PREFIX}${payloadB64}.${sigB64}`
}

export type DecodedEnvelopeResult =
  | {
      ok: true
      canonicalMessage: string
      rawPayloadBytes: Uint8Array
      payload: LinkLockPayloadV1
      signatureBytes: Uint8Array
      signatureBase64Url: string
    }
  | {
      ok: false
      code: 'UNPARSEABLE' | 'UNSUPPORTED_VERSION'
      message: string
    }

function isSupportedFiat(val: unknown): val is SupportedFiat {
  return typeof val === 'string' && (SUPPORTED_FIATS as readonly string[]).includes(val)
}

function isNetwork(val: unknown): val is SolanaNetwork {
  return val === 'mainnet-beta' || val === 'devnet' || val === 'testnet'
}

function isVerdict(val: unknown): val is CanonicalVerdictCode {
  return val === 'MATCHES_CANONICAL' || val === 'SPOOF_MISMATCH' || val === 'UNVERIFIED_LONG_TAIL'
}

function isPoolTier(val: unknown): val is PoolDepthTier {
  return val === 'DEEP' || val === 'MODERATE' || val === 'THIN' || val === 'NO_POOL'
}

function isRefundRule(val: unknown): val is RefundRule {
  return val === 'FIXED_TOKEN' || val === 'FIAT_EQUIVALENT'
}

function isIsoDate(val: unknown): val is string {
  return typeof val === 'string' && Number.isFinite(Date.parse(val))
}

function isNonEmptyString(val: unknown): val is string {
  return typeof val === 'string' && val.trim().length > 0
}

function validatePayloadV1(
  obj: unknown,
):
  | { ok: true; payload: LinkLockPayloadV1 }
  | { ok: false; code: 'UNPARSEABLE' | 'UNSUPPORTED_VERSION'; message: string } {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, code: 'UNPARSEABLE', message: 'Envelope payload is not a JSON object.' }
  }
  const rec = obj as Record<string, unknown>

  if (typeof rec.schema === 'string' && rec.schema !== 'linklock:v1') {
    return {
      ok: false,
      code: 'UNSUPPORTED_VERSION',
      message: `Unsupported LinkLock schema "${rec.schema}". This app supports "linklock:v1".`,
    }
  }
  if (rec.schema !== 'linklock:v1') {
    return { ok: false, code: 'UNPARSEABLE', message: 'Missing LinkLock schema header.' }
  }

  if (
    !isNetwork(rec.network) ||
    typeof rec.isDemo !== 'boolean' ||
    !isNonEmptyString(rec.signer) ||
    !isValidSolanaAddress(rec.signer) ||
    !isNonEmptyString(rec.recipient) ||
    !isValidSolanaAddress(rec.recipient) ||
    !isNonEmptyString(rec.mint) ||
    !(rec.mint === 'SOL' || isValidSolanaAddress(rec.mint)) ||
    !isNonEmptyString(rec.symbol) ||
    !isNonEmptyString(rec.tokenAmount) ||
    !isPositiveDecimal(rec.tokenAmount) ||
    !isSupportedFiat(rec.fiatCurrency) ||
    !isNonEmptyString(rec.unitPriceFiat) ||
    !isNonNegativeDecimal(rec.unitPriceFiat) ||
    !isIsoDate(rec.priceSourceTimestamp) ||
    !isIsoDate(rec.signedAt) ||
    !isIsoDate(rec.expiresAt) ||
    Date.parse(rec.expiresAt) <= Date.parse(rec.signedAt)
  ) {
    return {
      ok: false,
      code: 'UNPARSEABLE',
      message:
        'Signed payload is missing required LinkLock fields, has non-positive amounts, or has invalid addresses/timestamps.',
    }
  }

  if (rec.kind === 'pre_sign_check') {
    if (
      rec.paymentStatus !== 'UNVERIFIED_PRE_SIGN_ONLY' ||
      !isNonEmptyString(rec.fiatValue) ||
      !isNonNegativeDecimal(rec.fiatValue) ||
      !(
        rec.agreedFiatBudget === null ||
        (isNonEmptyString(rec.agreedFiatBudget) && isPositiveDecimal(rec.agreedFiatBudget))
      ) ||
      !(rec.fiatDriftBps === null || (typeof rec.fiatDriftBps === 'number' && Number.isFinite(rec.fiatDriftBps))) ||
      !isVerdict(rec.mintVerdict) ||
      !isPoolTier(rec.poolDepthTier) ||
      !(
        rec.topPoolReserveUsd === null ||
        (isNonEmptyString(rec.topPoolReserveUsd) && isNonNegativeDecimal(rec.topPoolReserveUsd))
      )
    ) {
      return { ok: false, code: 'UNPARSEABLE', message: 'Invalid pre_sign_check receipt structure.' }
    }
    return { ok: true, payload: rec as unknown as PreSignCheckPayloadV1 }
  }

  if (rec.kind === 'rate_lock') {
    if (
      rec.signerRole !== 'PAYEE_SELF_ATTESTED' ||
      rec.signer !== rec.recipient ||
      !isNonEmptyString(rec.fiatAmount) ||
      !isPositiveDecimal(rec.fiatAmount) ||
      !isPositiveDecimal(rec.unitPriceFiat) ||
      !isRefundRule(rec.refundRule) ||
      !(rec.note === null || typeof rec.note === 'string')
    ) {
      return {
        ok: false,
        code: 'UNPARSEABLE',
        message:
          'Invalid rate_lock quote structure (PAYEE_SELF_ATTESTED requires signer === recipient and strictly positive amounts).',
      }
    }
    return { ok: true, payload: rec as unknown as RateLockQuotePayloadV1 }
  }

  return {
    ok: false,
    code: 'UNSUPPORTED_VERSION',
    message: `Unsupported LinkLock payload kind "${String(rec.kind)}".`,
  }
}

export function extractLinkLockTokenFromText(rawText: string): string {
  const trimmed = rawText.trim()
  const match = trimmed.match(/linklock:\/\/v\d+\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/i)
  return match ? match[0] : trimmed
}

export function decodeSignedEnvelopeUri(rawInput: string): DecodedEnvelopeResult {
  const token = extractLinkLockTokenFromText(rawInput)
  if (!token) {
    return {
      ok: false,
      code: 'UNPARSEABLE',
      message: 'Paste a linklock://v1/... signed quote or receipt to verify offline.',
    }
  }

  const versionMatch = token.match(/^linklock:\/\/v(\d+)\/(.+)$/i)
  if (!versionMatch) {
    return {
      ok: false,
      code: 'UNPARSEABLE',
      message: 'Input does not match "linklock://v1/<payload>.<signature>" format.',
    }
  }

  const versionNum = versionMatch[1]
  if (versionNum !== '1') {
    return {
      ok: false,
      code: 'UNSUPPORTED_VERSION',
      message: `Envelope URI version "v${versionNum}" is not supported. This app supports v1.`,
    }
  }

  const body = versionMatch[2]
  const dotIdx = body.indexOf('.')
  if (dotIdx <= 0 || dotIdx !== body.lastIndexOf('.')) {
    return {
      ok: false,
      code: 'UNPARSEABLE',
      message: 'Malformed envelope: expected exactly one "." separating payload and signature.',
    }
  }

  const payloadB64 = body.slice(0, dotIdx)
  const sigB64 = body.slice(dotIdx + 1)

  const rawPayloadBytes = base64UrlToBytes(payloadB64)
  const signatureBytes = base64UrlToBytes(sigB64)

  if (!rawPayloadBytes || !signatureBytes) {
    return {
      ok: false,
      code: 'UNPARSEABLE',
      message: 'Envelope contains invalid Base64URL encoding.',
    }
  }

  if (signatureBytes.length !== 64) {
    return {
      ok: false,
      code: 'UNPARSEABLE',
      message: `Ed25519 signature must be 64 bytes (got ${signatureBytes.length} bytes).`,
    }
  }

  let canonicalMessage: string
  let parsedJson: unknown
  try {
    canonicalMessage = bytesToUtf8(rawPayloadBytes)
    parsedJson = JSON.parse(canonicalMessage)
  } catch {
    return {
      ok: false,
      code: 'UNPARSEABLE',
      message: 'Envelope payload is not valid UTF-8 JSON.',
    }
  }

  const validated = validatePayloadV1(parsedJson)
  if (!validated.ok) {
    return validated
  }

  return {
    ok: true,
    canonicalMessage,
    rawPayloadBytes,
    payload: validated.payload,
    signatureBytes,
    signatureBase64Url: sigB64,
  }
}

/**
 * Deterministically alters 1 digit of the tokenAmount inside a signed linklock://v1/... URI
 * while keeping the original Ed25519 signature unchanged — used for the 1-tap offline tamper demo.
 */
export function tamperEnvelopeOneDigit(uri: string): string | null {
  const decoded = decodeSignedEnvelopeUri(uri)
  if (!decoded.ok) return null
  const orig = decoded.payload.tokenAmount
  // Find first digit and replace with a different non-zero digit so positive-amount schema stays valid (ts M6).
  const digitIdx = orig.search(/[0-9]/)
  if (digitIdx === -1) return null
  const currentDigit = Number.parseInt(orig[digitIdx], 10)
  const nextDigit = currentDigit === 9 ? '1' : String(currentDigit + 1)
  const mutatedAmount = `${orig.slice(0, digitIdx)}${nextDigit}${orig.slice(digitIdx + 1)}`
  const mutatedPayload: LinkLockPayloadV1 = {
    ...decoded.payload,
    tokenAmount: mutatedAmount,
  }
  const mutatedCanonical = serializeCanonicalPayload(mutatedPayload)
  return encodeSignedEnvelopeUri(mutatedCanonical, decoded.signatureBytes)
}
