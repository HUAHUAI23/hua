import { createHash } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { request as http, type IncomingMessage } from 'node:http'
import { request as https } from 'node:https'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import { MediaError, type Config } from './types.ts'

const blocked = () => new MediaError('HUA_MEDIA_REMOTE_URL_BLOCKED')
const failed = (reason?: 'LINK_REJECTED') => new MediaError('HUA_MEDIA_REMOTE_FETCH_FAILED', reason)

/** Only globally routed unicast targets are eligible for a provider download. */
function publicAddress(address: string) {
  const ip = ipaddr.process(address)
  return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || ((ip.toByteArray()[0] ?? 0) & 224) === 32)
}

async function request(url: URL, headers: Record<string, string>, signal: AbortSignal, cloudLoopbackOrigin?: string): Promise<IncomingMessage> {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw blocked()
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const local = url.origin === cloudLoopbackOrigin && ['localhost', '127.0.0.1', '::1'].includes(host)
  if (isIP(host) && !local && !publicAddress(host)) throw blocked()
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? https : http
    const options = { autoSelectFamily: false }
    const req = send(url, {
      signal, headers, agent: false, ...options,
      lookup(name, _options, callback) {
        if (local) {
          callback(null, '127.0.0.1', 4)
          return
        }
        void lookup(name, { all: true }).then(records => {
          const first = records[0]
          if (!first || records.some(record => !publicAddress(record.address))) {
            callback(blocked(), '', 0)
            return
          }
          callback(null, first.address, first.family)
        }, () => { callback(failed(), '', 0) })
      },
    }, resolve)
    req.on('error', reject)
    req.end()
  })
}

export type DownloadConfig = Config & { cloudLoopbackOrigin?: string | undefined }

export interface Resume {
  readonly target: string
  readonly validator: string
  readonly offset: number
  readonly total?: number | undefined
}

export function strongTag(value: string) {
  return /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(value)
}

export function httpDate(value: string) {
  return Number.isFinite(Date.parse(value)) && new Date(value).toUTCString() === value
}

function validatorOf(response: IncomingMessage) {
  const { etag, 'last-modified': modified } = response.headers
  if (etag && strongTag(etag)) return etag
  return modified && httpDate(modified) ? modified : undefined
}

function rangeTotal(response: IncomingMessage, resume: Resume) {
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers['content-range'] ?? '')
  if (!range || validatorOf(response) !== resume.validator) return
  const total = Number(range[3])
  if (!Number.isSafeInteger(total) || total <= resume.offset || Number(range[1]) !== resume.offset
    || Number(range[2]) !== total - 1 || (resume.total !== undefined && total !== resume.total)) return
  const length = response.headers['content-length']
  if (length === undefined || Number(length) === total - resume.offset) return total
}

/** A validator belongs to the exact final URL. Never send it to a different redirect target. */
export async function download(input: string, supplied: Readonly<Record<string, string>> | undefined,
  config: DownloadConfig,
  signal: AbortSignal, resume?: Resume) {
  let url = URL.parse(input)
  if (!url) throw blocked()
  const reserved = /^(host|connection|content-length|transfer-encoding|range|if-range|accept-encoding)$/i
  let headers = Object.fromEntries(Object.entries(supplied ?? {}).filter(([key]) => !reserved.test(key)))
  let redirects = 0
  for (;;) {
    const target = createHash('sha256').update(url.href).digest('hex')
    const part = resume?.target === target ? resume : undefined
    const response = await request(url, part
      ? { ...headers, range: `bytes=${part.offset}-`, 'if-range': part.validator }
      : headers, signal, config.cloudLoopbackOrigin)
    const status = response.statusCode
    const range = status === 206 && part ? rangeTotal(response, part) : undefined
    if (part && (status === 416 || status === 400 || status === 501 || (status === 206 && range === undefined))) {
      response.destroy()
      resume = undefined
      continue
    }
    if (status === 200 || range !== undefined) {
      const length = response.headers['content-length']
      const total = range ?? (length === undefined ? undefined : Number(length))
      const encoding = response.headers['content-encoding']
      if ((encoding && encoding.toLowerCase() !== 'identity') || (status === 200 && response.headers['content-range'])
        || (total !== undefined && (!Number.isSafeInteger(total) || total < 0))) {
        response.destroy()
        throw failed()
      }
      if (total !== undefined && total > Math.min(config.remoteFetchMaxBytes, config.maxImportBytes)) {
        response.destroy()
        throw new MediaError('HUA_MEDIA_TOO_LARGE')
      }
      return { response, target, total, validator: validatorOf(response), partial: status === 206 }
    }
    response.destroy()
    // Signed links answer this way once they expire. Retrying the same URL cannot succeed.
    if ([401, 403, 404, 410].includes(status ?? 0)) throw failed('LINK_REJECTED')
    if (![301, 302, 303, 307, 308].includes(status ?? 0) || !response.headers.location) throw failed()
    const next = URL.parse(response.headers.location, url)
    if (!next || redirects++ >= config.maxRedirects) throw blocked()
    if (next.origin !== url.origin) headers = {}
    url = next
  }
}
