import Ionicons from '@expo/vector-icons/Ionicons'
import { useQuery } from '@tanstack/react-query'
import { useMobileWallet } from '@wallet-ui/react-native-kit'
import * as Clipboard from 'expo-clipboard'
import { useRouter } from 'expo-router'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import {
  CANONICAL_MAINNET_MINTS,
  checkAmountWithinU64,
  divideDecimals,
  formatFiatDisplay,
  isPositiveDecimal,
  SUPPORTED_FIATS,
} from '@/core'
import type {
  DiagnosticRecord,
  RateLockQuotePayloadV1,
  RefundRule,
  SignedEnvelopeRecord,
  SolanaNetwork,
  SupportedFiat,
} from '@/core'
import { useAppCluster } from '@/features/cluster/data-access/cluster-provider'
import { CoinGeckoAttribution } from '@/features/linklock/coingecko-attribution'
import { DiagnosticsCard } from '@/features/linklock/diagnostics-card'
import { signLinkLockPayload } from '@/features/linklock/mwa-sign'
import { fetchMarketQuote } from '@/features/linklock/proxy-client'
import { QrSvg } from '@/features/linklock/qr-svg'
import { recordDiagnostic, saveSignedEnvelope, setPendingVerifyUri } from '@/features/linklock/receipt-store'
import { WalletHeaderBar } from '@/features/linklock/wallet-header-bar'
import { ellipsify } from '@/features/wallet/util/ellipsify'

const ASSET_CHOICES = CANONICAL_MAINNET_MINTS.filter((m) => ['SOL', 'USDC', 'JUP', 'BONK'].includes(m.symbol))
const EXPIRY_MINUTES_OPTIONS = [5, 15, 30] as const
const MAX_PRICE_AGE_MS = 10 * 60 * 1000

function mapClusterToNetwork(clusterId: string): SolanaNetwork {
  if (clusterId === 'solana:mainnet') return 'mainnet-beta'
  if (clusterId === 'solana:testnet') return 'testnet'
  return 'devnet'
}

