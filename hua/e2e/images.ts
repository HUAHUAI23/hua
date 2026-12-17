import { createServer } from 'node:http'
import { recording } from '../packages/generation/generation-openai-images/tests/fixtures/images.ts'

export interface ReplayImageOptions {
  beforeImage?: () => Promise<void>
  beforePoll?: () => Promise<void>
}

/** Replay B3's Images HTTP recording without forwarding any request. */
export async function replayImages(apiKey: string, options: ReplayImageOptions = {}) {
  const requests: unknown[] = []
  const submittedTokens = new Set<string>()
  const receiptPrefix = recording.request.path + '/receipt/'
  const pollPrefix = recording.request.path + '/poll/'
  const server = createServer((request, response) => {
    if (request.method === 'GET' && (request.url?.startsWith(receiptPrefix) || request.url?.startsWith(pollPrefix))) {
      const isPoll = request.url.startsWith(pollPrefix)
      const prefix = isPoll ? pollPrefix : receiptPrefix
      if (request.headers.authorization !== 'Bearer ' + apiKey) {
        const { status, body } = recording.responses.unauthorized
        response.writeHead(status, { 'content-type': 'application/json' }).end(body)
        return
      }
      const token = decodeURIComponent(request.url.slice(prefix.length))
      if (!submittedTokens.has(token)) {
        response.writeHead(404).end()
        return
      }
      void (async () => {
        if (isPoll) await options.beforePoll?.()
        if (response.destroyed || response.writableEnded) return
        const { status, body } = recording.responses.success
        response.writeHead(status, { 'content-type': 'application/json' }).end(body)
      })()
      return
    }
    if (request.method !== recording.request.method || request.url !== recording.request.path) {
      response.writeHead(404).end()
      return
    }
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', async () => {
      let result: keyof typeof recording.responses = 'unauthorized'
      if (request.headers.authorization === 'Bearer ' + apiKey) {
        try {
          requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          const token = request.headers['x-hua-submission-token']
          if (typeof token === 'string' && token.length > 0) submittedTokens.add(token)
          result = 'success'
        } catch {
          result = 'invalid'
        }
      }
      if (result === 'success') await options.beforeImage?.()
      if (response.destroyed || response.writableEnded) return
      const { status, body } = recording.responses[result]
      response.writeHead(status, { 'content-type': 'application/json' }).end(body)
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing loopback listener')
  return {
    requests,
    endpoint: 'http://127.0.0.1:' + String(address.port),
    close: () => new Promise<void>(resolve => {
      server.close(() => { resolve() })
      server.closeAllConnections()
    }),
  }
}
