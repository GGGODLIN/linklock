import Ionicons from '@expo/vector-icons/Ionicons'
import type { Address } from '@solana/kit'
import { useMobileWallet } from '@wallet-ui/react-native-kit'
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import { useGetPrimarySkrDomain } from '@/features/wallet/data-access/use-get-primary-skr-domain'
import { useHasSeekerGenesisToken } from '@/features/wallet/data-access/use-has-seeker-genesis-token'
import { ellipsify } from '@/features/wallet/util/ellipsify'

function ConnectedBadges({ address }: { address: Address }) {
  const skrQuery = useGetPrimarySkrDomain(address)
  const sgtQuery = useHasSeekerGenesisToken(address)

  return (
    <View className="mt-1.5 flex-row flex-wrap items-center gap-1.5">
      <View className="rounded-full bg-indigo-500/15 px-2 py-0.5">
        <Text className="text-[11px] font-medium text-indigo-700 dark:text-indigo-300">
          {skrQuery.data ? skrQuery.data : ellipsify(address, 5)}
        </Text>
      </View>
      <View
        className={`rounded-full px-2 py-0.5 ${
          sgtQuery.data ? 'bg-emerald-500/15' : 'bg-neutral-200 dark:bg-neutral-800'
        }`}
      >
        <Text
          className={`text-[11px] font-medium ${
            sgtQuery.data ? 'text-emerald-700 dark:text-emerald-300' : 'text-neutral-600 dark:text-neutral-400'
          }`}
        >
          {sgtQuery.data ? 'Seeker Genesis Verified' : 'Non-Seeker / Emulator'}
        </Text>
      </View>
    </View>
  )
}

export function WalletHeaderBar({ subtitle }: { subtitle: string }) {
  const { account, connect, disconnect } = useMobileWallet()
  const [busy, setBusy] = useState(false)

  async function handlePress() {
    setBusy(true)
    try {
      if (account) {
        await disconnect()
      } else {
        await connect()
      }
    } catch {
      // Wallet adapter cancellation is user-driven; ignore noiseless dismissal.
    } finally {
      setBusy(false)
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
            account ? 'border border-neutral-300 bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800' : 'bg-emerald-600'
          }`}
          disabled={busy}
          onPress={() => void handlePress()}
        >
          <Text
            className={`text-xs font-semibold ${
              account ? 'text-neutral-900 dark:text-neutral-100' : 'text-white'
            }`}
          >
            {busy ? 'Opening MWA...' : account ? 'Disconnect' : 'Connect MWA'}
          </Text>
        </Pressable>
      </View>

      {account ? <ConnectedBadges address={account.address} /> : null}
    </View>
  )
}
