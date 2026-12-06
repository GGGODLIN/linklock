import Ionicons from '@expo/vector-icons/Ionicons'
import { getPrimarySkrDomain } from '@solana-mobile/skr-domain'
import type { Address } from '@solana/kit'
import { useQuery } from '@tanstack/react-query'
import { useMobileWallet } from '@wallet-ui/react-native-kit'
import * as Clipboard from 'expo-clipboard'
import { useRouter } from 'expo-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import {
  assessPoolDepth,
  computeFiatDriftBps,
  evaluateMintAuthenticity,
  formatBpsAsPercent,
  formatCompactUsd,
  formatFiatDisplay,
  isPositiveDecimal,
  JUDGE_DEMO_SCENARIOS,
  multiplyDecimals,
  parseSolanaPayUri,
  SUPPORTED_FIATS,
} from '@/core'
import type {
  DiagnosticRecord,
  PreSignCheckPayloadV1,
  SignedEnvelopeRecord,
  SolanaNetwork,
  SupportedFiat,
} from '@/core'
import { useAppCluster } from '@/features/cluster/data-access/cluster-provider'
import { CoinGeckoAttribution } from '@/features/linklock/coingecko-attribution'
import { DiagnosticsCard } from '@/features/linklock/diagnostics-card'
import { signLinkLockPayload } from '@/features/linklock/mwa-sign'
import { fetchMarketQuote } from '@/features/linklock/proxy-client'
import {
  $pendingGuardUri,
  recordDiagnostic,
  saveSignedEnvelope,
  setPendingGuardUri,
  setPendingVerifyUri,
} from '@/features/linklock/receipt-store'
import { WalletHeaderBar } from '@/features/linklock/wallet-header-bar'
import { mainnetRpc } from '@/features/wallet/data-access/mainnet-rpc'
import { ellipsify } from '@/features/wallet/util/ellipsify'

const SKR_TIMEOUT_MS = 2000

function mapClusterToNetwork(clusterId: string): SolanaNetwork {
  if (clusterId === 'solana:mainnet') return 'mainnet-beta'
  if (clusterId === 'solana:testnet') return 'testnet'
  return 'devnet'
}

