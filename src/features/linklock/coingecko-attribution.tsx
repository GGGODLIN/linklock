import Ionicons from '@expo/vector-icons/Ionicons'
import { useState } from 'react'
import { Linking, Pressable, Text, View } from 'react-native'

const COINGECKO_API_URL = 'https://www.coingecko.com/en/api'

export function CoinGeckoAttribution({ dataSource, isLive }: { dataSource?: string; isLive?: boolean }) {
  const [linkError, setLinkError] = useState<string | null>(null)

  async function handleOpen() {
    setLinkError(null)
    try {
      await Linking.openURL(COINGECKO_API_URL)
    } catch {
      setLinkError('Unable to open coingecko.com/en/api on this device.')
    }
  }

  return (
    <View className="gap-1">
      <Pressable
        accessibilityRole="link"
        className="flex-row items-center justify-between rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-2"
        onPress={() => void handleOpen()}
      >
        <Text className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
          Data provided by CoinGecko
          {dataSource ? ` · ${isLive === false ? 'Snapshot / Non-Live' : 'Live'}` : ''}
        </Text>
        <Ionicons color="#10B981" name="open-outline" size={14} />
      </Pressable>
      {linkError ? <Text className="text-[11px] text-amber-600">{linkError}</Text> : null}
    </View>
  )
}
