import '../global.css'

import Ionicons from '@expo/vector-icons/Ionicons'
import * as Linking from 'expo-linking'
import { useRouter } from 'expo-router'
import { Tabs } from 'expo-router/js-tabs'
import { useEffect } from 'react'
import { AppProviders } from '@/features/core/data-access/app-providers'
import { setPendingGuardUri, setPendingVerifyUri } from '@/features/linklock/receipt-store'
import { useTheme } from '@/features/shell/data-access/use-theme'
import { normalizeIncomingLinkLockPath } from './+native-intent'

export default function Layout() {
  return (
    <AppProviders>
      <AppTabs />
    </AppProviders>
  )
}

function AppTabs() {
  const { backgroundColor, isDark, mutedColor, tintColor } = useTheme()
  const router = useRouter()

  useEffect(() => {
    const handleUrl = (url: string | null) => {
      if (!url) return
      const resolved = normalizeIncomingLinkLockPath(url)
      if (resolved.target === '/' && resolved.uri) {
        setPendingGuardUri(resolved.uri)
        router.navigate('/')
      } else if (resolved.target === '/verify' && resolved.uri) {
        setPendingVerifyUri(resolved.uri)
        router.navigate('/verify')
      }
    }

    void Linking.getInitialURL().then(handleUrl)
    const sub = Linking.addEventListener('url', ({ url }) => handleUrl(url))
    return () => sub.remove()
  }, [router])

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor },
        tabBarActiveTintColor: tintColor,
        tabBarHideOnKeyboard: true,
        tabBarInactiveTintColor: mutedColor,
        tabBarStyle: {
          backgroundColor,
          borderTopColor: isDark ? '#1F2937' : '#E5E7EB',
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons
              color={color as string}
              name={focused ? 'shield-checkmark' : 'shield-checkmark-outline'}
              size={size}
            />
          ),
          title: 'Guard',
        }}
      />
      <Tabs.Screen
        name="ratelock"
        options={{
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons color={color as string} name={focused ? 'qr-code' : 'qr-code-outline'} size={size} />
          ),
          title: 'RateLock',
        }}
      />
      <Tabs.Screen
        name="verify"
        options={{
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons
              color={color as string}
              name={focused ? 'checkmark-done-circle' : 'checkmark-done-circle-outline'}
              size={size}
            />
          ),
          title: 'Verify',
        }}
      />
      <Tabs.Screen
        name="wallet"
        options={{
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons color={color as string} name={focused ? 'wallet' : 'wallet-outline'} size={size} />
          ),
          title: 'Wallet',
        }}
      />
      <Tabs.Screen name="tools" options={{ href: null }} />
      <Tabs.Screen name="settings" options={{ href: null }} />
    </Tabs>
  )
}
