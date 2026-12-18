/**
 * Test profile only. Route both OpenAI Images and Volcengine Ark Seedance video callers
 * to the local loopback `startAsyncProviderReplay` server, and expose a loopback-only
 * control endpoint for preparing the three-shot video continuation chain via `CanvasService.apply`.
 */
import { createServer } from 'node:http'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { newConnectionId } from '../packages/foundation/ids/lib/index.js'
import { createGenerationRouteResolver } from '../packages/generation/generation-route/lib/index.js'
import { GenerationError } from '../packages/generation/generation/lib/index.js'
import { createCaller as createOpenAICaller } from '../packages/generation/generation-openai-images/lib/types/caller.js'
import { openAIImageSpec, format as openAIFormat } from '../packages/generation/generation-openai-images/lib/types/model.js'
import { VOLCENGINE_ARK_FORMAT, VolcengineArkSeedanceCaller } from '../packages/provider-callers/provider-callers/lib/index.js'

const VIDEO_MODEL_KEY = 'video/volcengine/doubao-seedance-2-0-260128'
const THREE_SHOT_VIDEO_NODES = [
  {
    tempId: 'shot1',
    title: '镜头一视频',
    prompt: '雨夜老港口远景，少女林岚提灯踏上木栈桥',
  },
  {
    tempId: 'shot2',
    title: '镜头二视频',
    prompt: '接续镜头一尾帧，林岚停步抬头望向浓雾中的两盏船灯',
  },
  {
    tempId: 'shot3',
    title: '镜头三视频',
    prompt: '接续镜头二尾帧，林岚露出坚定微笑，木船破雾靠岸',
  },
]

export const inject = ['connections', 'generation', 'canvas', 'mediaStore']

