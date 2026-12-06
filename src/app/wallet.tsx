import { useMobileWallet } from '@wallet-ui/react-native-kit'
import { useRouter } from 'expo-router'
import { useState } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { AppClusterSwitcher } from '@/features/core/ui/app-cluster-switcher'
import { CoinGeckoAttribution } from '@/features/linklock/coingecko-attribution'
import { DiagnosticsCard } from '@/features/linklock/diagnostics-card'
import { fetchProxyHealth, getProxyBaseUrl } from '@/features/linklock/proxy-client'
import type { ProxyHealthResult } from '@/features/linklock/proxy-client'
import { WalletHeaderBar } from '@/features/linklock/wallet-header-bar'

export default function WalletScreen() {
  const router = useRouter()
  const { account } = useMobileWallet()
  const [health, setHealth] = useState<ProxyHealthResult | null>(null)
  const [checking, setChecking] = useState(false)

  async function handleHealthCheck() {
    setChecking(true)
    const res = await fetchProxyHealth()
    setHealth(res)
    setChecking(false)
  }

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1 }}>
      <View className="flex-1 bg-neutral-50 dark:bg-neutral-950">
        <ScrollView className="flex-1" contentContainerClassName="gap-3.5 px-4 pb-8 pt-2" style={{ flex: 1 }}>
          <WalletHeaderBar subtitle="Mobile Wallet Adapter · Seeker Genesis · Proxy Health" />

          <View className="gap-2.5 rounded-2xl border border-neutral-200 bg-white p-3.5 dark:border-neutral-800 dark:bg-neutral-900">
            <Text className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
              Solana Cluster & Connected Account
            </Text>
            <AppClusterSwitcher />
            <Pressable
              className="items-center rounded-xl border border-neutral-300 bg-neutral-100 py-2 dark:border-neutral-700 dark:bg-neutral-800"
              onPress={() => router.navigate('/settings/cluster')}
            >
              <Text className="text-xs font-semibold text-neutral-900 dark:text-neutral-100">
                Configure Cluster & Mainnet RPC
              </Text>
            </Pressable>

            {account ? (
              <View className="gap-1 rounded-xl bg-neutral-50 p-3 dark:bg-neutral-950">
                <Text className="text-[11px] font-medium text-neutral-500 dark:text-neutral-400">
                  Connected MWA Public Key
                </Text>
                <Text className="font-mono text-xs text-neutral-900 dark:text-neutral-100" selectable>
                  {account.address}
                </Text>
                <Text className="mt-1 text-[11px] text-neutral-500 dark:text-neutral-400">
                  Use &quot;Check .skr / SGT (RPC)&quot; in the header above to optionally verify Seeker Genesis Token
                  or .skr domain via Solana Mainnet RPC.
                </Text>
              </View>
            ) : (
              <Text className="text-xs text-neutral-500 dark:text-neutral-400">
                No wallet connected. Tap &quot;Connect MWA&quot; above to pair with a Solana Mobile wallet or Fake
                Wallet.
              </Text>
            )}
          </View>

          <View className="gap-2.5 rounded-2xl border border-neutral-200 bg-white p-3.5 dark:border-neutral-800 dark:bg-neutral-900">
            <Text className="text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
              Zero-Key CoinGecko Proxy & Privacy Boundary
            </Text>
            <Text className="font-mono text-xs text-neutral-700 dark:text-neutral-300" selectable>
              {getProxyBaseUrl()}
            </Text>
            <Text className="text-xs text-neutral-500 dark:text-neutral-400">
              Zero API keys bundled in APK. Market proxy strictly accepts only mint + fiat (recipient, amount, memo, and
              wallet keys never sent to proxy). Optional .skr and SGT lookups query public Solana RPC only when you
              explicitly tap Check/Resolve.
            </Text>

            <Pressable
              className="items-center rounded-xl bg-neutral-900 py-2.5 dark:bg-white"
              disabled={checking}
              onPress={() => void handleHealthCheck()}
            >
              <Text className="text-xs font-bold text-white dark:text-neutral-950">
                {checking ? 'Checking /api/v1/health...' : 'Test Proxy /api/v1/health'}
              </Text>
            </Pressable>

            {health ? (
              <View
                className={`rounded-xl border p-2.5 ${
                  health.ok ? 'border-emerald-500/40 bg-emerald-500/10' : 'border-red-500/40 bg-red-500/10'
                }`}
              >
                <Text
                  className={`text-xs font-semibold ${
                    health.ok ? 'text-emerald-800 dark:text-emerald-200' : 'text-red-700 dark:text-red-300'
                  }`}
                >
                  {health.ok
                    ? `Healthy (${health.upstreamMode ?? 'ok'} · v${health.version ?? '1.0.0'})`
                    : `Health check failed: ${health.error ?? 'Unknown error'}`}
                </Text>
              </View>
            ) : null}

            <CoinGeckoAttribution />
          </View>

          <DiagnosticsCard diagnostic={health?.diagnostic ?? null} />
        </ScrollView>
      </View>
    </SafeAreaView>
  )
}
