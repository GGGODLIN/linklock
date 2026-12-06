import { bytesToBase64Url, decodeBase58 } from './base58'
import { decodeSignedEnvelopeUri } from './envelope'
import type { VerifyEnvelopeResult } from './types'

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i]
  }
  return diff === 0
}

/**
 * Extracts the 64-byte Ed25519 signature from an MWA `signMessages` result.
 *
 * Per MWA spec (`sign_messages`), wallets return `signed_payload = message || signature`
 * (the exact message bytes followed by the 64-byte Ed25519 signature). Some wrappers
 * return only the raw 64-byte signature. Both are handled strictly:
 * - If length === canonicalBytes.length + 64, verifies the prefix matches canonicalBytes
 *   byte-for-byte before slicing the trailing 64 bytes (Seat 4 Blocker fix).
 * - If length === 64, accepts it (and callers immediately self-verify against signer pubkey).
 * - Any other length or mismatched prefix throws a clear error.
 */
export function extractMwaSignature(signedPayload: Uint8Array, canonicalMessageBytes: Uint8Array): Uint8Array {
  if (signedPayload.length === canonicalMessageBytes.length + 64) {
    const returnedPrefix = signedPayload.subarray(0, canonicalMessageBytes.length)
    if (!bytesEqual(returnedPrefix, canonicalMessageBytes)) {
      throw new Error(
        'MWA wallet returned a signed payload whose message prefix does not match the canonical bytes sent for signing.',
      )
    }
    return new Uint8Array(signedPayload.subarray(canonicalMessageBytes.length))
  }

  if (signedPayload.length === 64) {
    return new Uint8Array(signedPayload)
  }

  throw new Error(
    `Unexpected MWA signMessages byte length: got ${signedPayload.length}, expected ${canonicalMessageBytes.length + 64} (message || 64B sig) or 64.`,
  )
}

/**
 * Verifies an Ed25519 signature offline using explicit `OKP/Ed25519` JWK import.
 *
 * Seat 4 compatibility fix: `react-native-quick-crypto` 1.1.10 can misclassify
 * 32-byte `raw` key imports as X25519 in native HybridKeyObjectHandle, whereas
 * explicit `{ kty: 'OKP', crv: 'Ed25519', x: base64url(pubKey) }` JWK import works
 * strictly as Ed25519 on both Hermes/QuickCrypto and Node WebCrypto.
 */
export async function verifyEd25519Signature(
  signerBase58: string,
  messageBytes: Uint8Array,
  signatureBytes: Uint8Array,
): Promise<boolean> {
  const pubKeyBytes = decodeBase58(signerBase58)
  if (!pubKeyBytes || pubKeyBytes.length !== 32) {
    return false
  }
  if (signatureBytes.length !== 64) {
    return false
  }

  const subtle = globalThis.crypto?.subtle
  if (!subtle) {
    throw new Error('WebCrypto subtle API is unavailable in this runtime.')
  }

  const jwk: JsonWebKey = {
    kty: 'OKP',
    crv: 'Ed25519',
    x: bytesToBase64Url(pubKeyBytes),
    ext: true,
    key_ops: ['verify'],
  }

  const key = await subtle.importKey('jwk', jwk, { name: 'Ed25519' }, false, ['verify'])
  return subtle.verify({ name: 'Ed25519' }, key, signatureBytes as BufferSource, messageBytes as BufferSource)
}

/**
 * 100% offline envelope verification returning 6 distinct states (Seat 5 invariant):
 * VALID | VALID_EXPIRED | INVALID_SIGNATURE | UNSUPPORTED_VERSION | UNPARSEABLE | VERIFIER_ERROR
 */
