import Ionicons from '@expo/vector-icons/Ionicons'
import * as Clipboard from 'expo-clipboard'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import {
  formatBpsAsPercent,
  formatCompactUsd,
  formatFiatDisplay,
  tamperEnvelopeOneDigit,
  verifySignedEnvelope,
} from '@/core'
import type { DiagnosticRecord, VerifyEnvelopeResult } from '@/core'
import { CoinGeckoAttribution } from '@/features/linklock/coingecko-attribution'
import { DiagnosticsCard } from '@/features/linklock/diagnostics-card'
import { logLinkLockDiagnostic } from '@/features/linklock/proxy-client'
import {
  $pendingVerifyUri,
  clearSignedEnvelopes,
  recordDiagnostic,
  setPendingVerifyUri,
  useSignedEnvelopes,
} from '@/features/linklock/receipt-store'

export default function VerifyScreen() {
  const history = useSignedEnvelopes()

  const [inputUri, setInputUri] = useState(() => $pendingVerifyUri.get() ?? '')
  const [originalUri, setOriginalUri] = useState<string | null>(() => $pendingVerifyUri.get())
  const [isTampered, setIsTampered] = useState(false)
  const [result, setResult] = useState<VerifyEnvelopeResult | null>(null)
  const [diagnostic, setDiagnostic] = useState<DiagnosticRecord | null>(null)
  const [clipboardError, setClipboardError] = useState<string | null>(null)

  const [verifiedUri, setVerifiedUri] = useState<string | null>(null)

  // Monotonic sequence guard prevents slow async verifications from overwriting newer results (ts #1).
  const verifySeqRef = useRef(0)

  const runOfflineVerify = useCallback(async (uri: string, preserveAsOriginal = true) => {
    const seq = verifySeqRef.current + 1
    verifySeqRef.current = seq
    const trimmed = uri.trim()
    setInputUri(trimmed)
    // Immediately clear previous verification result on any input switch so stale [VALID] never flashes (ts #1).
    setResult(null)
    setVerifiedUri(null)
    setClipboardError(null)
    if (preserveAsOriginal) {
      setOriginalUri(trimmed)
      setIsTampered(false)
    }

    if (!trimmed) {
      return
    }

    const res = await verifySignedEnvelope(trimmed)
    if (verifySeqRef.current !== seq) return
    setResult(res)
    setVerifiedUri(trimmed)

    const diag: DiagnosticRecord = {
      opId: `verify-${Date.now().toString(36)}`,
      stage: 'offline_ed25519_verify',
      source: 'local_device_zero_network',
      ok: res.status === 'VALID',
      errorCode: res.status === 'VALID' ? null : res.status,
      elapsedMs: res.elapsedMs,
      timestamp: res.checkedAtIso,
    }
    logLinkLockDiagnostic(diag)
    setDiagnostic(diag)
    recordDiagnostic(diag)
  }, [])

  // Subscribe to incoming linklock:// intents or tab handoffs via async callbacks (React Compiler clean).
  useEffect(() => {
    const initial = $pendingVerifyUri.get()
    if (initial) {
      setPendingVerifyUri(null)
      void Promise.resolve().then(() => runOfflineVerify(initial, true))
    }
    return $pendingVerifyUri.listen((uri) => {
      if (!uri) return
      setPendingVerifyUri(null)
      void runOfflineVerify(uri, true)
    })
  }, [runOfflineVerify])

  // Auto-recheck displayed VALID quote bound to its exact verifiedUri & absolute expiresAt timestamp (ts #1).
  useEffect(() => {
    if (result?.status !== 'VALID' || !result.payload || !verifiedUri) return
    const targetUri = verifiedUri
    const targetTampered = isTampered
    const expiresMs = Date.parse(result.payload.expiresAt)
    const remaining = Math.max(0, expiresMs - Date.now())
    const waitMs = Math.min(remaining + 250, 2_147_000_000)
    const timer = setTimeout(
      () => {
        void runOfflineVerify(targetUri, !targetTampered)
      },
      Math.max(250, waitMs),
    )
    return () => clearTimeout(timer)
  }, [result, verifiedUri, isTampered, runOfflineVerify])

  async function handlePasteAndVerify() {
    // Claim monotonic op sequence & clear stale result BEFORE awaiting clipboard so slow reads cannot overwrite newer selections (ts R3 #1).
    const pasteSeq = verifySeqRef.current + 1
    verifySeqRef.current = pasteSeq
    setResult(null)
    setVerifiedUri(null)
    setOriginalUri(null)
    setIsTampered(false)
    setClipboardError(null)
    try {
      const text = await Clipboard.getStringAsync()
      if (verifySeqRef.current !== pasteSeq) return
      if (!text.trim()) {
        setClipboardError('Clipboard is empty.')
        return
      }
      await runOfflineVerify(text.trim(), true)
    } catch {
      if (verifySeqRef.current !== pasteSeq) return
      setClipboardError('Unable to read clipboard on this device.')
    }
  }

  async function handleToggleTamper() {
    if (isTampered && originalUri) {
      await runOfflineVerify(originalUri, true)
      return
    }
    const base = originalUri ?? inputUri
    const tampered = tamperEnvelopeOneDigit(base)
    if (!tampered) return
    setOriginalUri(base)
    setIsTampered(true)
    await runOfflineVerify(tampered, false)
  }

  const statusTone =
    result?.status === 'VALID'
      ? {
          box: 'border-emerald-500/50 bg-emerald-500/15',
          title: 'text-emerald-800 dark:text-emerald-200',
          icon: 'checkmark-circle' as const,
          color: '#10B981',
        }
      : result?.status === 'VALID_EXPIRED'
        ? {
            box: 'border-amber-500/50 bg-amber-500/15',
            title: 'text-amber-800 dark:text-amber-200',
            icon: 'time' as const,
            color: '#F59E0B',
          }
        : {
            box: 'border-red-500/50 bg-red-500/15',
            title: 'text-red-800 dark:text-red-200',
            icon: 'close-circle' as const,
            color: '#EF4444',
          }

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1 }}>
      <View className="flex-1 bg-neutral-50 dark:bg-neutral-950">
        <ScrollView className="flex-1" contentContainerClassName="gap-3.5 px-4 pb-8 pt-2" style={{ flex: 1 }}>
          {/* Offline Airplane-Mode Banner */}
          <View className="rounded-2xl border border-indigo-500/30 bg-indigo-500/10 p-3.5">
            <View className="flex-row items-center gap-2">
              <Ionicons color="#6366F1" name="airplane" size={18} />
              <Text className="text-sm font-bold text-indigo-800 dark:text-indigo-200">
                100% Offline Ed25519 Verifier
              </Text>
            </View>
            <Text className="mt-1 text-xs text-indigo-700 dark:text-indigo-300">
              Works in Airplane Mode with zero wallet connection and zero network calls. Paste any signed LinkLock quote
              or receipt below.
            </Text>
          </View>

          {/* Input & Controls */}
          <View className="gap-2.5 rounded-2xl border border-neutral-200 bg-white p-3.5 dark:border-neutral-800 dark:bg-neutral-900">
            <View className="flex-row flex-wrap gap-2">
              <Pressable
                className="flex-1 items-center rounded-xl bg-emerald-600 py-2.5"
                onPress={() => void handlePasteAndVerify()}
              >
                <Text className="text-xs font-bold text-white">Paste & Verify</Text>
              </Pressable>
              {(() => {
                const lastQuote = history.find((item) => item.payload.kind === 'rate_lock')
                if (!lastQuote) return null
                return (
                  <Pressable
                    className="flex-1 items-center rounded-xl border border-neutral-300 bg-neutral-100 py-2.5 dark:border-neutral-700 dark:bg-neutral-800"
                    onPress={() => void runOfflineVerify(lastQuote.uri, true)}
                  >
                    <Text className="text-xs font-bold text-neutral-900 dark:text-neutral-100">
                      Verify Last Signed Quote
                    </Text>
                  </Pressable>
                )
              })()}
            </View>

            <TextInput
              autoCapitalize="none"
              autoCorrect={false}
              className="max-h-[96px] min-h-[64px] rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 font-mono text-[11px] text-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
              multiline
              onChangeText={(val) => {
                // Immediately invalidate stale verification result & tamper baseline on edit (ts #1).
                verifySeqRef.current += 1
                setInputUri(val)
                setOriginalUri(null)
                setVerifiedUri(null)
                setIsTampered(false)
                setResult(null)
                setClipboardError(null)
              }}
              placeholder="linklock://v1/<base64url-payload>.<ed25519-signature>"
              placeholderTextColor="#737373"
              scrollEnabled
              style={{ maxHeight: 96 }}
              value={inputUri}
            />

            {clipboardError ? <Text className="text-xs font-medium text-amber-600">{clipboardError}</Text> : null}

            <View className="flex-row gap-2">
              <Pressable
                className="flex-1 items-center rounded-xl bg-neutral-900 py-2 dark:bg-white"
                onPress={() => void runOfflineVerify(inputUri, true)}
              >
                <Text className="text-xs font-bold text-white dark:text-neutral-950">Verify Offline</Text>
              </Pressable>
              {result?.payload ? (
                <Pressable
                  className={`flex-1 items-center rounded-xl border py-2 ${
                    isTampered ? 'border-emerald-500 bg-emerald-500/15' : 'border-red-500/50 bg-red-500/10'
                  }`}
                  onPress={() => void handleToggleTamper()}
                >
                  <Text
                    className={`text-xs font-bold ${
                      isTampered ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'
                    }`}
                  >
                    {isTampered ? 'Restore Original' : 'Tamper 1 Digit (Test)'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>

          {/* Verification Verdict Card */}
          {result ? (
            <View className="gap-3 rounded-2xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
              <View className={`rounded-xl border p-3.5 ${statusTone.box}`}>
                <View className="flex-row items-center gap-2">
                  <Ionicons color={statusTone.color} name={statusTone.icon} size={22} />
                  <Text className={`flex-1 text-sm font-extrabold ${statusTone.title}`}>
                    [{result.status}] {result.headline}
                  </Text>
                </View>
                <Text className={`mt-1.5 text-xs leading-4 ${statusTone.title}`}>{result.detail}</Text>
              </View>

              {result.payload ? (
                <View className="gap-2 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
                  <View className="flex-row flex-wrap gap-1.5">
                    <View className="rounded-full bg-neutral-200 px-2 py-0.5 dark:bg-neutral-800">
                      <Text className="text-[11px] font-bold text-neutral-800 dark:text-neutral-200">
                        {result.payload.kind === 'pre_sign_check'
                          ? 'PRE-SIGN CHECK ONLY · PAYMENT NOT VERIFIED'
                          : 'SIGNED BY PAYEE WALLET (SELF-ATTESTED)'}
                      </Text>
                    </View>
                    <View className="rounded-full bg-indigo-500/15 px-2 py-0.5">
                      <Text className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300">
                        {result.payload.network}
                      </Text>
                    </View>
                    {result.payload.isDemo ? (
                      <View className="rounded-full bg-amber-500/20 px-2 py-0.5">
                        <Text className="text-[11px] font-bold text-amber-800 dark:text-amber-200">DEMO DATA</Text>
                      </View>
                    ) : null}
                  </View>

                  <View className="mt-1 gap-1.5">
                    <Row
                      label="Signed Amount"
                      value={`${result.payload.tokenAmount} ${result.payload.symbol}`}
                      strong
                    />
                    <Row
                      label={result.payload.kind === 'rate_lock' ? 'Locked Fiat Total' : 'Checked Fiat Value'}
                      value={formatFiatDisplay(
                        result.payload.kind === 'rate_lock' ? result.payload.fiatAmount : result.payload.fiatValue,
                        result.payload.fiatCurrency,
                      )}
                      strong
                    />
                    <Row
                      label="Unit Rate"
                      value={`${formatFiatDisplay(result.payload.unitPriceFiat, result.payload.fiatCurrency)} / ${result.payload.symbol}`}
                    />
                    {result.payload.kind === 'rate_lock' ? (
                      <Row
                        label="Refund Basis"
                        value={
                          result.payload.refundRule === 'FIAT_EQUIVALENT'
                            ? 'Fiat Equivalent Value'
                            : 'Fixed Token Quantity'
                        }
                      />
                    ) : (
                      <>
                        <Row label="Mint Verdict" value={result.payload.mintVerdict} />
                        <Row
                          label="Top Pool Reserve"
                          value={`${result.payload.poolDepthTier} (${formatCompactUsd(result.payload.topPoolReserveUsd)})`}
                        />
                        <Row
                          label="Agreed Budget Drift"
                          value={
                            result.payload.fiatDriftBps !== null
                              ? formatBpsAsPercent(result.payload.fiatDriftBps)
                              : 'Not compared'
                          }
                        />
                      </>
                    )}
                    <Row
                      label="Price Timestamp"
                      value={new Date(result.payload.priceSourceTimestamp).toLocaleString()}
                    />
                    <Row label="Expires At" value={new Date(result.payload.expiresAt).toLocaleString()} />
                    <Row label="Verify Latency" value={`${result.elapsedMs} ms (0 network calls)`} />
                  </View>

                  {/* Full selectable public keys & mint for counterparty verification (ts #2) */}
                  <View className="mt-1 gap-1 border-t border-neutral-200 pt-2 dark:border-neutral-800">
                    <FullAddressRow label="Signer Pubkey" value={result.payload.signer} />
                    <FullAddressRow label="Recipient Address" value={result.payload.recipient} />
                    <FullAddressRow label="Asset Mint" value={result.payload.mint} />
                  </View>
                </View>
              ) : null}

              {/* Visible CoinGecko attribution wherever market data appears (tv §2.3) */}
              <CoinGeckoAttribution />
            </View>
          ) : null}

          {/* Saved Offline History (MMKV) */}
          <View className="gap-2 rounded-2xl border border-neutral-200 bg-white p-3.5 dark:border-neutral-800 dark:bg-neutral-900">
            <View className="flex-row items-center justify-between">
              <Text className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                Saved Offline Envelopes ({history.length})
              </Text>
              {history.length > 0 ? (
                <Pressable onPress={() => clearSignedEnvelopes()}>
                  <Text className="text-xs font-medium text-red-500">Clear</Text>
                </Pressable>
              ) : null}
            </View>

            {history.length === 0 ? (
              <Text className="py-2 text-xs text-neutral-500">
                Sign a Pre-Sign Receipt in Guard or a Rate-Lock Quote in RateLock — it saves locally here for offline
                verification in Airplane Mode.
              </Text>
            ) : (
              history.map((item) => (
                <Pressable
                  className="flex-row items-center justify-between rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2.5 dark:border-neutral-800 dark:bg-neutral-950"
                  key={item.id}
                  onPress={() => void runOfflineVerify(item.uri, true)}
                >
                  <View className="flex-1 gap-0.5">
                    <Text className="text-xs font-bold text-neutral-900 dark:text-neutral-100">
                      {item.payload.kind === 'rate_lock' ? 'Rate-Lock' : 'Pre-Sign Check'} · {item.payload.tokenAmount}{' '}
                      {item.payload.symbol}
                    </Text>
                    <Text className="text-[11px] text-neutral-500">
                      {formatFiatDisplay(
                        item.payload.kind === 'rate_lock' ? item.payload.fiatAmount : item.payload.fiatValue,
                        item.payload.fiatCurrency,
                      )}{' '}
                      · {new Date(item.createdAt).toLocaleTimeString()}
                    </Text>
                  </View>
                  <Ionicons color="#10B981" name="chevron-forward" size={16} />
                </Pressable>
              ))
            )}

            {/* Visible CoinGecko attribution whenever saved market envelopes are shown (tv §2.3) */}
            {history.length > 0 ? <CoinGeckoAttribution /> : null}
          </View>

          <DiagnosticsCard diagnostic={diagnostic} />
        </ScrollView>
      </View>
    </SafeAreaView>
  )
}

function Row({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <View className="flex-row items-center justify-between gap-3">
      <Text className="text-xs text-neutral-500 dark:text-neutral-400">{label}</Text>
      <Text
        className={`text-right text-xs ${strong ? 'font-bold text-neutral-950 dark:text-white' : 'text-neutral-800 dark:text-neutral-200'}`}
      >
        {value}
      </Text>
    </View>
  )
}

function FullAddressRow({ label, value }: { label: string; value: string }) {
  return (
    <View className="gap-0.5">
      <Text className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400">{label}</Text>
      <Text className="font-mono text-[11px] text-neutral-800 dark:text-neutral-200" selectable>
        {value}
      </Text>
    </View>
  )
}
