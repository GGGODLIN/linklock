import Ionicons from '@expo/vector-icons/Ionicons'
import { getPrimarySkrDomain } from '@solana-mobile/skr-domain'
import { hasSeekerGenesisToken } from '@solana-mobile/skr-genesis-token'
import type { Address } from '@solana/kit'
import { useMobileWallet } from '@wallet-ui/react-native-kit'
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { mainnetRpc } from '@/features/wallet/data-access/mainnet-rpc'
import { ellipsify } from '@/features/wallet/util/ellipsify'

const RPC_TIMEOUT_MS = 2500

async function withTimeout<T>(promise: Promise<T>, fallback: T): Promise<T> {
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => setTimeout(() => resolve(fallback), RPC_TIMEOUT_MS)),
    ])
  } catch {
    return fallback
  }
}

export function WalletHeaderBar({ subtitle }: { subtitle: string }) {
  const { account, connect, disconnect } = useMobileWallet()
  const [busy, setBusy] = useState(false)
  const [checkingSeeker, setCheckingSeeker] = useState(false)
  const [seekerState, setSeekerState] = useState<{
    address: string
    skr: string | null
    hasSgt: boolean
  } | null>(null)

  const currentSeeker = account && seekerState && seekerState.address === account.address ? seekerState : null

  async function handlePress() {
    setBusy(true)
    try {
      if (account) {
        await disconnect()
        setSeekerState(null)
      } else {
        await connect()
      }
    } catch {
      // Wallet adapter cancellation is user-driven.
    } finally {
      setBusy(false)
    }
  }

  // Opt-in Solana RPC lookup (ts #9): wallet public key is never sent to public RPC unless user taps Check.
  async function handleCheckSeekerIdentity() {
    if (!account) return
    setCheckingSeeker(true)
    try {
      const addr = account.address as Address
      const [skr, hasSgt] = await Promise.all([
        withTimeout(getPrimarySkrDomain(mainnetRpc, addr), null),
        withTimeout(hasSeekerGenesisToken(mainnetRpc, addr), false),
      ])
      setSeekerState({
        address: account.address,
        skr: typeof skr === 'string' && skr.length > 0 ? skr : null,
        hasSgt: Boolean(hasSgt),
      })
    } finally {
      setCheckingSeeker(false)
    }
  }

  return (
    <View className="rounded-2xl border border-neutral-200 bg-white p-3.5 dark:border-neutral-800 dark:bg-neutral-900">
      <View className="flex-row items-center justify-between gap-2">
        <View className="flex-1">
          <View className="flex-row items-center gap-1.5">
            <Ionicons color="#10B981" name="shield-checkmark" size={18} />
            <Text className="text-lg font-bold tracking-tight text-neutral-950 dark:text-white">LinkLock</Text>
          </View>
          <Text className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400">{subtitle}</Text>
        </View>

        <Pressable
          className={`rounded-xl px-3 py-2 ${
            account
              ? 'border border-neutral-300 bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800'
              : 'bg-emerald-600'
          }`}
          disabled={busy}
          onPress={() => void handlePress()}
        >
          <Text
            className={`text-xs font-semibold ${account ? 'text-neutral-900 dark:text-neutral-100' : 'text-white'}`}
          >
            {busy ? 'Opening MWA...' : account ? 'Disconnect' : 'Connect MWA'}
          </Text>
        </Pressable>
      </View>

      {account ? (
        <View className="mt-1.5 flex-row flex-wrap items-center gap-1.5">
          <View className="rounded-full bg-indigo-500/15 px-2 py-0.5">
            <Text className="text-[11px] font-medium text-indigo-700 dark:text-indigo-300">
              {currentSeeker?.skr ?? ellipsify(account.address, 5)}
            </Text>
          </View>
          {currentSeeker ? (
            <View
              className={`rounded-full px-2 py-0.5 ${
                currentSeeker.hasSgt ? 'bg-emerald-500/15' : 'bg-neutral-200 dark:bg-neutral-800'
              }`}
            >
              <Text
                className={`text-[11px] font-medium ${
                  currentSeeker.hasSgt
                    ? 'text-emerald-700 dark:text-emerald-300'
                    : 'text-neutral-600 dark:text-neutral-400'
                }`}
              >
                {currentSeeker.hasSgt ? 'Seeker Genesis Verified' : 'Non-Seeker / Emulator'}
              </Text>
            </View>
          ) : (
            <Pressable
              className="rounded-full border border-neutral-300 bg-neutral-100 px-2 py-0.5 dark:border-neutral-700 dark:bg-neutral-800"
              disabled={checkingSeeker}
              onPress={() => void handleCheckSeekerIdentity()}
            >
              <Text className="text-[11px] font-medium text-neutral-700 dark:text-neutral-300">
                {checkingSeeker ? 'Checking RPC...' : 'Check .skr / SGT (RPC)'}
              </Text>
            </Pressable>
          )}
        </View>
      ) : null}
    </View>
  )
}