export async function verifySignedEnvelope(rawInput: string, nowMs = Date.now()): Promise<VerifyEnvelopeResult> {
  const start = Date.now()
  const checkedAtIso = new Date(nowMs).toISOString()

  const decoded = decodeSignedEnvelopeUri(rawInput)
  if (!decoded.ok) {
    return {
      status: decoded.code,
      headline:
        decoded.code === 'UNSUPPORTED_VERSION' ? 'Unsupported Envelope Version' : 'Unparseable LinkLock Payload',
      detail: decoded.message,
      payload: null,
      signatureBase64Url: null,
      canonicalMessage: null,
      expiredByMs: null,
      remainingMs: null,
      checkedAtIso,
      elapsedMs: Date.now() - start,
    }
  }

  let validSig: boolean
  try {
    validSig = await verifyEd25519Signature(decoded.payload.signer, decoded.rawPayloadBytes, decoded.signatureBytes)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown crypto verification error'
    return {
      status: 'VERIFIER_ERROR',
      headline: 'Offline Verifier Error',
      detail: message,
      payload: decoded.payload,
      signatureBase64Url: decoded.signatureBase64Url,
      canonicalMessage: decoded.canonicalMessage,
      expiredByMs: null,
      remainingMs: null,
      checkedAtIso,
      elapsedMs: Date.now() - start,
    }
  }

  if (!validSig) {
    return {
      status: 'INVALID_SIGNATURE',
      headline: 'INVALID SIGNATURE — Payload Tampered or Wrong Signer',
      detail:
        'Ed25519 cryptographic verification failed against the signer public key embedded in this payload. At least one byte was modified after signing.',
      payload: decoded.payload,
      signatureBase64Url: decoded.signatureBase64Url,
      canonicalMessage: decoded.canonicalMessage,
      expiredByMs: null,
      remainingMs: null,
      checkedAtIso,
      elapsedMs: Date.now() - start,
    }
  }

  const signedMs = Date.parse(decoded.payload.signedAt)
  const expiresMs = Date.parse(decoded.payload.expiresAt)
  const deltaMs = expiresMs - nowMs
  // Strict half-open validity interval [signedAt, expiresAt): expired at or after expiresAt (ts M6).
  if (deltaMs <= 0) {
    return {
      status: 'VALID_EXPIRED',
      headline: 'Signature Valid — Quote Expired',
      detail:
        'The Ed25519 signature is authentic and untampered, but the locked quote validity window has passed. Request a fresh quote before paying.',
      payload: decoded.payload,
      signatureBase64Url: decoded.signatureBase64Url,
      canonicalMessage: decoded.canonicalMessage,
      expiredByMs: Math.abs(deltaMs),
      remainingMs: 0,
      checkedAtIso,
      elapsedMs: Date.now() - start,
    }
  }

  if (nowMs < signedMs) {
    return {
      status: 'VALID_EXPIRED',
      headline: 'Signature Valid — Signed Timestamp Is in the Future',
      detail:
        'The Ed25519 signature is authentic, but this quote signedAt timestamp is ahead of your device clock. Check device time before relying on its expiry.',
      payload: decoded.payload,
      signatureBase64Url: decoded.signatureBase64Url,
      canonicalMessage: decoded.canonicalMessage,
      expiredByMs: signedMs - nowMs,
      remainingMs: 0,
      checkedAtIso,
      elapsedMs: Date.now() - start,
    }
  }

  return {
    status: 'VALID',
    headline:
      decoded.payload.kind === 'pre_sign_check'
        ? 'Valid Pre-Sign Receipt (Payment NOT Verified)'
        : 'Valid Offline Rate-Lock Signature',
    detail:
      decoded.payload.kind === 'pre_sign_check'
        ? 'Ed25519 signature verified 100% offline against the embedded signer key. Proves this pre-sign snapshot only — NOT proof of on-chain payment.'
        : 'Ed25519 signature verified 100% offline against the embedded signer/recipient public key (untampered). Confirm the full recipient public key below matches your counterparty.',
    payload: decoded.payload,
    signatureBase64Url: decoded.signatureBase64Url,
    canonicalMessage: decoded.canonicalMessage,
    expiredByMs: null,
    remainingMs: deltaMs,
    checkedAtIso,
    elapsedMs: Date.now() - start,
  }
}