export default function RateLockScreen() {
  const router = useRouter()
  const { account, connect, signMessages } = useMobileWallet()
  const { cluster } = useAppCluster()

  const [selectedMint, setSelectedMint] = useState<string>('SOL')
  const [selectedFiat, setSelectedFiat] = useState<SupportedFiat>('TWD')
  const [fiatAmount, setFiatAmount] = useState<string>('850')
  const [expiryMinutes, setExpiryMinutes] = useState<number>(15)
  const [refundRule, setRefundRule] = useState<RefundRule>('FIAT_EQUIVALENT')
  const [note, setNote] = useState<string>('In-person handoff quote')

  const [signing, setSigning] = useState<boolean>(false)
  const [signError, setSignError] = useState<string | null>(null)
  const [signNotice, setSignNotice] = useState<string | null>(null)
  const [signedState, setSignedState] = useState<{ key: string; record: SignedEnvelopeRecord } | null>(null)
  const [signDiagnostic, setSignDiagnostic] = useState<DiagnosticRecord | null>(null)
  const [copiedBanner, setCopiedBanner] = useState<string | null>(null)
  const [refreshNonce, setRefreshNonce] = useState<number>(0)

  const activeAsset = useMemo(
    () => ASSET_CHOICES.find((a) => a.mint === selectedMint) ?? ASSET_CHOICES[0],
    [selectedMint],
  )

  const quoteQuery = useQuery({
    queryKey: ['linklock-ratelock-quote', selectedMint, selectedFiat],
    staleTime: 20_000,
    queryFn: async () => {
      const res = await fetchMarketQuote(selectedMint, selectedFiat)
      recordDiagnostic(res.diagnostic)
      return { ...res, fetchedAtMs: Date.now() }
    },
  })

  const quote = quoteQuery.data?.quote ?? null
  const quoteError = quoteQuery.data?.error ?? null
  const fetchedAtMs = quoteQuery.data?.fetchedAtMs ?? 0
  const loading = quoteQuery.isFetching
  const diagnostic = signDiagnostic ?? quoteQuery.data?.diagnostic ?? null

  // Include signer pubkey, quote version & refreshNonce so Refresh or wallet switch immediately invalidates in-flight MWA signs (ts M3 + R3 #5).
  const formKey = `${selectedMint}|${selectedFiat}|${fiatAmount.trim()}|${expiryMinutes}|${refundRule}|${note.trim()}|${cluster.id}|${account?.address ?? ''}|${quoteQuery.dataUpdatedAt}|${refreshNonce}`
  const latestFormKeyRef = useRef(formKey)
  useEffect(() => {
    latestFormKeyRef.current = formKey
  }, [formKey])

  const signedRecord = signedState && signedState.key === formKey ? signedState.record : null

  const validFiatInput = isPositiveDecimal(fiatAmount.trim())

  const tokenAmount = useMemo(() => {
    if (!quote?.priceFiat || !validFiatInput) return null
    const precision = activeAsset.symbol === 'BONK' ? 2 : 6
    const computed = divideDecimals(fiatAmount.trim(), quote.priceFiat, precision, 'ceil')
    return computed && isPositiveDecimal(computed) ? computed : null
  }, [quote, fiatAmount, validFiatInput, activeAsset.symbol])

  // Pure freshness, strict positive, and u64 base-unit bounds validation (ts #3 + M1 + tv §2.4).
  const validationError = useMemo(() => {
    if (!validFiatInput) return 'Enter a positive fiat amount greater than 0.'
    if (!quote) return 'Waiting for live CoinGecko quote...'
    if (!quote.priceFiat || !quote.tokenFound || !isPositiveDecimal(quote.priceFiat)) {
      return 'No active market price for this asset.'
    }
    if (!quote.isLive || !quote.priceSourceTimestamp) {
      return 'Upstream CoinGecko price timestamp unavailable; live Rate-Lock signing is disabled.'
    }
    const ts = Date.parse(quote.priceSourceTimestamp)
    if (!Number.isFinite(ts)) return 'Price source timestamp is invalid; cannot issue a live rate-lock.'
    if (fetchedAtMs - ts > MAX_PRICE_AGE_MS) return 'Price snapshot is older than 10 minutes; tap Refresh first.'
    if (!tokenAmount) return 'Computed token amount must be strictly positive.'
    const u64Err = checkAmountWithinU64(tokenAmount, activeAsset.decimals)
    if (u64Err) return u64Err
    return null
  }, [validFiatInput, quote, fetchedAtMs, tokenAmount, activeAsset.decimals])

  async function handleSignRateLock() {
    if (!quote || !quote.priceFiat || !quote.priceSourceTimestamp || !tokenAmount || validationError) return
    const now = Date.now()
    const sourceTs = Date.parse(quote.priceSourceTimestamp)
    if (!Number.isFinite(sourceTs) || now - sourceTs > MAX_PRICE_AGE_MS) {
      setSignError('Price snapshot is older than 10 minutes. Tap Refresh before signing.')
      return
    }

    const reqFormKey = formKey
    setSigning(true)
    setSignError(null)
    setSignNotice(null)
    try {
      if (!account?.address) {
        const connected = await connect()
        if (connected?.address) {
          setSignNotice('Wallet connected! Tap "Sign Offline-Verifiable Rate-Lock (MWA)" to sign.')
        }
        return
      }

      const network = mapClusterToNetwork(cluster.id)
      const payload: RateLockQuotePayloadV1 = {
        schema: 'linklock:v1',
        kind: 'rate_lock',
        signerRole: 'PAYEE_SELF_ATTESTED',
        network,
        // Non-mainnet clusters or non-live quotes are explicitly tagged isDemo: true (ts #5).
        isDemo: !quote.isLive || network !== 'mainnet-beta',
        signer: account.address,
        recipient: account.address,
        mint: activeAsset.mint,
        symbol: activeAsset.symbol,
        tokenAmount,
        fiatCurrency: selectedFiat,
        fiatAmount: fiatAmount.trim(),
        unitPriceFiat: quote.priceFiat,
        refundRule,
        note: note.trim() ? note.trim().slice(0, 80) : null,
        priceSourceTimestamp: quote.priceSourceTimestamp,
        signedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + expiryMinutes * 60 * 1000).toISOString(),
      }

      const result = await signLinkLockPayload({ payload, signMessages })
      saveSignedEnvelope(result.record)
      recordDiagnostic(result.diagnostic)
      setSignDiagnostic(result.diagnostic)
      if (latestFormKeyRef.current === reqFormKey) {
        setSignedState({ key: reqFormKey, record: result.record })
      }
    } catch (err) {
      if (latestFormKeyRef.current === reqFormKey) {
        setSignError(err instanceof Error ? err.message : 'Failed to sign Rate-Lock quote.')
      }
    } finally {
      setSigning(false)
    }
  }

  async function handleCopyQuote(uri: string) {
    try {
      const ok = await Clipboard.setStringAsync(uri)
      setCopiedBanner(
        ok ? 'Signed quote copied! Switch to Airplane Mode & tap Verify.' : 'Clipboard write was rejected by system.',
      )
    } catch {
      setCopiedBanner('Unable to copy signed quote to clipboard.')
    }
    setTimeout(() => setCopiedBanner(null), 2500)
  }

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1 }}>
      <View className="flex-1 bg-neutral-50 dark:bg-neutral-950">
        <ScrollView className="flex-1" contentContainerClassName="gap-3.5 px-4 pb-8 pt-2" style={{ flex: 1 }}>
          <WalletHeaderBar subtitle="Create Offline-Verifiable Signed Fiat ↔ Solana Rate-Lock" />

          {/* Quote Builder Card */}
          <View className="gap-3 rounded-2xl border border-neutral-200 bg-white p-4 dark:border-neutral-800 dark:bg-neutral-900">
            <View className="flex-row items-center justify-between">
              <Text className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                1. Lock Asset & Fiat Price
              </Text>
              <Pressable
                className="flex-row items-center gap-1 rounded-lg bg-neutral-100 px-2.5 py-1 dark:bg-neutral-800"
                disabled={loading}
                onPress={() => {
                  setRefreshNonce((prev) => prev + 1)
                  setSignedState(null)
                  setSignError(null)
                  void quoteQuery.refetch()
                }}
              >
                <Ionicons color="#10B981" name="refresh" size={13} />
                <Text className="text-xs font-medium text-neutral-800 dark:text-neutral-200">Refresh</Text>
              </Pressable>
            </View>

            {/* Asset selector */}
            <View className="flex-row gap-2">
              {ASSET_CHOICES.map((asset) => {
                const active = asset.mint === selectedMint
                return (
                  <Pressable
                    className={`flex-1 items-center rounded-xl border py-2 ${
                      active
                        ? 'border-emerald-500 bg-emerald-600'
                        : 'border-neutral-200 bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-950'
                    }`}
                    key={asset.mint}
                    onPress={() => {
                      setSelectedMint(asset.mint)
                      setSignError(null)
                    }}
                  >
                    <Text
                      className={`text-xs font-bold ${active ? 'text-white' : 'text-neutral-800 dark:text-neutral-200'}`}
                    >
                      {asset.symbol}
                    </Text>
                  </Pressable>
                )
              })}
            </View>

            {/* Fiat selector & amount */}
            <View className="flex-row flex-wrap gap-1.5">
              {SUPPORTED_FIATS.map((fiat) => (
                <Pressable
                  className={`rounded-lg px-2.5 py-1 ${
                    selectedFiat === fiat ? 'bg-neutral-900 dark:bg-white' : 'bg-neutral-100 dark:bg-neutral-800'
                  }`}
                  key={fiat}
                  onPress={() => {
                    setSelectedFiat(fiat)
                    setSignError(null)
                  }}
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

            <View className="flex-row items-center gap-2">
              <Text className="text-xs font-medium text-neutral-600 dark:text-neutral-300">
                Agreed {selectedFiat} Total:
              </Text>
              <TextInput
                className="flex-1 rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-base font-bold text-neutral-950 dark:border-neutral-700 dark:bg-neutral-950 dark:text-white"
                keyboardType="decimal-pad"
                onChangeText={setFiatAmount}
                placeholder="850"
                placeholderTextColor="#737373"
                value={fiatAmount}
              />
            </View>

            {/* Computed Token Output */}
            <View className="rounded-xl bg-neutral-50 p-3.5 dark:bg-neutral-950">
              <View className="flex-row items-center justify-between">
                <Text className="text-xs text-neutral-500 dark:text-neutral-400">Locked Pay Amount (BigInt Ceil)</Text>
                {loading ? <ActivityIndicator color="#10B981" size="small" /> : null}
              </View>
              {quoteError ? (
                <Text className="mt-1 text-xs font-semibold text-amber-600">{quoteError}</Text>
              ) : (
                <>
                  <Text className="mt-1 text-2xl font-extrabold text-neutral-950 dark:text-white">
                    {tokenAmount ? `${tokenAmount} ${activeAsset.symbol}` : '—'}
                  </Text>
                  <Text className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">
                    {validFiatInput ? formatFiatDisplay(fiatAmount, selectedFiat) : 'Enter positive amount'}
                    {quote?.priceFiat
                      ? ` @ ${formatFiatDisplay(quote.priceFiat, selectedFiat)} / ${activeAsset.symbol}`
                      : ''}
                  </Text>
                </>
              )}
            </View>

            {/* Expiry & Refund Rule */}
            <View className="gap-2">
              <Text className="text-xs font-semibold text-neutral-600 dark:text-neutral-300">
                2. Quote Expiry & Refund Basis
              </Text>
              <View className="flex-row gap-2">
                {EXPIRY_MINUTES_OPTIONS.map((mins) => (
                  <Pressable
                    className={`flex-1 items-center rounded-lg border py-1.5 ${
                      expiryMinutes === mins
                        ? 'border-indigo-500 bg-indigo-600'
                        : 'border-neutral-200 bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-950'
                    }`}
                    key={mins}
                    onPress={() => setExpiryMinutes(mins)}
                  >
                    <Text
                      className={`text-xs font-semibold ${
                        expiryMinutes === mins ? 'text-white' : 'text-neutral-700 dark:text-neutral-300'
                      }`}
                    >
                      {mins} min
                    </Text>
                  </Pressable>
                ))}
              </View>

              <View className="flex-row gap-2">
                {(
                  [
                    { id: 'FIAT_EQUIVALENT', label: 'Refund: Fiat Value' },
                    { id: 'FIXED_TOKEN', label: 'Refund: Exact Token' },
                  ] as const
                ).map((opt) => (
                  <Pressable
                    className={`flex-1 items-center rounded-lg border py-2 ${
                      refundRule === opt.id
                        ? 'border-emerald-500 bg-emerald-600/15'
                        : 'border-neutral-200 bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-950'
                    }`}
                    key={opt.id}
                    onPress={() => setRefundRule(opt.id)}
                  >
                    <Text
                      className={`text-xs font-semibold ${
                        refundRule === opt.id
                          ? 'text-emerald-700 dark:text-emerald-300'
                          : 'text-neutral-600 dark:text-neutral-400'
                      }`}
                    >
                      {opt.label}
                    </Text>
                  </Pressable>
                ))}
              </View>

              <TextInput
                className="rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs text-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:text-white"
                maxLength={80}
                onChangeText={setNote}
                placeholder="Optional note (e.g. Secondhand MacBook pickup)"
                placeholderTextColor="#737373"
                value={note}
              />
            </View>

            <CoinGeckoAttribution dataSource={quote?.dataSource} isLive={quote?.isLive} />

            {validationError && !loading ? (
              <Text className="text-xs font-medium text-amber-600 dark:text-amber-400">{validationError}</Text>
            ) : null}

            <Pressable
              className={`items-center rounded-xl py-3 ${
                signing || !tokenAmount || Boolean(validationError) ? 'bg-emerald-700/50' : 'bg-emerald-600'
              }`}
              disabled={signing || !tokenAmount || Boolean(validationError)}
              onPress={() => void handleSignRateLock()}
            >
              <Text className="text-sm font-bold text-white">
                {signing
                  ? 'Signing with Mobile Wallet Adapter...'
                  : account
                    ? 'Sign Offline-Verifiable Rate-Lock (MWA)'
                    : 'Connect MWA & Sign Rate-Lock'}
              </Text>
            </Pressable>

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
          </View>

          {/* Signed QR Output Card */}
          {signedRecord && signedRecord.payload.kind === 'rate_lock' ? (
            <View className="items-center gap-3 rounded-2xl border border-emerald-500/40 bg-white p-4 dark:border-emerald-500/40 dark:bg-neutral-900">
              <View className="w-full flex-row items-center justify-between">
                <Text className="text-sm font-bold text-emerald-700 dark:text-emerald-300">
                  Rate-Lock Signed & Self-Verified
                </Text>
                {signedRecord.payload.isDemo ? (
                  <View className="rounded bg-amber-500/20 px-2 py-0.5">
                    <Text className="text-[10px] font-bold text-amber-800 dark:text-amber-200">
                      DEMO / {signedRecord.payload.network.toUpperCase()}
                    </Text>
                  </View>
                ) : null}
              </View>

              <QrSvg size={212} value={signedRecord.uri} />

              <View className="w-full gap-1 rounded-xl bg-neutral-50 p-3 dark:bg-neutral-950">
                <Text className="text-center text-base font-extrabold text-neutral-950 dark:text-white">
                  {signedRecord.payload.tokenAmount} {signedRecord.payload.symbol} ={' '}
                  {formatFiatDisplay(signedRecord.payload.fiatAmount, signedRecord.payload.fiatCurrency)}
                </Text>
                <Text className="text-center text-xs text-neutral-500 dark:text-neutral-400">
                  Signed by Payee Wallet (Price Snapshot Self-Reported at Signing Time ·{' '}
                  {ellipsify(signedRecord.payload.signer, 5)})
                </Text>
                <Text className="text-center text-xs text-neutral-500 dark:text-neutral-400">
                  Refund Rule:{' '}
                  {signedRecord.payload.refundRule === 'FIAT_EQUIVALENT' ? 'Fiat Equivalent' : 'Fixed Token'} · Expires{' '}
                  {new Date(signedRecord.payload.expiresAt).toLocaleTimeString()}
                </Text>
              </View>

              <View className="w-full flex-row gap-2">
                <Pressable
                  className="flex-1 items-center rounded-xl bg-neutral-900 py-2.5 dark:bg-white"
                  onPress={() => void handleCopyQuote(signedRecord.uri)}
                >
                  <Text className="text-xs font-bold text-white dark:text-neutral-950">Copy Signed Quote</Text>
                </Pressable>
                <Pressable
                  className="flex-1 items-center rounded-xl bg-emerald-600 py-2.5"
                  onPress={() => {
                    setPendingVerifyUri(signedRecord.uri)
                    router.navigate('/verify')
                  }}
                >
                  <Text className="text-xs font-bold text-white">Verify Offline Now</Text>
                </Pressable>
              </View>

              {copiedBanner ? (
                <Text className="text-center text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                  {copiedBanner}
                </Text>
              ) : null}
            </View>
          ) : null}

          <DiagnosticsCard diagnostic={diagnostic} />
        </ScrollView>
      </View>
    </SafeAreaView>
  )
}
