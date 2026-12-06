import type { VercelRequest, VercelResponse } from '@vercel/node'
import { checkRateLimit, getMarketQuote, parseQuoteQueryParams } from '../../lib/coingecko.js'

function queryToEntries(query: VercelRequest['query']): Array<[string, string]> {
  const entries: Array<[string, string]> = []
  for (const [key, val] of Object.entries(query ?? {})) {
    if (Array.isArray(val)) {
      for (const item of val) {
        entries.push([key, String(item)])
      }
    } else if (val !== undefined) {
      entries.push([key, String(val)])
    }
  }
  return entries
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

  const parsed = parseQuoteQueryParams(queryToEntries(req.query))
  if (!parsed.ok) {
    res.status(parsed.status).json({ error: parsed.error, code: parsed.code })
    return
  }

  const forwarded = req.headers['x-forwarded-for']
  const clientKey =
    typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : Array.isArray(forwarded) ? forwarded[0] : 'unknown'

  if (!checkRateLimit(clientKey)) {
    res.status(429).json({
      error: 'Rate limit exceeded. Please retry shortly.',
      code: 'RATE_LIMITED',
    })
    return
  }

  const result = await getMarketQuote(parsed.mint, parsed.fiat)
  res.status(result.status).json(result.body)
}
