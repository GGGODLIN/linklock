import { isNonNegativeDecimal, isPositiveDecimal } from '@/core'
import type { DiagnosticRecord, ProxyQuoteV1, SupportedFiat } from '@/core'

const DEFAULT_PROXY_URL = 'https://linklock-proxy.vercel.app'
const REQUEST_TIMEOUT_MS = 5000

const VALID_DATA_SOURCES = new Set([
  'coingecko_pro',
  'coingecko_demo',
  'coingecko_public',
  'geckoterminal_coingecko',
  'fallback_snapshot',
])

const VALID_TS_SOURCES = new Set(['coingecko_upstream', 'geckoterminal_spot_fetch', 'fallback_snapshot', 'unavailable'])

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

/**
 * Validates HTTP 200 proxy JSON against expected mint/fiat and v1 schema before trusting it (ts #8).
 */
export function validateProxyQuoteResponse(
  raw: unknown,
  expectedMint: string,
  expectedFiat: SupportedFiat,
): { ok: true; quote: ProxyQuoteV1 } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Proxy returned non-object JSON payload.' }
  }
  const rec = raw as Record<string, unknown>

  if (rec.schemaVersion !== '1.0') {
    return { ok: false, error: `Unsupported proxy schema version "${String(rec.schemaVersion)}".` }
  }
  if (rec.network !== 'mainnet-beta') {
    return { ok: false, error: `Unexpected quote network "${String(rec.network)}".` }
  }
  if (rec.mint !== expectedMint) {
    return { ok: false, error: `Proxy response mint mismatch (expected ${expectedMint}, got ${String(rec.mint)}).` }
  }
  if (rec.fiat !== expectedFiat) {
    return { ok: false, error: `Proxy response fiat mismatch (expected ${expectedFiat}, got ${String(rec.fiat)}).` }
  }
  if (typeof rec.tokenFound !== 'boolean' || typeof rec.isLive !== 'boolean') {
    return { ok: false, error: 'Proxy response missing required boolean tokenFound/isLive fields.' }
  }
  if (typeof rec.dataSource !== 'string' || !VALID_DATA_SOURCES.has(rec.dataSource)) {
    return { ok: false, error: `Unrecognized proxy dataSource "${String(rec.dataSource)}".` }
  }
  if (typeof rec.priceTimestampSource !== 'string' || !VALID_TS_SOURCES.has(rec.priceTimestampSource)) {
    return { ok: false, error: `Unrecognized priceTimestampSource "${String(rec.priceTimestampSource)}".` }
  }
  if (typeof rec.fxRatePerUsd !== 'string' || !isNonNegativeDecimal(rec.fxRatePerUsd)) {
    return { ok: false, error: 'Proxy response has invalid fxRatePerUsd.' }
  }
  if (rec.priceUsd !== null && (typeof rec.priceUsd !== 'string' || !isNonNegativeDecimal(rec.priceUsd))) {
    return { ok: false, error: 'Proxy response has invalid priceUsd.' }
  }
  if (rec.priceFiat !== null && (typeof rec.priceFiat !== 'string' || !isNonNegativeDecimal(rec.priceFiat))) {
    return { ok: false, error: 'Proxy response has invalid priceFiat.' }
  }
  if (
    rec.priceSourceTimestamp !== null &&
    (typeof rec.priceSourceTimestamp !== 'string' || !Number.isFinite(Date.parse(rec.priceSourceTimestamp)))
  ) {
    return { ok: false, error: 'Proxy response has invalid priceSourceTimestamp.' }
  }
  if (rec.symbol !== null && typeof rec.symbol !== 'string') {
    return { ok: false, error: 'Proxy response has invalid symbol type.' }
  }
  if (rec.name !== null && typeof rec.name !== 'string') {
    return { ok: false, error: 'Proxy response has invalid name type.' }
  }
  if (
    rec.decimals !== null &&
    (typeof rec.decimals !== 'number' || !Number.isInteger(rec.decimals) || rec.decimals < 0 || rec.decimals > 18)
  ) {
    return { ok: false, error: 'Proxy response has invalid decimals.' }
  }
  if (
    rec.totalReserveUsd !== null &&
    (typeof rec.totalReserveUsd !== 'string' || !isNonNegativeDecimal(rec.totalReserveUsd))
  ) {
    return { ok: false, error: 'Proxy response has invalid totalReserveUsd.' }
  }
  if (rec.volume24hUsd !== null && (typeof rec.volume24hUsd !== 'string' || !isNonNegativeDecimal(rec.volume24hUsd))) {
    return { ok: false, error: 'Proxy response has invalid volume24hUsd.' }
  }
  if (rec.staleWarning !== null && typeof rec.staleWarning !== 'string') {
    return { ok: false, error: 'Proxy response has invalid staleWarning.' }
  }
  if (rec.topPool !== null) {
    if (typeof rec.topPool !== 'object' || Array.isArray(rec.topPool)) {
      return { ok: false, error: 'Proxy response has invalid topPool object.' }
    }
    const pool = rec.topPool as Record<string, unknown>
    if (
      typeof pool.address !== 'string' ||
      typeof pool.name !== 'string' ||
      typeof pool.dex !== 'string' ||
      typeof pool.reserveUsd !== 'string' ||
      !isNonNegativeDecimal(pool.reserveUsd) ||
      (pool.volume24hUsd !== null &&
        (typeof pool.volume24hUsd !== 'string' || !isNonNegativeDecimal(pool.volume24hUsd)))
    ) {
      return { ok: false, error: 'Proxy response has malformed topPool fields.' }
    }
  }
  if (rec.isLive && rec.dataSource === 'fallback_snapshot') {
    return { ok: false, error: 'Invalid proxy quote: fallback_snapshot cannot claim isLive=true.' }
  }
  if (
    rec.isLive &&
    (!rec.tokenFound ||
      typeof rec.priceFiat !== 'string' ||
      !isPositiveDecimal(rec.priceFiat) ||
      rec.priceSourceTimestamp === null)
  ) {
    return {
      ok: false,
      error:
        'Invalid proxy quote: isLive=true requires tokenFound, strictly positive priceFiat, and priceSourceTimestamp.',
    }
  }

  return { ok: true, quote: rec as unknown as ProxyQuoteV1 }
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

    const rawBody: unknown = await res.json()
    const validated = validateProxyQuoteResponse(rawBody, mint, fiat)
    if (!validated.ok) {
      const diagnostic: DiagnosticRecord = {
        opId,
        stage: 'proxy_quote_validate',
        source: baseUrl,
        ok: false,
        errorCode: 'INVALID_PROXY_PAYLOAD',
        elapsedMs,
        timestamp: new Date().toISOString(),
      }
      logLinkLockDiagnostic(diagnostic)
      return { quote: null, error: validated.error, diagnostic }
    }

    const body = validated.quote
    const diagnostic: DiagnosticRecord = {
      opId,
      stage: 'proxy_quote',
      source: body.dataSource,
      ok: true,
      errorCode: body.isLive ? null : 'NON_LIVE_SNAPSHOT',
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
