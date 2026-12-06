import type { useMobileWallet } from '@wallet-ui/react-native-kit'
import {
  bytesToBase64Url,
  encodeSignedEnvelopeUri,
  extractMwaSignature,
  serializeCanonicalPayload,
  utf8ToBytes,
  verifyEd25519Signature,
} from '@/core'
import type { DiagnosticRecord, LinkLockPayloadV1, SignedEnvelopeRecord } from '@/core'
import { logLinkLockDiagnostic } from './proxy-client'

export interface SignLinkLockResult {
  record: SignedEnvelopeRecord
  diagnostic: DiagnosticRecord
}

/**
 * Signs a canonical linklock:v1 payload through Mobile Wallet Adapter (`signMessages`),
 * extracts the trailing 64-byte Ed25519 signature per MWA spec (verifying exact message prefix),
 * and immediately self-verifies locally offline via OKP/Ed25519 JWK before returning (Seat 4 + Seat 5).
 */
export async function signLinkLockPayload({
  payload,
  signMessages,
}: {
  payload: LinkLockPayloadV1
  signMessages: ReturnType<typeof useMobileWallet>['signMessages']
}): Promise<SignLinkLockResult> {
  const start = Date.now()
  const opId = `sign-${Date.now().toString(36)}`
  const canonicalMessage = serializeCanonicalPayload(payload)
  const canonicalBytes = utf8ToBytes(canonicalMessage)

  let signedPayload: Uint8Array | undefined
  try {
    signedPayload = await signMessages(canonicalBytes)
  } catch (err) {
    const diag: DiagnosticRecord = {
      opId,
      stage: 'mwa_sign_message',
      source: 'mwa',
      ok: false,
      errorCode: 'MWA_SIGN_FAILED',
      elapsedMs: Date.now() - start,
      timestamp: new Date().toISOString(),
    }
    logLinkLockDiagnostic(diag)
    throw err
  }

  if (!signedPayload) {
    const diag: DiagnosticRecord = {
      opId,
      stage: 'mwa_sign_message',
      source: 'mwa',
      ok: false,
      errorCode: 'EMPTY_MWA_RESULT',
      elapsedMs: Date.now() - start,
      timestamp: new Date().toISOString(),
    }
    logLinkLockDiagnostic(diag)
    throw new Error('Wallet adapter returned an empty signature payload.')
  }

  const signatureBytes = extractMwaSignature(signedPayload, canonicalBytes)

  // Mandatory local self-verification before displaying or sharing any receipt/quote (Seat 5).
  const verified = await verifyEd25519Signature(payload.signer, canonicalBytes, signatureBytes)
  if (!verified) {
    const diag: DiagnosticRecord = {
      opId,
      stage: 'local_self_verify',
      source: 'ed25519_jwk',
      ok: false,
      errorCode: 'SELF_VERIFY_FAILED',
      elapsedMs: Date.now() - start,
      timestamp: new Date().toISOString(),
    }
    logLinkLockDiagnostic(diag)
    throw new Error(
      'Local Ed25519 self-verification failed for the returned MWA signature. Refusing to emit an unverified envelope.',
    )
  }

  const uri = encodeSignedEnvelopeUri(canonicalMessage, signatureBytes)
  const record: SignedEnvelopeRecord = {
    id: `${payload.kind}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    uri,
    payload,
    signatureBase64Url: bytesToBase64Url(signatureBytes),
    canonicalMessage,
    createdAt: new Date().toISOString(),
  }

  const diagnostic: DiagnosticRecord = {
    opId,
    stage: 'mwa_sign_and_self_verify',
    source: 'ed25519_jwk',
    ok: true,
    errorCode: null,
    elapsedMs: Date.now() - start,
    timestamp: new Date().toISOString(),
  }
  logLinkLockDiagnostic(diagnostic)
  return { record, diagnostic }
}
