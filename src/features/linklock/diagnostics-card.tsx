import Ionicons from '@expo/vector-icons/Ionicons'
import * as Clipboard from 'expo-clipboard'
import { useState } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { DiagnosticRecord } from '@/core'

export function DiagnosticsCard({ diagnostic }: { diagnostic: DiagnosticRecord | null }) {
  const [expanded, setExpanded] = useState(false)
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle')

  if (!diagnostic) return null

  const summaryJson = JSON.stringify(diagnostic, null, 2)

  async function handleCopy() {
    try {
      const ok = await Clipboard.setStringAsync(summaryJson)
      setCopyStatus(ok ? 'copied' : 'failed')
    } catch {
      setCopyStatus('failed')
    }
    setTimeout(() => setCopyStatus('idle'), 1800)
  }

  return (
    <View className="rounded-xl border border-neutral-200 bg-neutral-50 px-3 py-2 dark:border-neutral-800 dark:bg-neutral-900">
      <Pressable className="flex-row items-center justify-between" onPress={() => setExpanded((prev) => !prev)}>
        <View className="flex-row items-center gap-2">
          <View className={`h-2 w-2 rounded-full ${diagnostic.ok ? 'bg-emerald-500' : 'bg-amber-500'}`} />
          <Text className="text-xs font-medium text-neutral-600 dark:text-neutral-400">
            Diagnostics · {diagnostic.stage} · {diagnostic.elapsedMs}ms
          </Text>
        </View>
        <Ionicons color="#737373" name={expanded ? 'chevron-up' : 'chevron-down'} size={15} />
      </Pressable>

      {expanded ? (
        <View className="mt-2 gap-2">
          <Text className="font-mono text-[11px] text-neutral-600 dark:text-neutral-300" selectable>
            {summaryJson}
          </Text>
          <Pressable
            className="self-start rounded-lg bg-neutral-200 px-2.5 py-1 dark:bg-neutral-800"
            onPress={() => void handleCopy()}
          >
            <Text className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
              {copyStatus === 'copied'
                ? 'Copied Diagnostics'
                : copyStatus === 'failed'
                  ? 'Clipboard Unavailable'
                  : 'Copy Diagnostics (No Secrets)'}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  )
}