async function readJsonBody(request) {
  const chunks = []
  for await (const chunk of request) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

async function inlineReplayOutputs(outputs, endpoint, logicalOrigin, signal) {
  if (!Array.isArray(outputs) || outputs.length === 0) return outputs
  const resolved = []
  for (const output of outputs) {
    if (!output?.url || /^data:/i.test(output.url)) {
      resolved.push(output)
      continue
    }
    const parsed = new URL(output.url)
    if (parsed.origin !== logicalOrigin) {
      throw new GenerationError(`Unexpected replay output origin: ${parsed.origin}`, 'HUA_GEN_INVALID_CONFIG')
    }
    const response = await fetch(`${endpoint}${parsed.pathname}${parsed.search}`, {
      method: 'GET',
      redirect: 'error',
      ...(signal ? { signal } : {}),
    })
    if (!response.ok) {
      throw new GenerationError(`Replay output download returned HTTP ${response.status}`, 'HUA_GEN_PROVIDER_RETRYABLE')
    }
    const mimeType = (response.headers.get('content-type') || output.mimeType || 'application/octet-stream').split(';')[0].trim()
    const bytes = Buffer.from(await response.arrayBuffer())
    resolved.push({
      url: `data:${mimeType};base64,${bytes.toString('base64')}`,
      mimeType,
      bytes: bytes.length,
    })
  }
  return resolved
}

export function apply(ctx) {
  const {
    HUA_MOCK_PROVIDER_URL: endpoint,
    HUA_MOCK_PROVIDER_ORIGIN: logicalOrigin = 'https://provider.replay.invalid',
    HUA_MOCK_API_KEY: value,
    HUA_HOME: huaHome,
  } = process.env
  if (process.env.HUA_MODEL_MODE !== 'mock' || !value || !/^http:\/\/127\.0\.0\.1:\d+$/.test(endpoint ?? '')) {
    throw new Error('Expected local async provider replay server')
  }

  const imageBaseUrl = `${logicalOrigin}/v1`
  const imageUrl = new URL(`${imageBaseUrl}/images/generations`)
  const imageReceiptPrefix = `${imageUrl.href}/receipt/`
  const imagePollPrefix = `${imageUrl.href}/poll/`
  const videoBaseUrl = `${logicalOrigin}/api/v3`
  const videoReceiptPrefix = `${videoBaseUrl}/contents/generations/tasks/receipt/`

  const baseImageCaller = createOpenAICaller(({ transport, submissionToken }) => ({
    url: imageUrl,
    transport: {
      request(requestUrl, init) {
        const headers = new Headers(init.headers)
        if (submissionToken) headers.set('x-hua-submission-token', submissionToken)
        return transport.request(requestUrl, { ...init, headers })
      },
    },
  }))

  async function readImageReplayResult(response) {
    if (response.status === 404) return undefined
    if (!response.ok) throw new Error(`Unexpected image replay status: ${String(response.status)}`)
    const json = await response.json()
    const image = json?.data?.[0]?.b64_json
    if (typeof image !== 'string') throw new Error('Invalid image replay payload')
    return {
      status: 'succeeded',
      outputs: [{ url: `data:image/png;base64,${image}`, mimeType: 'image/png' }],
      ...(json.usage === undefined ? {} : { usage: json.usage }),
    }
  }

  const imageCaller = {
    ...baseImageCaller,
    async start(task, context) {
      const result = await baseImageCaller.start(task, context)
      if (process.env.HUA_MOCK_IMAGE_ASYNC === '1') {
        return { status: 'running', providerTaskId: context.submissionToken, retryAfterMs: 100 }
      }
      return result
    },
    async poll(_task, context) {
      const response = await context.transport.request(new URL(imagePollPrefix + encodeURIComponent(context.providerTaskId)), {
        method: 'GET',
        signal: context.signal,
      })
      const result = await readImageReplayResult(response)
      if (!result) throw new Error('Missing image replay poll result')
      return { ...result, providerTaskId: context.providerTaskId }
    },
    async queryByToken(_task, context) {
      const response = await context.transport.request(new URL(imageReceiptPrefix + encodeURIComponent(context.submissionToken)), {
        method: 'GET',
        signal: context.signal,
      })
      return readImageReplayResult(response)
    },
  }

  const baseVideoCaller = new VolcengineArkSeedanceCaller(VIDEO_MODEL_KEY, {
    GenerationError,
    resolveMedia(media) {
      const stored = ctx.mediaStore.get(media.mediaObjectId)
      if (!stored) {
        throw new GenerationError(`Missing local media object: ${media.mediaObjectId}`, 'HUA_GEN_INVALID_CONFIG')
      }
      return `${logicalOrigin}/inputs/${encodeURIComponent(media.mediaObjectId)}`
    },
  })

  const videoCaller = {
    format: baseVideoCaller.format,
    key: baseVideoCaller.key,
    async start(task, context) {
      const headers = new Headers(context.headers)
      if (context.submissionToken) headers.set('x-hua-submission-token', context.submissionToken)
      const result = await baseVideoCaller.start(task, { ...context, headers: Object.fromEntries(headers.entries()) })
      if (result.status === 'running' || result.status === 'queued') {
        return { ...result, retryAfterMs: 150 }
      }
      return result
    },
    async poll(task, context) {
      const result = await baseVideoCaller.poll(task, context)
      if (result.status === 'running' || result.status === 'queued') {
        return { ...result, retryAfterMs: 150 }
      }
      if (result.status === 'succeeded' && result.outputs?.length) {
        return {
          ...result,
          outputs: await inlineReplayOutputs(result.outputs, endpoint, logicalOrigin, context.signal),
        }
      }
      return result
    },
    async cancel(task, context) {
      return await baseVideoCaller.cancel(task, context)
    },
    async queryByToken(_task, context) {
      if (!context.submissionToken) return undefined
      const response = await context.transport.request(videoReceiptPrefix + encodeURIComponent(context.submissionToken), {
        method: 'GET',
        signal: context.signal,
      })
      if (response.status === 404) return undefined
      if (!response.ok) throw new GenerationError(`Unexpected video receipt status: ${response.status}`, 'HUA_GEN_PROVIDER_RETRYABLE')
      const data = await response.json()
      if (!data || typeof data.id !== 'string') return undefined
      if (data.status === 'queued' || data.status === 'running') {
        return { status: data.status, providerTaskId: data.id, retryAfterMs: 150 }
      }
      if (data.status === 'succeeded' && typeof data.content?.video_url === 'string') {
        const rawOutputs = [{ url: data.content.video_url, mimeType: 'video/mp4' }]
        if (typeof data.content.last_frame_url === 'string') {
          rawOutputs.push({ url: data.content.last_frame_url, mimeType: 'image/png' })
        }
        return {
          status: 'succeeded',
          providerTaskId: data.id,
          outputs: await inlineReplayOutputs(rawOutputs, endpoint, logicalOrigin, context.signal),
          ...(data.usage ? { usage: data.usage } : {}),
        }
      }
      return { status: 'failed', providerTaskId: data.id, errorCode: 'HUA_GEN_PROVIDER_FAILED' }
    },
  }

  ctx.effect(() => ctx.generation.models.register(openAIImageSpec), 'replay image spec')
  ctx.effect(() => ctx.generation.registerCaller(openAIFormat, imageCaller.key, imageCaller), 'replay image caller')
  ctx.effect(() => ctx.generation.registerCaller(VOLCENGINE_ARK_FORMAT, videoCaller.key, videoCaller), 'replay video caller')

  ctx.effect(() => ctx.connections.selector.register({
    id: process.env.HUA_MOCK_CONNECTION_ID || newConnectionId(),
    source: 'byok',
    kind: 'image',
    upstream: 'openai',
    format: openAIFormat,
    baseUrl: imageBaseUrl,
    models: [imageCaller.key],
    secretRef: 'HUA_IMAGE_FIXTURE',
    weight: 1,
    enabled: true,
    health: 'healthy',
    healthScore: 1,
  }), 'replay BYOK image connection')

  ctx.effect(() => ctx.connections.selector.register({
    id: process.env.HUA_MOCK_VIDEO_CONNECTION_ID || newConnectionId(),
    source: 'byok',
    kind: 'video',
    upstream: 'volcengine',
    format: VOLCENGINE_ARK_FORMAT,
    baseUrl: videoBaseUrl,
    models: [videoCaller.key],
    secretRef: 'HUA_VIDEO_FIXTURE',
    weight: 1,
    enabled: true,
    health: 'healthy',
    healthScore: 1,
  }), 'replay BYOK video connection')

  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(), 'stop async provider replay')
  ctx.provide('generationRouteResolver', createGenerationRouteResolver(ctx.connections, {
    resolve: async () => ({ source: 'keychain', value }),
  }, {
    async request(request, init) {
      const parsed = new URL(request.url)
      if (parsed.origin !== logicalOrigin) {
        throw new Error(`Unexpected replay request origin: ${parsed.origin}`)
      }
      return fetch(`${endpoint}${parsed.pathname}${parsed.search}`, {
        method: request.method,
        headers: request.headers,
        ...(request.method === 'GET' || request.method === 'DELETE' ? {} : { body: await request.text() }),
        redirect: 'error',
        signal: init.signal,
      })
    },
  }, lifetime.signal))

  // Loopback-only control endpoint for E2E fixture setup (e.g. preparing the video continuation chain via CanvasService.apply).
  if (huaHome) {
    const controlServer = createServer((request, response) => {
      void (async () => {
        if (request.method === 'POST' && request.url === '/prepare-video-chain') {
          const body = await readJsonBody(request)
          const canvasId = body.canvasId
          const shot1ImageNodeId = body.shot1ImageNodeId
          if (typeof canvasId !== 'string' || !canvasId) {
            response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Missing canvasId' }))
            return
          }
          const origin = { author: 'person', clientId: 'e2e-fixture' }
          const added = ctx.canvas.apply(canvasId, THREE_SHOT_VIDEO_NODES.map(spec => ({
            op: 'add_node',
            tempId: spec.tempId,
            node: {
              nodeType: 'video_generation',
              title: spec.title,
              prompt: spec.prompt,
              model: VIDEO_MODEL_KEY,
              params: { durationSeconds: 5, ratio: 'adaptive', returnLastFrame: true },
            },
          })), origin)
          const shot1VideoId = added.created.shot1
          const shot2VideoId = added.created.shot2
          const shot3VideoId = added.created.shot3
          const connectOps = [
            ...(typeof shot1ImageNodeId === 'string' && shot1ImageNodeId
              ? [{ op: 'connect', edge: { kind: 'media', source: shot1ImageNodeId, target: shot1VideoId, targetSlot: 'firstFrame' } }]
              : []),
            { op: 'connect', edge: { kind: 'continuation', source: shot1VideoId, target: shot2VideoId } },
            { op: 'connect', edge: { kind: 'continuation', source: shot2VideoId, target: shot3VideoId } },
          ]
          const connected = ctx.canvas.apply(canvasId, connectOps, origin)
          response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
            shot1VideoId,
            shot2VideoId,
            shot3VideoId,
            nodeIds: [shot1VideoId, shot2VideoId, shot3VideoId],
            seq: connected.seq,
          }))
          return
        }
        response.writeHead(404).end()
      })().catch(error => {
        if (!response.destroyed && !response.writableEnded) {
          response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: String(error) }))
        }
      })
    })

    controlServer.listen(0, '127.0.0.1', () => {
      const addr = controlServer.address()
      if (addr && typeof addr !== 'string') {
        void writeFile(join(huaHome, 'e2e-control.json'), JSON.stringify({ port: addr.port }))
      }
    })
    ctx.effect(() => () => {
      controlServer.close()
      controlServer.closeAllConnections()
    }, 'stop e2e control server')
  }
}