export default function GuardScreen() {
  const router = useRouter()
  const { account, connect, signMessages } = useMobileWallet()
  const { cluster } = useAppCluster()

  const [rawUri, setRawUri] = useState(() => $pendingGuardUri.get() ?? JUDGE_DEMO_SCENARIOS[0].uri)
  const [selectedFiat, setSelectedFiat] = useState<SupportedFiat>(JUDGE_DEMO_SCENARIOS[0].defaultFiat)
  const [agreedBudget, setAgreedBudget] = useState(() =>
    $pendingGuardUri.get() ? '' : JUDGE_DEMO_SCENARIOS[0].defaultAgreedBudget,
  )
  const [activeSourceLabel, setActiveSourceLabel] = useState<string>(() =>
    $pendingGuardUri.get() ? 'Intercepted via Android ACTION_VIEW' : 'Demo: Safe SOL',
  )
  const [isDemoScenario, setIsDemoScenario] = useState<boolean>(() => !$pendingGuardUri.get())

  const [signing, setSigning] = useState(false)
  const [signError, setSignError] = useState<string | null>(null)
  const [signNotice, setSignNotice] = useState<string | null>(null)
  const [signedState, setSignedState] = useState<{ key: string; record: SignedEnvelopeRecord } | null>(null)
  const [signDiagnostic, setSignDiagnostic] = useState<DiagnosticRecord | null>(null)
  const [copiedBanner, setCopiedBanner] = useState<string | null>(null)

  // Opt-in recipient .skr lookup state (ts #9 + M4: distinguishes RPC error so retry stays visible).
  const [skrLookupState, setSkrLookupState] = useState<{
    recipient: string
    domain: string | null
    checked: boolean
    rpcError: boolean
  } | null>(null)
  const [resolvingSkr, setResolvingSkr] = useState(false)

  const parsedResult = useMemo(() => parseSolanaPayUri(rawUri), [rawUri])
  const parsed = parsedResult.ok ? parsedResult.value : null
  const activeMint = parsed ? (parsed.splToken ?? 'SOL') : null

  const quoteQuery = useQuery({
    queryKey: ['linklock-quote', activeMint, selectedFiat],
    enabled: Boolean(activeMint),
    staleTime: 20_000,
    queryFn: async () => {
      const res = await fetchMarketQuote(activeMint!, selectedFiat)
      recordDiagnostic(res.diagnostic)
      return res
    },
  })

  const quote = quoteQuery.data?.quote ?? null
  const quoteError = quoteQuery.data?.error ?? null
  const loadingQuote = quoteQuery.isFetching
  const diagnostic = signDiagnostic ?? quoteQuery.data?.diagnostic ?? null

  // Include signer pubkey & quote version in snapshotKey so account switches or refreshes invalidate stale receipts (ts M3).
  const snapshotKey = `${rawUri.trim()}|${selectedFiat}|${agreedBudget.trim()}|${cluster.id}|${account?.address ?? ''}|${quoteQuery.dataUpdatedAt}`
  const latestSnapshotKeyRef = useRef(snapshotKey)
  useEffect(() => {
    latestSnapshotKeyRef.current = snapshotKey
  }, [snapshotKey])

  const signedRecord = signedState && signedState.key === snapshotKey ? signedState.record : null

  // Subscribe to incoming warm/cold Android ACTION_VIEW solana: intents via nanostore callback.
  useEffect(() => {
    if ($pendingGuardUri.get()) {
      setPendingGuardUri(null)
    }
    return $pendingGuardUri.listen((uri) => {
      if (!uri) return
      setRawUri(uri)
      setAgreedBudget('')
      setActiveSourceLabel('Intercepted via Android ACTION_VIEW')
      setIsDemoScenario(false)
      setSignedState(null)
      setSignError(null)
      setSignNotice(null)
      setPendingGuardUri(null)
    })
  }, [])

  const currentRecipientSkr =
    parsed && skrLookupState && skrLookupState.recipient === parsed.recipient ? skrLookupState : null

  const authenticity = useMemo(() => {
    if (!parsed) return null
    return evaluateMintAuthenticity(parsed, quote)
  }, [parsed, quote])

  const poolDepth = useMemo(() => {
    if (!parsed) return null
    return assessPoolDepth(parsed.amount, quote)
  }, [parsed, quote])

  // Preserve full 12-decimal fixed-point precision for drift calculation (tv §2.6).
  const computedFiatValue = useMemo(() => {
    if (!parsed?.amount || !quote?.priceFiat) return null
    return multiplyDecimals(parsed.amount, quote.priceFiat, 12)
  }, [parsed, quote])

  const driftBps = useMemo(() => {
    if (!computedFiatValue || !agreedBudget.trim()) return null
    return computeFiatDriftBps(computedFiatValue, agreedBudget.trim())
  }, [computedFiatValue, agreedBudget])

  // Seat 5 + ts #2 + ts M1: require valid priced quote & u64 base-unit bounds before allowing signing.
  const canSignReason = useMemo(() => {
    if (!parsed || !authenticity || !poolDepth) return 'Enter a valid solana: payment link first.'
    if (!parsed.amount || !isPositiveDecimal(parsed.amount)) {
      return 'Payment link must include a positive amount to seal a pre-sign receipt.'
    }
    if (loadingQuote) return 'Waiting for CoinGecko proxy response...'
    if (
      !quote ||
      !quote.tokenFound ||
      !quote.priceFiat ||
      !isPositiveDecimal(quote.priceFiat) ||
      !computedFiatValue ||
      !isPositiveDecimal(computedFiatValue)
    ) {
      return 'Unpriced mint or unavailable quote — cannot seal a price-verified receipt.'
    }
    if (!quote.priceSourceTimestamp) {
      return 'Upstream CoinGecko timestamp unavailable — cannot seal a live price receipt.'
    }
    return null
  }, [parsed, authenticity, poolDepth, loadingQuote, quote, computedFiatValue])

  async function handlePasteUri() {
    try {
      const text = await Clipboard.getStringAsync()
      if (!text.trim()) {
        setCopiedBanner('Clipboard is empty.')
        setTimeout(() => setCopiedBanner(null), 2000)
        return
      }
      setRawUri(text.trim())
      setAgreedBudget('')
      setActiveSourceLabel('Pasted from Clipboard')
      setIsDemoScenario(false)
      setSignedState(null)
      setSignError(null)
      setSignNotice(null)
    } catch {
      setCopiedBanner('Unable to read clipboard on this device.')
      setTimeout(() => setCopiedBanner(null), 2000)
    }
  }

  async function handleCopyText(text: string, label: string) {
    try {
      const ok = await Clipboard.setStringAsync(text)
      setCopiedBanner(ok ? label : 'Clipboard write was rejected by system.')
    } catch {
      setCopiedBanner('Unable to copy to clipboard.')
    }
    setTimeout(() => setCopiedBanner(null), 2000)
  }

  async function handleResolveRecipientSkr() {
    if (!parsed) return
    setResolvingSkr(true)
    const target = parsed.recipient
    try {
      const result = await Promise.race([
        getPrimarySkrDomain(mainnetRpc, target as Address),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('RPC_TIMEOUT')), SKR_TIMEOUT_MS)),
      ])
      const domain = typeof result === 'string' && result.length > 0 ? result : null
      setSkrLookupState({ recipient: target, domain, checked: true, rpcError: false })
    } catch {
      setSkrLookupState({ recipient: target, domain: null, checked: false, rpcError: true })
    } finally {
      setResolvingSkr(false)
    }
  }

  async function handleSignReceipt() {
    if (!parsed || !authenticity || !poolDepth || !quote || canSignReason) return
    const reqSnapshot = snapshotKey
    setSigning(true)
    setSignError(null)
    setSignNotice(null)
    try {
      if (!account?.address) {
        const connected = await connect()
        if (connected?.address) {
          setSignNotice('Wallet connected! Tap "Sign Pre-Sign Receipt (MWA)" to sign.')
        }
        return
      }

      const now = Date.now()
      const network = mapClusterToNetwork(cluster.id)
      const mint = parsed.splToken ?? 'SOL'
      const symbol =
        authenticity.verdict === 'MATCHES_CANONICAL'
          ? (authenticity.canonicalEntry?.symbol ?? 'SOL')
          : authenticity.verdict === 'SPOOF_MISMATCH'
            ? `UNVERIFIED_${authenticity.claimedSymbol ?? 'SPL'}_SPOOF`
            : (quote.symbol ?? 'UNKNOWN_SPL')
      const unitPrice = quote.priceFiat!
      const fiatVal = computedFiatValue!
      const trimmedBudget = agreedBudget.trim()

      const payload: PreSignCheckPayloadV1 = {
        schema: 'linklock:v1',
        kind: 'pre_sign_check',
        paymentStatus: 'UNVERIFIED_PRE_SIGN_ONLY',
        network,
        // Mark demo whenever using demo scenario, non-live snapshot, or non-mainnet cluster (ts #5).
        isDemo: isDemoScenario || !quote.isLive || network !== 'mainnet-beta',
        signer: account.address,
        recipient: parsed.recipient,
        mint,
        symbol,
        tokenAmount: parsed.amount!,
        fiatCurrency: selectedFiat,
        fiatValue: fiatVal,
        agreedFiatBudget: trimmedBudget && isPositiveDecimal(trimmedBudget) ? trimmedBudget : null,
        fiatDriftBps: driftBps,
        unitPriceFiat: unitPrice,
        mintVerdict: authenticity.verdict,
        poolDepthTier: poolDepth.tier,
        topPoolReserveUsd: poolDepth.reserveUsd,
        priceSourceTimestamp: quote.priceSourceTimestamp!,
        signedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 15 * 60 * 1000).toISOString(),
      }

      const result = await signLinkLockPayload({ payload, signMessages })
      saveSignedEnvelope(result.record)
      recordDiagnostic(result.diagnostic)
      setSignDiagnostic(result.diagnostic)
      // Only attach receipt to UI if form snapshot has not changed while MWA was open (ts #11).
      if (latestSnapshotKeyRef.current === reqSnapshot) {
        setSignedState({ key: reqSnapshot, record: result.record })
      }
    } catch (err) {
      if (latestSnapshotKeyRef.current === reqSnapshot) {
        setSignError(err instanceof Error ? err.message : 'Failed to sign pre-sign receipt.')
      }
    } finally {
      setSigning(false)
    }
  }

  const verdictBg =
    authenticity?.verdict === 'MATCHES_CANONICAL'
      ? 'border-emerald-500/40 bg-emerald-500/10'
      : authenticity?.verdict === 'SPOOF_MISMATCH'
        ? 'border-red-500/50 bg-red-500/15'
        : 'border-amber-500/40 bg-amber-500/10'

  const verdictText =
    authenticity?.verdict === 'MATCHES_CANONICAL'
      ? 'text-emerald-700 dark:text-emerald-300'
      : authenticity?.verdict === 'SPOOF_MISMATCH'
        ? 'text-red-700 dark:text-red-300'
        : 'text-amber-700 dark:text-amber-300'

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1 }}>
      <View className="flex-1 bg-neutral-50 dark:bg-neutral-950">
        <ScrollView className="flex-1" contentContainerClassName="gap-3.5 px-4 pb-8 pt-2" style={{ flex: 1 }}>
          <WalletHeaderBar subtitle="Android solana: Payment Link Interceptor & Mint Guard" />

          {/* 4 one-tap judge demo pills + Verify Offline Quote shortcut (tv §2.8) */}
          <View className="gap-2">
            <View className="flex-row items-center justify-between gap-2">
              <Text className="flex-1 text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                Quick Scenarios ({activeSourceLabel})
              </Text>
              <Pressable
                className="flex-row items-center gap-1 rounded-full bg-indigo-500/15 px-2.5 py-1"
                onPress={() => router.navigate('/verify')}
              >
                <Ionicons color="#6366F1" name="airplane-outline" size={12} />
                <Text className="text-[11px] font-bold text-indigo-700 dark:text-indigo-300">Verify Offline Quote</Text>
              </Pressable>
            </View>
            <View className="flex-row flex-wrap gap-2">
              {JUDGE_DEMO_SCENARIOS.map((demo) => {
                const selected = rawUri === demo.uri
                return (
                  <Pressable
                    className={`rounded-full border px-3 py-1.5 ${
                      selected
                        ? 'border-emerald-500 bg-emerald-600'
                        : 'border-neutral-300 bg-white dark:border-neutral-700 dark:bg-neutral-900'
                    }`}
                    key={demo.id}
                    onPress={() => {
                      setRawUri(demo.uri)
                      setSelectedFiat(demo.defaultFiat)
                      setAgreedBudget(demo.defaultAgreedBudget)
                      setActiveSourceLabel(`Demo: ${demo.shortLabel}`)
                      setIsDemoScenario(true)
                      setSignedState(null)
                      setSignError(null)
                      setSignNotice(null)
                    }}
                  >
                    <Text
                      className={`text-xs font-semibold ${
                        selected ? 'text-white' : 'text-neutral-700 dark:text-neutral-200'
                      }`}
                    >
                      {demo.shortLabel}
                    </Text>
                  </Pressable>
                )
              })}
            </View>
          </View>

          {/* Payment Link Input + Paste */}
          <View className="gap-2 rounded-2xl border border-neutral-200 bg-white p-3.5 dark:border-neutral-800 dark:bg-neutral-900">
            <View className="flex-row items-center justify-between">
              <Text className="text-xs font-semibold text-neutral-600 dark:text-neutral-300">
                Solana Pay URI (solana:...)
              </Text>
              <Pressable
                className="flex-row items-center gap-1 rounded-lg bg-neutral-100 px-2.5 py-1 dark:bg-neutral-800"
                onPress={() => void handlePasteUri()}
              >
                <Ionicons color="#10B981" name="clipboard-outline" size={13} />
                <Text className="text-xs font-medium text-neutral-800 dark:text-neutral-200">Paste Link</Text>
              </Pressable>
            </View>

            <TextInput
              autoCapitalize="none"
              autoCorrect={false}
              className="min-h-[58px] rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 font-mono text-xs text-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-100"
              multiline
              onChangeText={(val) => {
                setRawUri(val)
                setActiveSourceLabel('Manual Input')
                setIsDemoScenario(false)
                setSignedState(null)
                setSignError(null)
                setSignNotice(null)
              }}
              placeholder="solana:<recipient>?amount=0.5&spl-token=..."
              placeholderTextColor="#737373"
              value={rawUri}
            />

            {/* Fiat selector & optional agreed fiat budget */}
            <View className="flex-row items-center justify-between gap-2 pt-1">
              <View className="flex-row flex-wrap gap-1.5">
                {SUPPORTED_FIATS.map((fiat) => (
                  <Pressable
                    className={`rounded-lg px-2.5 py-1 ${
                      selectedFiat === fiat ? 'bg-neutral-900 dark:bg-white' : 'bg-neutral-100 dark:bg-neutral-800'
                    }`}
                    key={fiat}
                    onPress={() => setSelectedFiat(fiat)}
                  >
                    <Text
                      className={`text-xs font-semibold ${
                        selectedFiat === fiat
                          ? 'text-white dark:text-neutral-950'
                          : 'text-neutral-700 dark:text-neutral-300'
                      }`}
                    >
                      {fiat}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>

            <View className="flex-row items-center gap-2 pt-1">
              <Text className="text-xs text-neutral-500 dark:text-neutral-400">Agreed Budget ({selectedFiat}):</Text>
              <TextInput
                className="flex-1 rounded-lg border border-neutral-200 bg-neutral-50 px-2.5 py-1.5 text-xs text-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-white"
                keyboardType="decimal-pad"
                onChangeText={setAgreedBudget}
                placeholder="Optional (leave blank = Not compared)"
                placeholderTextColor="#737373"
                value={agreedBudget}
              />
            </View>
          </View>

          {/* Parse Error State */}
          {!parsedResult.ok ? (
            <View className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-3.5">
              <Text className="text-sm font-semibold text-amber-800 dark:text-amber-200">Unable to Parse Link</Text>
              <Text className="mt-1 text-xs text-amber-700 dark:text-amber-300">{parsedResult.message}</Text>
            </View>
          ) : null}

          {/* Pre-Sign Verification Result Card */}
          {parsed && authenticity && poolDepth ? (
            <View className="gap-3 rounded-2xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
              {/* 3-State Mint Authenticity Banner */}
              <View className={`rounded-xl border p-3 ${verdictBg}`}>
                <View className="flex-row items-center gap-2">
                  <Ionicons
                    color={
                      authenticity.verdict === 'MATCHES_CANONICAL'
                        ? '#10B981'
                        : authenticity.verdict === 'SPOOF_MISMATCH'
                          ? '#EF4444'
                          : '#F59E0B'
                    }
                    name={
                      authenticity.verdict === 'MATCHES_CANONICAL'
                        ? 'checkmark-circle'
                        : authenticity.verdict === 'SPOOF_MISMATCH'
                          ? 'warning'
                          : 'help-circle'
                    }
                    size={20}
                  />
                  <Text className={`flex-1 text-sm font-bold ${verdictText}`}>{authenticity.headline}</Text>
                </View>
                <Text className={`mt-1 text-xs leading-4 ${verdictText}`}>{authenticity.detail}</Text>
              </View>

              {/* Live Fiat Value & Drift Hero */}
              <View className="rounded-xl bg-neutral-50 p-3.5 dark:bg-neutral-950">
                <View className="flex-row items-baseline justify-between">
                  <Text className="text-xs font-medium text-neutral-500 dark:text-neutral-400">
                    Requested Amount ({selectedFiat})
                  </Text>
                  {loadingQuote ? <ActivityIndicator color="#10B981" size="small" /> : null}
                </View>

                {quoteError ? (
                  <View className="mt-2 gap-1">
                    <Text className="text-sm font-semibold text-amber-600 dark:text-amber-400">
                      Live Price Temporarily Unavailable
                    </Text>
                    <Text className="text-xs text-neutral-500">{quoteError}</Text>
                  </View>
                ) : (
                  <>
                    <Text className="mt-1 text-3xl font-extrabold tracking-tight text-neutral-950 dark:text-white">
                      {computedFiatValue
                        ? formatFiatDisplay(computedFiatValue, selectedFiat)
                        : quote?.tokenFound === false
                          ? 'Unpriced Mint'
                          : '—'}
                    </Text>
                    <Text className="mt-0.5 text-xs text-neutral-600 dark:text-neutral-400">
                      {parsed.amount ?? 'Unspecified'}{' '}
                      {authenticity.verdict === 'MATCHES_CANONICAL'
                        ? (authenticity.canonicalEntry?.symbol ?? 'SOL')
                        : authenticity.verdict === 'SPOOF_MISMATCH'
                          ? `Fake SPL (claims "${authenticity.claimedSymbol ?? 'Unknown'}")`
                          : (quote?.symbol ?? 'SPL')}
                      {quote?.priceFiat
                        ? ` · Unit: ${formatFiatDisplay(quote.priceFiat, selectedFiat)} / token`
                        : ' · No CoinGecko market price'}
                    </Text>

                    {/* Agreed Fiat Budget Comparison */}
                    <View className="mt-2.5 flex-row items-center justify-between border-t border-neutral-200 pt-2 dark:border-neutral-800">
                      <Text className="text-xs text-neutral-500 dark:text-neutral-400">Agreed Budget Check</Text>
                      {driftBps !== null ? (
                        <View
                          className={`rounded-full px-2.5 py-0.5 ${
                            Math.abs(driftBps) >= 500
                              ? 'bg-red-500/15'
                              : Math.abs(driftBps) >= 150
                                ? 'bg-amber-500/15'
                                : 'bg-emerald-500/15'
                          }`}
                        >
                          <Text
                            className={`text-xs font-bold ${
                              Math.abs(driftBps) >= 500
                                ? 'text-red-700 dark:text-red-300'
                                : Math.abs(driftBps) >= 150
                                  ? 'text-amber-700 dark:text-amber-300'
                                  : 'text-emerald-700 dark:text-emerald-300'
                            }`}
                          >
                            {formatBpsAsPercent(driftBps)} vs {formatFiatDisplay(agreedBudget, selectedFiat)}
                          </Text>
                        </View>
                      ) : (
                        <Text className="text-xs font-medium text-neutral-500">Not compared</Text>
                      )}
                    </View>
                  </>
                )}
              </View>

              {/* Pool Depth + Recipient Details */}
              <View className="gap-2 rounded-xl border border-neutral-200 p-3 dark:border-neutral-800">
                <View className="flex-row items-center justify-between">
                  <Text className="text-xs text-neutral-500 dark:text-neutral-400">Solana Top Pool Depth</Text>
                  <Text
                    className={`text-xs font-bold ${
                      poolDepth.tier === 'DEEP'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : poolDepth.tier === 'MODERATE'
                          ? 'text-sky-600 dark:text-sky-400'
                          : 'text-red-600 dark:text-red-400'
                    }`}
                  >
                    {poolDepth.headline}
                  </Text>
                </View>
                {quote?.topPool ? (
                  <View className="flex-row items-center justify-between">
                    <Text className="text-xs text-neutral-500 dark:text-neutral-400">Primary Pool</Text>
                    <Text className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                      {quote.topPool.name} ({quote.topPool.dex} · {formatCompactUsd(quote.topPool.reserveUsd)})
                    </Text>
                  </View>
                ) : null}
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="text-xs text-neutral-500 dark:text-neutral-400">Recipient</Text>
                  <View className="flex-row items-center gap-1.5">
                    <Text className="font-mono text-xs text-neutral-800 dark:text-neutral-200" selectable>
                      {currentRecipientSkr?.domain
                        ? `${currentRecipientSkr.domain} (${ellipsify(parsed.recipient, 4)})`
                        : ellipsify(parsed.recipient, 6)}
                    </Text>
                    {!currentRecipientSkr?.checked ? (
                      <Pressable
                        className="rounded bg-neutral-100 px-1.5 py-0.5 dark:bg-neutral-800"
                        disabled={resolvingSkr}
                        onPress={() => void handleResolveRecipientSkr()}
                      >
                        <Text className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-400">
                          {resolvingSkr ? '...' : currentRecipientSkr?.rpcError ? 'Retry .skr' : 'Resolve .skr'}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
                <View className="flex-row items-center justify-between">
                  <Text className="text-xs text-neutral-500 dark:text-neutral-400">Asset Mint</Text>
                  <Text className="font-mono text-xs text-neutral-800 dark:text-neutral-200" selectable>
                    {parsed.splToken ? ellipsify(parsed.splToken, 6) : 'Native SOL'}
                  </Text>
                </View>
                {parsed.label || parsed.message ? (
                  <View className="flex-row items-center justify-between gap-3">
                    <Text className="text-xs text-neutral-500 dark:text-neutral-400">Link Memo</Text>
                    <Text
                      className="flex-1 text-right text-xs text-neutral-700 dark:text-neutral-300"
                      numberOfLines={2}
                    >
                      {[parsed.label, parsed.message].filter(Boolean).join(' — ')}
                    </Text>
                  </View>
                ) : null}
              </View>

              {/* Stale fallback notice if applicable */}
              {quote?.staleWarning ? (
                <View className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2">
                  <Text className="text-xs text-amber-800 dark:text-amber-200">{quote.staleWarning}</Text>
                </View>
              ) : null}

              {/* Mandatory Seat 7 honesty strip */}
              <View className="flex-row items-center gap-2 rounded-xl bg-neutral-100 px-3 py-2 dark:bg-neutral-800">
                <Ionicons color="#6366F1" name="information-circle-outline" size={16} />
                <Text className="flex-1 text-xs font-medium text-neutral-700 dark:text-neutral-300">
                  Pre-Sign Check Only — Payment NOT Sent. LinkLock never submits funds automatically.
                </Text>
              </View>

              <CoinGeckoAttribution dataSource={quote?.dataSource} isLive={quote?.isLive} />

              {/* Action Buttons */}
              <View className="gap-2 pt-1">
                <Pressable
                  className={`items-center rounded-xl py-3 ${
                    signing || Boolean(canSignReason) ? 'bg-emerald-700/50' : 'bg-emerald-600'
                  }`}
                  disabled={signing || Boolean(canSignReason)}
                  onPress={() => void handleSignReceipt()}
                >
                  <Text className="text-sm font-bold text-white">
                    {signing
                      ? 'Waiting for Wallet MWA Signature...'
                      : account
                        ? 'Sign Pre-Sign Receipt (MWA)'
                        : 'Connect MWA & Sign Pre-Sign Receipt'}
                  </Text>
                </Pressable>

                <Pressable
                  className="items-center rounded-xl border border-neutral-300 bg-neutral-50 py-2.5 dark:border-neutral-700 dark:bg-neutral-800"
                  onPress={() => void handleCopyText(parsed.rawUri, 'Original solana: payment link copied')}
                >
                  <Text className="text-xs font-semibold text-neutral-800 dark:text-neutral-200">
                    Copy Original Payment Link (Open in Your Wallet)
                  </Text>
                </Pressable>
              </View>

              {copiedBanner ? (
                <Text className="text-center text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                  {copiedBanner}
                </Text>
              ) : null}

              {signNotice ? (
                <View className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3">
                  <Text className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">{signNotice}</Text>
                </View>
              ) : null}

              {signError ? (
                <View className="rounded-xl border border-red-500/40 bg-red-500/10 p-3">
                  <Text className="text-xs font-semibold text-red-700 dark:text-red-300">{signError}</Text>
                </View>
              ) : null}

              {/* Signed Receipt Confirmation Card */}
              {signedRecord ? (
                <View className="gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3.5">
                  <View className="flex-row items-center justify-between">
                    <Text className="text-xs font-bold text-emerald-800 dark:text-emerald-200">
                      Pre-Sign Receipt Signed & Self-Verified (Ed25519)
                    </Text>
                    {signedRecord.payload.isDemo ? (
                      <View className="rounded bg-amber-500/20 px-1.5 py-0.5">
                        <Text className="text-[10px] font-bold text-amber-800 dark:text-amber-200">DEMO</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text className="text-xs text-emerald-700 dark:text-emerald-300">
                    Payment NOT sent. Receipt proves this exact mint & CoinGecko quote snapshot was inspected by{' '}
                    {ellipsify(signedRecord.payload.signer, 5)}.
                  </Text>
                  <View className="flex-row gap-2 pt-1">
                    <Pressable
                      className="flex-1 items-center rounded-lg bg-emerald-700 py-2"
                      onPress={() => void handleCopyText(signedRecord.uri, 'Signed Pre-Sign Receipt copied')}
                    >
                      <Text className="text-xs font-semibold text-white">Copy Signed Receipt</Text>
                    </Pressable>
                    <Pressable
                      className="flex-1 items-center rounded-lg border border-emerald-600 py-2"
                      onPress={() => {
                        setPendingVerifyUri(signedRecord.uri)
                        router.navigate('/verify')
                      }}
                    >
                      <Text className="text-xs font-semibold text-emerald-800 dark:text-emerald-200">
                        Verify Offline Now
                      </Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}
            </View>
          ) : null}

          <DiagnosticsCard diagnostic={diagnostic} />
        </ScrollView>
      </View>
    </SafeAreaView>
  )
}
