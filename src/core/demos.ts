import type { SupportedFiat } from './types'

export interface JudgeDemoScenario {
  id: string
  shortLabel: string
  title: string
  subtitle: string
  uri: string
  defaultFiat: SupportedFiat
  defaultAgreedBudget: string
  badgeTone: 'safe' | 'danger' | 'warn'
}

/**
 * 4 realistic one-tap judge demo scenarios (zero wallet required to inspect).
 * Uses well-known public Solana addresses & live CoinGecko/GeckoTerminal market data.
 */
export const JUDGE_DEMO_SCENARIOS: readonly JudgeDemoScenario[] = [
  {
    id: 'legit-sol',
    shortLabel: 'Safe SOL',
    title: 'Standard SOL Coffee Transfer',
    subtitle: 'Canonical SOL · Deep pool · Matches NT$850 budget',
    uri: 'solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=0.43&label=Taipei%20Roastery&message=Pour-over%20coffee%20split',
    defaultFiat: 'TWD',
    defaultAgreedBudget: '850',
    badgeTone: 'safe',
  },
  {
    id: 'spoof-usdc',
    shortLabel: 'Spoof USDC',
    title: 'Spoofed "USDC" Lookalike Mint Trap',
    subtitle: 'Label says "USDC" · Wrong spl-token mint caught instantly',
    uri: 'solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=250&spl-token=FakeUSDCMint1111111111111111111111111111111&label=Invoice%20USDC&message=250%20USDC%20deposit',
    defaultFiat: 'USD',
    defaultAgreedBudget: '250',
    badgeTone: 'danger',
  },
  {
    id: 'fiat-drift',
    shortLabel: 'Fiat Drift',
    title: 'Agreed-Fiat Overcharge Drift (+24%)',
    subtitle: 'Canonical JUP · Asks 160 JUP vs $25.00 agreed price',
    uri: 'solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=160&spl-token=JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN&label=Group%20Dinner&message=Agreed%2025%20USD%20share',
    defaultFiat: 'USD',
    defaultAgreedBudget: '25',
    badgeTone: 'warn',
  },
  {
    id: 'canonical-usdc',
    shortLabel: 'Real USDC',
    title: 'Canonical USDC Payment Link',
    subtitle: 'Official Circle mint · Deep $8B+ Solana liquidity',
    uri: 'solana:vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg?amount=49.99&spl-token=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&label=Hardware%20Pickup&message=49.99%20USDC%20order',
    defaultFiat: 'USD',
    defaultAgreedBudget: '50',
    badgeTone: 'safe',
  },
] as const
