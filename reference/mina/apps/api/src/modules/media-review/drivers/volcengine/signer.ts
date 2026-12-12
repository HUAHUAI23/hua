/**
 * Volcengine OpenAPI request signing (HMAC-SHA256, the scheme of the official SDKs): a canonical
 * request over the method, path, sorted query, signed headers and body hash, signed with a key
 * derived from the secret, the date, the region and the service.
 */
import { createHash, createHmac } from 'node:crypto'

const sha256Hex = (data: string | Uint8Array): string => createHash('sha256').update(data).digest('hex')
const hmac = (key: string | Buffer, message: string): Buffer => createHmac('sha256', key).update(message, 'utf8').digest()

/** RFC 3986 encoding, which `encodeURIComponent` leaves five characters short of. */
const encode = (value: string): string =>
  encodeURIComponent(value).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)

export interface VolcengineSigningInput {
  accessKeyId: string
  secretAccessKey: string
  region: string
  service: string
  host: string
  method: string
  path: string
  query: Record<string, string>
  body: string
  now?: Date
}

/** The headers a signed request sends, `Authorization` included. */
export const signVolcengineRequest = (input: VolcengineSigningInput): Record<string, string> => {
  const xDate = (input.now ?? new Date()).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const shortDate = xDate.slice(0, 8)
  const bodyHash = sha256Hex(input.body)
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Host: input.host,
    'X-Content-Sha256': bodyHash,
    'X-Date': xDate,
  }
  const canonicalQuery = Object.entries(input.query)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${encode(key)}=${encode(value)}`)
    .join('&')
  const signed = Object.entries(headers)
    .map(([key, value]) => [key.toLowerCase(), value.trim()] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const signedHeaders = signed.map(([key]) => key).join(';')
  const canonicalRequest = [
    input.method,
    input.path,
    canonicalQuery,
    `${signed.map(([key, value]) => `${key}:${value}`).join('\n')}\n`,
    signedHeaders,
    bodyHash,
  ].join('\n')
  const scope = `${shortDate}/${input.region}/${input.service}/request`
  const stringToSign = ['HMAC-SHA256', xDate, scope, sha256Hex(canonicalRequest)].join('\n')
  const signingKey = hmac(hmac(hmac(hmac(input.secretAccessKey, shortDate), input.region), input.service), 'request')
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex')
  return {
    ...headers,
    Authorization: `HMAC-SHA256 Credential=${input.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  }
}
