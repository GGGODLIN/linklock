import { normalizeIncomingLinkLockPath } from '@/core'
import { setPendingGuardUri, setPendingVerifyUri } from '@/features/linklock/receipt-store'

export { normalizeIncomingLinkLockPath }

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  const resolved = normalizeIncomingLinkLockPath(path)
  if (resolved.target === '/' && resolved.uri) {
    setPendingGuardUri(resolved.uri)
    return '/'
  }
  if (resolved.target === '/verify' && resolved.uri) {
    setPendingVerifyUri(resolved.uri)
    return '/verify'
  }
  return path
}
