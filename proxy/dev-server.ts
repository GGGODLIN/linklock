import http from 'node:http'
import { URL } from 'node:url'
import {
  checkRateLimit,
  getMarketQuote,
  getUpstreamMode,
  isValidFiatParam,
  isValidMintParam,
  SUPPORTED_FIATS,
} from './lib/coingecko.ts'

const PORT = Number(process.env.PORT ?? 8787)
const ALLOWED_PARAMS = new Set(['mint', 'fiat'])

function sendJson(res: http.ServerResponse, status: number, payload: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(payload))
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
    })
    res.end()
    return
  }

  const parsed = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`)

  if (parsed.pathname === '/api/v1/health') {
    sendJson(res, 200, {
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
    return
  }

  if (parsed.pathname === '/api/v1/quote') {
    for (const key of parsed.searchParams.keys()) {
      if (!ALLOWED_PARAMS.has(key)) {
        sendJson(res, 400, {
          error: `Unexpected query parameter "${key}". Only "mint" and "fiat" are accepted.`,
          code: 'DISALLOWED_QUERY_PARAM',
        })
        return
      }
    }
    const mintRaw = (parsed.searchParams.get('mint') ?? 'SOL').trim()
    const fiatRaw = (parsed.searchParams.get('fiat') ?? 'USD').trim().toUpperCase()
    if (!isValidMintParam(mintRaw)) {
      sendJson(res, 400, { error: 'Invalid mint parameter', code: 'INVALID_MINT' })
      return
    }
    if (!isValidFiatParam(fiatRaw)) {
      sendJson(res, 400, { error: 'Invalid fiat parameter', code: 'INVALID_FIAT' })
      return
    }
    const clientKey = req.socket.remoteAddress ?? 'local'
    if (!checkRateLimit(clientKey)) {
      sendJson(res, 429, { error: 'Rate limit exceeded', code: 'RATE_LIMITED' })
      return
    }
    const result = await getMarketQuote(mintRaw, fiatRaw)
    sendJson(res, result.status, result.body)
    return
  }

  sendJson(res, 404, { error: 'Not found', code: 'NOT_FOUND' })
}

const server = http.createServer((req, res) => {
  void handleRequest(req, res).catch((err: unknown) => {
    const message = err instanceof Error ? err.message : 'Internal server error'
    sendJson(res, 500, { error: message, code: 'INTERNAL_ERROR' })
  })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(JSON.stringify({ event: 'linklock-proxy-listening', port: PORT, mode: getUpstreamMode() }))
})
