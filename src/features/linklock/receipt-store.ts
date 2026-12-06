import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { createMMKV } from 'react-native-mmkv'
import type { DiagnosticRecord, SignedEnvelopeRecord } from '@/core'

const STORAGE_KEY = 'linklock:envelopes:v1'
const MAX_HISTORY = 30

const mmkv = createMMKV({ id: 'linklock-storage' })

function loadInitialEnvelopes(): SignedEnvelopeRecord[] {
  try {
    const raw = mmkv.getString(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as SignedEnvelopeRecord[]) : []
  } catch {
    return []
  }
}

export const $signedEnvelopes = atom<SignedEnvelopeRecord[]>(loadInitialEnvelopes())
export const $pendingGuardUri = atom<string | null>(null)
export const $pendingVerifyUri = atom<string | null>(null)
export const $lastDiagnostic = atom<DiagnosticRecord | null>(null)

export function saveSignedEnvelope(record: SignedEnvelopeRecord): void {
  const next = [record, ...$signedEnvelopes.get().filter((r) => r.id !== record.id)].slice(0, MAX_HISTORY)
  $signedEnvelopes.set(next)
  try {
    mmkv.set(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Non-fatal persistence failure; in-memory state remains intact.
  }
}

export function clearSignedEnvelopes(): void {
  $signedEnvelopes.set([])
  try {
    mmkv.remove(STORAGE_KEY)
  } catch {
    // Ignore storage clear errors
  }
}

export function setPendingGuardUri(uri: string | null): void {
  $pendingGuardUri.set(uri)
}

export function setPendingVerifyUri(uri: string | null): void {
  $pendingVerifyUri.set(uri)
}

export function recordDiagnostic(diag: DiagnosticRecord): void {
  $lastDiagnostic.set(diag)
}

export function useSignedEnvelopes(): SignedEnvelopeRecord[] {
  return useStore($signedEnvelopes)
}

export function usePendingGuardUri(): string | null {
  return useStore($pendingGuardUri)
}

export function usePendingVerifyUri(): string | null {
  return useStore($pendingVerifyUri)
}

export function useLastDiagnostic(): DiagnosticRecord | null {
  return useStore($lastDiagnostic)
}
