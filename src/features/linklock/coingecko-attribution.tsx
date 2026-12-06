import Ionicons from '@expo/vector-icons/Ionicons'
import { Linking, Pressable, Text } from 'react-native'

const COINGECKO_API_URL = 'https://www.coingecko.com/en/api'

export function CoinGeckoAttribution({
  dataSource,
  isLive,
}: {
  dataSource?: string
  isLive?: boolean
}) {
  return (
    <Pressable
      accessibilityRole="link"
      className="flex-row items-center justify-between rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-3 py-2"
      onPress={() => {
        void Linking.openURL(COINGECKO_API_URL)
      }}
    >
      <Text className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
        Data provided by CoinGecko
        {dataSource ? ` · ${isLive === false ? 'Snapshot Fallback' : 'Live'}` : ''}
      </Text>
      <Ionicons color="#10B981" name="open-outline" size={14} />
    </Pressable>
  )
}
