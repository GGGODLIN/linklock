import {
  computePoolImpactBps,
  formatBpsAsPercent,
  formatCompactUsd,
  multiplyDecimals,
  parseDecimalToScaled,
} from './money'
import type {
  CanonicalMintEntry,
  MintAuthenticityResult,
  ParsedSolanaPayUri,
  PoolDepthAssessment,
  ProxyQuoteV1,
} from './types'

export const CANONICAL_MAINNET_MINTS: readonly CanonicalMintEntry[] = [
  {
    network: 'mainnet-beta',
    symbol: 'SOL',
    name: 'Solana',
    mint: 'SOL',
    decimals: 9,
  },
  {
    network: 'mainnet-beta',
    symbol: 'USDC',
    name: 'USD Coin',
    mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    decimals: 6,
  },
  {
    network: 'mainnet-beta',
    symbol: 'USDT',
    name: 'Tether USD',
    mint: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    decimals: 6,
  },
  {
    network: 'mainnet-beta',
    symbol: 'JUP',
    name: 'Jupiter',
    mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    decimals: 6,
  },
  {
    network: 'mainnet-beta',
    symbol: 'BONK',
    name: 'Bonk',
    mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
    decimals: 5,
  },
  {
    network: 'mainnet-beta',
    symbol: 'WIF',
    name: 'dogwifhat',
    mint: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
    decimals: 6,
  },
  {
    network: 'mainnet-beta',
    symbol: 'PYTH',
    name: 'Pyth Network',
    mint: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
    decimals: 6,
  },
  {
    network: 'mainnet-beta',
    symbol: 'JitoSOL',
    name: 'Jito Staked SOL',
    mint: 'J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn',
    decimals: 9,
  },
  {
    network: 'mainnet-beta',
    symbol: 'mSOL',
    name: 'Marinade Staked SOL',
    mint: 'mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So',
    decimals: 9,
  },
] as const

const BY_MINT = new Map<string, CanonicalMintEntry>(CANONICAL_MAINNET_MINTS.map((entry) => [entry.mint, entry]))
const BY_SYMBOL_UPPER = new Map<string, CanonicalMintEntry>(
  CANONICAL_MAINNET_MINTS.map((entry) => [entry.symbol.toUpperCase(), entry]),
)

export function findCanonicalByMint(mint: string): CanonicalMintEntry | null {
  return BY_MINT.get(mint) ?? null
}

export function findCanonicalBySymbol(symbol: string): CanonicalMintEntry | null {
  return BY_SYMBOL_UPPER.get(symbol.trim().toUpperCase()) ?? null
}

function detectClaimedCanonicalSymbols(parsed: ParsedSolanaPayUri, quote: ProxyQuoteV1 | null): CanonicalMintEntry[] {
  const found = new Map<string, CanonicalMintEntry>()

  if (quote?.symbol) {
    const byQuoteSym = findCanonicalBySymbol(quote.symbol)
    if (byQuoteSym) found.set(byQuoteSym.mint, byQuoteSym)
  }

  const combinedText = [parsed.label ?? '', parsed.message ?? '', parsed.memo ?? ''].join(' ')
  if (combinedText.trim()) {
    for (const entry of CANONICAL_MAINNET_MINTS) {
      const escaped = entry.symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const re = new RegExp(`\\b${escaped}\\b`, 'i')
      if (re.test(combinedText)) {
        found.set(entry.mint, entry)
      }
    }
  }

  return Array.from(found.values())
}

/**
 * Honest 3-state mint authenticity check (Seat 7 + ts #12 + tv §2.5):
 * - Checks claimed canonical symbols BEFORE returning green MATCHES_CANONICAL so even a
 *   canonical mint (e.g. JUP) disguised with a conflicting label ("USDC") triggers SPOOF_MISMATCH.
 * - Catches fake SPL mints claiming "SOL" as well as any other canonical ticker.
 * - Keeps unknown long-tail mints that do not impersonate canonical symbols as UNVERIFIED_LONG_TAIL.
 */
