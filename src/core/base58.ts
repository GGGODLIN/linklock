const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const BASE58_MAP = new Int16Array(128).fill(-1)
for (let i = 0; i < BASE58_ALPHABET.length; i += 1) {
  BASE58_MAP[BASE58_ALPHABET.charCodeAt(i)] = i
}

export function decodeBase58(input: string): Uint8Array | null {
  if (!input || typeof input !== 'string') return null
  let zeros = 0
  while (zeros < input.length && input[zeros] === '1') {
    zeros += 1
  }

  const size = Math.floor(((input.length - zeros) * 733) / 1000) + 1
  const b256 = new Uint8Array(size)
  let length = 0

  for (let i = zeros; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    if (code >= 128) return null
    let carry = BASE58_MAP[code]
    if (carry === -1) return null

    let j = 0
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k -= 1, j += 1) {
      carry += 58 * b256[k]
      b256[k] = carry % 256
      carry = Math.floor(carry / 256)
    }
    length = j
  }

  let it = size - length
  while (it < size && b256[it] === 0) {
    it += 1
  }

  const out = new Uint8Array(zeros + (size - it))
  let idx = zeros
  while (it < size) {
    out[idx] = b256[it]
    idx += 1
    it += 1
  }
  return out
}

export function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return ''
  let zeros = 0
  while (zeros < bytes.length && bytes[zeros] === 0) {
    zeros += 1
  }

  const size = Math.floor(((bytes.length - zeros) * 138) / 100) + 1
  const b58 = new Uint8Array(size)
  let length = 0

  for (let i = zeros; i < bytes.length; i += 1) {
    let carry = bytes[i]
    let j = 0
    for (let k = size - 1; (carry !== 0 || j < length) && k >= 0; k -= 1, j += 1) {
      carry += 256 * b58[k]
      b58[k] = carry % 58
      carry = Math.floor(carry / 58)
    }
    length = j
  }

  let it = size - length
  while (it < size && b58[it] === 0) {
    it += 1
  }

  let result = '1'.repeat(zeros)
  while (it < size) {
    result += BASE58_ALPHABET[b58[it]]
    it += 1
  }
  return result
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const B64_LOOKUP = new Int16Array(128).fill(-1)
for (let i = 0; i < B64_CHARS.length; i += 1) {
  B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let out = ''
  const len = bytes.length
  for (let i = 0; i < len; i += 3) {
    const a = bytes[i]
    const b = i + 1 < len ? bytes[i + 1] : 0
    const c = i + 2 < len ? bytes[i + 2] : 0
    const triple = (a << 16) | (b << 8) | c

    out += B64_CHARS[(triple >> 18) & 63]
    out += B64_CHARS[(triple >> 12) & 63]
    if (i + 1 < len) out += B64_CHARS[(triple >> 6) & 63]
    if (i + 2 < len) out += B64_CHARS[triple & 63]
  }
  return out.replace(/\+/g, '-').replace(/\//g, '_')
}

export function base64UrlToBytes(input: string): Uint8Array | null {
  if (!input || typeof input !== 'string') return null
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null
  const mod = input.length % 4
  if (mod === 1) return null
  const padded = input.replace(/-/g, '+').replace(/_/g, '/') + (mod === 0 ? '' : '='.repeat(4 - mod))

  const outLen = Math.floor((padded.length * 3) / 4) - (padded.endsWith('==') ? 2 : padded.endsWith('=') ? 1 : 0)
  const out = new Uint8Array(outLen)
  let outIdx = 0

  for (let i = 0; i < padded.length; i += 4) {
    const c0 = padded.charCodeAt(i)
    const c1 = padded.charCodeAt(i + 1)
    const c2 = padded.charCodeAt(i + 2)
    const c3 = padded.charCodeAt(i + 3)

    const v0 = c0 < 128 ? B64_LOOKUP[c0] : -1
    const v1 = c1 < 128 ? B64_LOOKUP[c1] : -1
    const v2 = c2 === 61 ? 0 : c2 < 128 ? B64_LOOKUP[c2] : -1
    const v3 = c3 === 61 ? 0 : c3 < 128 ? B64_LOOKUP[c3] : -1

    if (v0 === -1 || v1 === -1 || v2 === -1 || v3 === -1) return null

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3
    if (outIdx < outLen) out[outIdx++] = (triple >> 16) & 255
    if (outIdx < outLen) out[outIdx++] = (triple >> 8) & 255
    if (outIdx < outLen) out[outIdx++] = triple & 255
  }

  return out
}

export function utf8ToBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

export function bytesToUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}
