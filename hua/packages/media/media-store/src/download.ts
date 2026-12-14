import { lookup } from 'node:dns/promises'
import { request as http, type IncomingMessage } from 'node:http'
import { request as https } from 'node:https'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import { MediaError, type Config } from './types.ts'

const blocked = () => new MediaError('HUA_MEDIA_REMOTE_URL_BLOCKED')
const failed = () => new MediaError('HUA_MEDIA_REMOTE_FETCH_FAILED')

/** Only globally routed unicast targets are eligible for a provider download. */
function publicAddress(address: string) {
  const ip = ipaddr.process(address)
  return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || ((ip.toByteArray()[0] ?? 0) & 224) === 32)
}

async function request(url: URL, headers: Record<string, string>, signal: AbortSignal): Promise<IncomingMessage> {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw blocked()
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host) && !publicAddress(host)) throw blocked()
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? https : http
    const options = { autoSelectFamily: false }
    const req = send(url, {
      signal, headers, agent: false, ...options,
      lookup(name, _options, callback) {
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

/** Follow redirects manually so each hop has its own validated socket destination. */
export async function download(input: string, supplied: Readonly<Record<string, string>> | undefined, config: Config, signal: AbortSignal) {
  let url = URL.parse(input)
  if (!url) throw blocked()
  let headers = Object.fromEntries(Object.entries(supplied ?? {}).filter(([key]) => !/^(host|connection|content-length|transfer-encoding)$/i.test(key)))
  for (let count = 0; ; count++) {
    const response = await request(url, headers, signal)
    const status = response.statusCode ?? 0
    if (status === 200) {
      if (Number(response.headers['content-length']) > Math.min(config.remoteFetchMaxBytes, config.maxImportBytes)) {
        response.destroy()
        throw new MediaError('HUA_MEDIA_TOO_LARGE')
      }
      return response
    }
    response.destroy()
    if (![301, 302, 303, 307, 308].includes(status) || !response.headers.location) throw failed()
    const next = URL.parse(response.headers.location, url)
    if (!next || count >= config.maxRedirects) throw blocked()
    if (next.origin !== url.origin) headers = {}
    url = next
  }
}
