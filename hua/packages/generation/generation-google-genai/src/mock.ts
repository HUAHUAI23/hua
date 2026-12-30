/** 离线回放 Google REST 响应，保留 caller 的报文构造和解析。 */
import { randomUUID } from 'node:crypto'
import type { HttpTransport, ProviderCallContext } from '@hua/provider-callers'

const baseUrl = 'https://genai.mock.invalid/v1beta'
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const transport: HttpTransport = {
  request(input, init) {
    return Promise.resolve().then(() => replay(new Request(input, init)))
  },
}

function replay(request: Request): Response {
  request.signal.throwIfAborted()
  const path = request.url.slice(baseUrl.length + 1)
  if (request.method === 'POST') {
    if (path.endsWith(':predict')) {
      return Response.json({ predictions: [{ bytesBase64Encoded: png, mimeType: 'image/png' }] })
    }
    if (path.endsWith(':generateContent')) {
      const inlineData = { data: png, mimeType: 'image/png' }
      return Response.json({ candidates: [{ content: { parts: [{ inlineData }] } }] })
    }
    if (path.endsWith(':predictLongRunning')) {
      return Response.json({ name: `operations/mock-${randomUUID()}` })
    }
  }
  if (request.method === 'GET' && path.startsWith('operations/mock-')) {
    const video = { uri: `${baseUrl}/${path}/video.mp4`, mimeType: 'video/mp4' }
    return Response.json({
      name: path, done: true,
      response: { generateVideoResponse: { generatedSamples: [{ video }] } },
    })
  }
  return new Response(null, { status: 404 })
}

/** 仅替换网络和缺省媒体解析器，保留任务、操作名和取消信号。 */
export function mockContext(context: ProviderCallContext): ProviderCallContext {
  const { customEndpoint: _endpoint, ...offline } = context
  return {
    ...offline, baseUrl, transport,
    resolveMedia: context.resolveMedia ?? (() => `data:image/png;base64,${png}`),
  }
}
