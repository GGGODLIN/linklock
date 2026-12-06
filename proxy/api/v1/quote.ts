import type { VercelRequest, VercelResponse } from '@vercel/node'
import {
  checkRateLimit,
  getMarketQuote,
  isValidFiatParam,
  isValidMintParam,
} from '../../lib/coingecko.js'

const ALLOWED_PARAMS = new Set(['mint', 'fiat'])

function getSingleQueryParam(value: string | string[] | undefined): string | null {
  if (typeof value === 'string') return value.trim()
  if (Array.isArray(value) && value.length === 1 && typeof value[0] === 'string') {
    return value[0].trim()
  }
  return null
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === 'OPTIONS') {
    res.status(204).end()
    return
  }
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' })
    return
  }

  // Seat 7 privacy boundary: strictly reject any unexpected query params (no recipient, amount, memo, wallet).
  for (const key of Object.keys(req.query ?? {})) {
    if (!ALLOWED_PARAMS.has(key)) {
      res.status(400).json({
        error: `Unexpected query parameter "${key}". Only "mint" and "fiat" are accepted.`,
        code: 'DISALLOWED_QUERY_PARAM',
      })
      return
    }
  }

  const mintRaw = getSingleQueryParam(req.query.mint) ?? 'SOL'
  const fiatRaw = (getSingleQueryParam(req.query.fiat) ?? 'USD').toUpperCase()

  if (!isValidMintParam(mintRaw)) {
    res.status(400).json({
      error: 'Invalid "mint" parameter. Expected "SOL" or a valid Solana Base58 mint address.',
      code: 'INVALID_MINT',
    })
    return
  }

  if (!isValidFiatParam(fiatRaw)) {
    res.status(400).json({
      error: 'Invalid "fiat" parameter. Supported values: USD, TWD, EUR, JPY, SGD.',
      code: 'INVALID_FIAT',
    })
    return
  }

  const forwarded = req.headers['x-forwarded-for']
  const clientKey =
    typeof forwarded === 'string'
      ? forwarded.split(',')[0].trim()
      : Array.isArray(forwarded)
        ? forwarded[0]
        : 'unknown'

  if (!checkRateLimit(clientKey)) {
    res.status(429).json({
      error: 'Rate limit exceeded. Please retry shortly.',
      code: 'RATE_LIMITED',
    })
    return
  }

  const result = await getMarketQuote(mintRaw, fiatRaw)
  res.status(result.status).json(result.body)
}
