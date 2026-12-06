import type { DiagnosticRecord, ProxyQuoteV1, SupportedFiat } from '@/core'

const DEFAULT_PROXY_URL = 'http://127.0.0.1:8787'
const REQUEST_TIMEOUT_MS = 5000

export function getProxyBaseUrl(): string {
  const configured = process.env.EXPO_PUBLIC_LINKLOCK_PROXY_URL?.trim()
  return (configured && configured.length > 0 ? configured : DEFAULT_PROXY_URL).replace(/\/+$/, '')
}

function createOpId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

export function logLinkLockDiagnostic(diag: DiagnosticRecord): void {
  // Structured logcat output with zero secrets or PII (Seat 5 guardrail).
  console.log(JSON.stringify({ tag: 'LinkLock', ...diag }))
}

export interface QuoteFetchResult {
  quote: ProxyQuoteV1 | null
  error: string | null
  diagnostic: DiagnosticRecord
}

export async function fetchMarketQuote(mint: string, fiat: SupportedFiat): Promise<QuoteFetchResult> {
  const opId = createOpId('quote')
  const start = Date.now()
  const baseUrl = getProxyBaseUrl()
  // Privacy boundary (Seat 7): send ONLY mint and fiat — never recipient, amount, label, or memo.
  const url = `${baseUrl}/api/v1/quote?mint=${encodeURIComponent(mint)}&fiat=${encodeURIComponent(fiat)}`

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    const elapsedMs = Date.now() - start

    if (!res.ok) {
      let errCode = `HTTP_${res.status}`
      let errMsg = `Proxy returned HTTP ${res.status}`
      try {
        const errBody = (await res.json()) as { error?: string; code?: string }
        if (errBody.code) errCode = errBody.code
        if (errBody.error) errMsg = errBody.error
      } catch {
        // Keep status error message
      }
      const diagnostic: DiagnosticRecord = {
        opId,
        stage: 'proxy_quote',
        source: baseUrl,
        ok: false,
        errorCode: errCode,
        elapsedMs,
        timestamp: new Date().toISOString(),
      }
      logLinkLockDiagnostic(diagnostic)
      return { quote: null, error: errMsg, diagnostic }
    }

    const body = (await res.json()) as ProxyQuoteV1
    const diagnostic: DiagnosticRecord = {
      opId,
      stage: 'proxy_quote',
      source: body.dataSource,
      ok: true,
      errorCode: body.isLive ? null : 'FALLBACK_SNAPSHOT',
      elapsedMs,
      timestamp: new Date().toISOString(),
    }
    logLinkLockDiagnostic(diagnostic)
    return { quote: body, error: null, diagnostic }
  } catch (err) {
    const elapsedMs = Date.now() - start
    const isAbort = err instanceof Error && err.name === 'AbortError'
    const errorCode = isAbort ? 'TIMEOUT_5S' : 'NETWORK_ERROR'
    const error = isAbort
      ? 'Market proxy timed out after 5 seconds. Check connection or retry.'
      : err instanceof Error
        ? err.message
        : 'Unable to reach LinkLock market proxy.'

    const diagnostic: DiagnosticRecord = {
      opId,
      stage: 'proxy_quote',
      source: baseUrl,
      ok: false,
      errorCode,
      elapsedMs,
      timestamp: new Date().toISOString(),
    }
    logLinkLockDiagnostic(diagnostic)
    return { quote: null, error, diagnostic }
  } finally {
    clearTimeout(timer)
  }
}

export interface ProxyHealthResult {
  ok: boolean
  upstreamMode: string | null
  version: string | null
  error: string | null
  diagnostic: DiagnosticRecord
}

export async function fetchProxyHealth(): Promise<ProxyHealthResult> {
  const opId = createOpId('health')
  const start = Date.now()
  const baseUrl = getProxyBaseUrl()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

  try {
    const res = await fetch(`${baseUrl}/api/v1/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
    const elapsedMs = Date.now() - start
    if (!res.ok) {
      const diagnostic: DiagnosticRecord = {
        opId,
        stage: 'proxy_health',
        source: baseUrl,
        ok: false,
        errorCode: `HTTP_${res.status}`,
        elapsedMs,
        timestamp: new Date().toISOString(),
      }
      logLinkLockDiagnostic(diagnostic)
      return { ok: false, upstreamMode: null, version: null, error: `HTTP ${res.status}`, diagnostic }
    }
    const data = (await res.json()) as { ok?: boolean; upstreamMode?: string; version?: string }
    const diagnostic: DiagnosticRecord = {
      opId,
      stage: 'proxy_health',
      source: data.upstreamMode ?? baseUrl,
      ok: Boolean(data.ok),
      errorCode: null,
      elapsedMs,
      timestamp: new Date().toISOString(),
    }
    logLinkLockDiagnostic(diagnostic)
    return {
      ok: Boolean(data.ok),
      upstreamMode: data.upstreamMode ?? null,
      version: data.version ?? null,
      error: null,
      diagnostic,
    }
  } catch (err) {
    const elapsedMs = Date.now() - start
    const diagnostic: DiagnosticRecord = {
      opId,
      stage: 'proxy_health',
      source: baseUrl,
      ok: false,
      errorCode: 'NETWORK_ERROR',
      elapsedMs,
      timestamp: new Date().toISOString(),
    }
    logLinkLockDiagnostic(diagnostic)
    return {
      ok: false,
      upstreamMode: null,
      version: null,
      error: err instanceof Error ? err.message : 'Health check failed',
      diagnostic,
    }
  } finally {
    clearTimeout(timer)
  }
}