export function evaluateMintAuthenticity(
  parsed: ParsedSolanaPayUri,
  quote: ProxyQuoteV1 | null,
): MintAuthenticityResult {
  const actualMint = parsed.splToken ?? 'SOL'
  const canonicalHit = findCanonicalByMint(actualMint)
  const claimedEntries = detectClaimedCanonicalSymbols(parsed, quote)
  const conflictingClaim = claimedEntries.find((entry) => entry.mint !== actualMint) ?? null

  if (conflictingClaim) {
    const actualDesc = canonicalHit
      ? `canonical ${canonicalHit.symbol} (${actualMint === 'SOL' ? 'Native SOL' : `${actualMint.slice(0, 6)}...${actualMint.slice(-6)}`})`
      : `spl-token mint ${actualMint.slice(0, 6)}...${actualMint.slice(-6)}`
    return {
      verdict: 'SPOOF_MISMATCH',
      claimedSymbol: conflictingClaim.symbol,
      canonicalEntry: canonicalHit,
      headline: `SPOOF ALERT: Claims "${conflictingClaim.symbol}" — Wrong Mint!`,
      detail: `Link or ticker claims ${conflictingClaim.symbol}, but the actual asset is ${actualDesc} instead of canonical ${conflictingClaim.symbol} (${conflictingClaim.mint === 'SOL' ? 'Native SOL' : `${conflictingClaim.mint.slice(0, 6)}...${conflictingClaim.mint.slice(-6)}`}). Do NOT sign blindly.`,
    }
  }

  if (canonicalHit) {
    return {
      verdict: 'MATCHES_CANONICAL',
      claimedSymbol: canonicalHit.symbol,
      canonicalEntry: canonicalHit,
      headline: `Verified Canonical ${canonicalHit.symbol}`,
      detail:
        actualMint === 'SOL'
          ? 'Native Solana (SOL) transfer — no SPL mint substitution possible.'
          : `Mint matches canonical Solana mainnet-beta ${canonicalHit.name} (${canonicalHit.symbol}).`,
    }
  }

  return {
    verdict: 'UNVERIFIED_LONG_TAIL',
    claimedSymbol: quote?.symbol ?? null,
    canonicalEntry: null,
    headline: 'Unverified Long-Tail SPL Mint',
    detail: quote?.tokenFound
      ? `Mint is not in the core canonical registry (${quote.symbol ?? 'unknown symbol'}). Token decimals & identity are unverified — check full mint address and pool depth below before paying.`
      : 'Mint is not in the core canonical registry and has no indexed Solana DEX pool on CoinGecko/GeckoTerminal.',
  }
}

export function assessPoolDepth(tokenAmount: string | null, quote: ProxyQuoteV1 | null): PoolDepthAssessment {
  // Strictly use topPool.reserveUsd per spec §2.6 (do not substitute totalReserveUsd when topPool is absent).
  const reserveUsd = quote?.topPool?.reserveUsd ?? null
  const paymentUsd = tokenAmount && quote?.priceUsd ? multiplyDecimals(tokenAmount, quote.priceUsd, 12) : null

  if (!reserveUsd) {
    return {
      tier: 'NO_POOL',
      reserveUsd: null,
      paymentUsd,
      impactBps: null,
      headline: 'No Active Solana DEX Pool Indexed',
    }
  }

  const rawImpact = paymentUsd ? computePoolImpactBps(paymentUsd, reserveUsd) : null
  const impactOverflow = rawImpact === 'OVERFLOW'
  const impactBps = impactOverflow ? null : rawImpact
  const reserveScaled = parseDecimalToScaled(reserveUsd)
  const scale = 10n ** 12n
  const thinReserveThreshold = 50_000n * scale
  const deepReserveThreshold = 500_000n * scale

  const isThinByReserve = reserveScaled !== null && reserveScaled < thinReserveThreshold
  const isThinByImpact = impactOverflow || (impactBps !== null && impactBps >= 200) // >= 2.00% of top pool

  if (isThinByReserve || isThinByImpact) {
    return {
      tier: 'THIN',
      reserveUsd,
      paymentUsd,
      impactBps,
      headline: impactOverflow
        ? `Extreme Impact (>10,000,000% of ${formatCompactUsd(reserveUsd)} top pool)`
        : impactBps !== null
          ? `Thin Pool (${formatCompactUsd(reserveUsd)} TVL · ${formatBpsAsPercent(impactBps).replace(/^\+/, '')} of top pool)`
          : `Thin Liquidity Pool (${formatCompactUsd(reserveUsd)} TVL)`,
    }
  }

  if (reserveScaled !== null && reserveScaled >= deepReserveThreshold && (impactBps === null || impactBps < 50)) {
    return {
      tier: 'DEEP',
      reserveUsd,
      paymentUsd,
      impactBps,
      headline: `Deep Liquidity (${formatCompactUsd(reserveUsd)} TVL)`,
    }
  }

  return {
    tier: 'MODERATE',
    reserveUsd,
    paymentUsd,
    impactBps,
    headline: `Moderate Liquidity (${formatCompactUsd(reserveUsd)} TVL)`,
  }
}
