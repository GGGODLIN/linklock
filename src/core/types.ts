export type SupportedFiat = 'USD' | 'TWD' | 'EUR' | 'JPY' | 'SGD'

export const SUPPORTED_FIATS: readonly SupportedFiat[] = ['USD', 'TWD', 'EUR', 'JPY', 'SGD'] as const

export type SolanaNetwork = 'mainnet-beta' | 'devnet' | 'testnet'

export type CanonicalVerdictCode = 'MATCHES_CANONICAL' | 'SPOOF_MISMATCH' | 'UNVERIFIED_LONG_TAIL'

export type PoolDepthTier = 'DEEP' | 'MODERATE' | 'THIN' | 'NO_POOL'

export type RefundRule = 'FIXED_TOKEN' | 'FIAT_EQUIVALENT'

export interface ParsedSolanaPayUri {
  rawUri: string
  recipient: string
  amount: string | null
  splToken: string | null
  references: string[]
  label: string | null
  message: string | null
  memo: string | null
  isNativeSol: boolean
}

export interface TopPoolSummary {
  address: string
  name: string
  dex: string
  reserveUsd: string
  volume24hUsd: string | null
}

export interface ProxyQuoteV1 {
  schemaVersion: '1.0'
  network: 'mainnet-beta'
  mint: string
  fiat: SupportedFiat
  tokenFound: boolean
  symbol: string | null
  name: string | null
  decimals: number | null
  priceUsd: string | null
  priceFiat: string | null
  fxRatePerUsd: string
  topPool: TopPoolSummary | null
  totalReserveUsd: string | null
  volume24hUsd: string | null
  priceSourceTimestamp: string | null
  priceTimestampSource: 'coingecko_upstream' | 'geckoterminal_spot_fetch' | 'fallback_snapshot' | 'unavailable'
  dataSource: 'coingecko_pro' | 'coingecko_demo' | 'coingecko_public' | 'geckoterminal_coingecko' | 'fallback_snapshot'
  isLive: boolean
  staleWarning: string | null
  attribution: {
    text: string
    url: string
  }
}

export interface CanonicalMintEntry {
  network: 'mainnet-beta'
  symbol: string
  name: string
  mint: string
  decimals: number
}

export interface MintAuthenticityResult {
  verdict: CanonicalVerdictCode
  claimedSymbol: string | null
  canonicalEntry: CanonicalMintEntry | null
  headline: string
  detail: string
}

export interface PoolDepthAssessment {
  tier: PoolDepthTier
  reserveUsd: string | null
  paymentUsd: string | null
  impactBps: number | null
  headline: string
}

export interface PreSignCheckPayloadV1 {
  schema: 'linklock:v1'
  kind: 'pre_sign_check'
  paymentStatus: 'UNVERIFIED_PRE_SIGN_ONLY'
  network: SolanaNetwork
  isDemo: boolean
  signer: string
  recipient: string
  mint: string
  symbol: string
  tokenAmount: string
  fiatCurrency: SupportedFiat
  fiatValue: string
  agreedFiatBudget: string | null
  fiatDriftBps: number | null
  unitPriceFiat: string
  mintVerdict: CanonicalVerdictCode
  poolDepthTier: PoolDepthTier
  topPoolReserveUsd: string | null
  priceSourceTimestamp: string
  signedAt: string
  expiresAt: string
}

export interface RateLockQuotePayloadV1 {
  schema: 'linklock:v1'
  kind: 'rate_lock'
  signerRole: 'PAYEE_SELF_ATTESTED'
  network: SolanaNetwork
  isDemo: boolean
  signer: string
  recipient: string
  mint: string
  symbol: string
  tokenAmount: string
  fiatCurrency: SupportedFiat
  fiatAmount: string
  unitPriceFiat: string
  refundRule: RefundRule
  note: string | null
  priceSourceTimestamp: string
  signedAt: string
  expiresAt: string
}

export type LinkLockPayloadV1 = PreSignCheckPayloadV1 | RateLockQuotePayloadV1

export interface SignedEnvelopeRecord {
  id: string
  uri: string
  payload: LinkLockPayloadV1
  signatureBase64Url: string
  canonicalMessage: string
  createdAt: string
}

export type VerifyStatus =
  'VALID' | 'VALID_EXPIRED' | 'INVALID_SIGNATURE' | 'UNSUPPORTED_VERSION' | 'UNPARSEABLE' | 'VERIFIER_ERROR'

export interface VerifyEnvelopeResult {
  status: VerifyStatus
  headline: string
  detail: string
  payload: LinkLockPayloadV1 | null
  signatureBase64Url: string | null
  canonicalMessage: string | null
  expiredByMs: number | null
  remainingMs: number | null
  checkedAtIso: string
  elapsedMs: number
}

export interface DiagnosticRecord {
  opId: string
  stage: string
  source: string
  ok: boolean
  errorCode: string | null
  elapsedMs: number
  timestamp: string
}
