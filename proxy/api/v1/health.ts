import type { VercelRequest, VercelResponse } from '@vercel/node'
import { getUpstreamMode, SUPPORTED_FIATS } from '../../lib/coingecko.js'

export default function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method === 'OPTIONS') {
    res.status(204).end()
    return
  }
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' })
    return
  }

  res.status(200).json({
    ok: true,
    service: 'linklock-coingecko-proxy',
    version: '1.0.0',
    upstreamMode: getUpstreamMode(),
    supportedFiats: SUPPORTED_FIATS,
    privacyPolicy: 'mint-and-fiat-only; recipient/amount/memo rejected',
    timestamp: new Date().toISOString(),
    attribution: {
      text: 'Data provided by CoinGecko',
      url: 'https://www.coingecko.com/en/api',
    },
  })
}
