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
import { imageVendor } from '../packages/generation/generation-openai-images/lib/index.js'
import { openAIImageSpec, format as openAIFormat } from '../packages/generation/generation-openai-images/lib/types/model.js'
import { arkVendor, createVolcengineArkCallers } from '../packages/generation/generation-volcengine-ark/lib/index.js'
import { VOLCENGINE_ARK_FORMAT, VolcengineArkSeedanceCaller } from '../packages/provider-callers/provider-callers/lib/index.js'

import { prepareThreeShotVideoChain, THREE_SHOT_VIDEO_MODEL_KEY as VIDEO_MODEL_KEY } from './fixtures/three-shot-video-chain.ts'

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

  const baseImageCaller = createOpenAICaller(({ transport, submissionToken }, edit) => ({
    url: edit ? new URL(`${imageBaseUrl}/images/edits`) : imageUrl,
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
      const result = await baseImageCaller.start(task, {
        ...context,
        async resolveMedia(input, signal) {
          const { object, stream } = await ctx.mediaStore.open(input.mediaObjectId, undefined, signal)
          const bytes = await new Response(stream).arrayBuffer()
          return `data:${object.mime};base64,${Buffer.from(bytes).toString('base64')}`
        },
      })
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

  ctx.effect(() => {
    const { callers, dispose } = createVolcengineArkCallers()
    const unregister = ctx.connections.registerGenerationVendor(arkVendor(
      callers.map(caller => caller.key === videoCaller.key ? videoCaller : caller),
    ))
    return () => { unregister(); dispose() }
  }, 'replay video vendor')
  ctx.effect(() => ctx.connections.registerGenerationVendor(imageVendor(imageCaller)), 'replay image vendor')

  const imageConnection = {
    source: 'byok',
    kind: 'image',
    upstream: 'openai',
    format: openAIFormat,
    baseUrl: imageBaseUrl,
    secretRef: 'HUA_IMAGE_FIXTURE',
    weight: 1,
    enabled: true,
    health: 'healthy',
    healthScore: 1,
  }
  ctx.effect(() => ctx.connections.selector.register({
    ...imageConnection, vendor: 'openai',
    id: process.env.HUA_MOCK_CONNECTION_ID || newConnectionId(),
    models: [imageCaller.key],
  }), 'replay BYOK image connection')

  // The built-in image spec is text-only. Section runs need one that reads an upstream image, and
  // registering it on demand keeps the model list of the other cases unchanged.
  const referenceImageSpec = {
    ...openAIImageSpec,
    key: 'image/replay/reference-image',
    displayName: 'Replay reference image',
    capabilities: { ...openAIImageSpec.capabilities, maxInputImages: 1, supportsReferenceImages: true },
    prepareConfig: ({ params, media }) => ({ ...params, media }),
    parseConfig: ({ media, ...config }) => ({ ...openAIImageSpec.parseConfig(config), media }),
    collectInputResources: ({ media }) => media,
  }
  let referenceImageReady = false
  function registerReferenceImage() {
    if (referenceImageReady) return
    referenceImageReady = true
    const caller = {
      ...imageCaller,
      key: referenceImageSpec.key,
      start(task, context) {
        if (task.media.length !== 1) throw new Error('Expected one upstream reference image')
        const { media: _media, ...config } = task.config
        return imageCaller.start({ ...task, config, model: openAIImageSpec.key, media: [] }, context)
      },
    }
    ctx.effect(() => ctx.generation.models.register(referenceImageSpec), 'replay reference image spec')
    ctx.effect(() => ctx.generation.registerCaller(openAIFormat, caller.key, caller), 'replay reference image caller')
    ctx.effect(() => ctx.connections.selector.register({
      ...imageConnection, id: newConnectionId(), models: [caller.key],
    }), 'replay reference image connection')
  }

  ctx.effect(() => ctx.connections.selector.register({
    id: process.env.HUA_MOCK_VIDEO_CONNECTION_ID || newConnectionId(),
    source: 'byok',
    kind: 'video',
    vendor: 'volcengine', upstream: 'volcengine',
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
        ...(request.method === 'GET' || request.method === 'DELETE' ? {} : { body: await request.arrayBuffer() }),
        redirect: 'error',
        signal: init.signal,
      })
    },
  }, lifetime.signal))

  // Loopback-only control endpoint for E2E fixture setup (e.g. preparing the video continuation chain via CanvasService.apply).
  if (huaHome) {
    const controlServer = createServer((request, response) => {
      void (async () => {
        if (request.headers.authorization === `Bearer ${value}` && request.method === 'POST' && request.url === '/agent-history') {
          const { callId, action } = await readJsonBody(request)
          const [canvas] = ctx.canvas.list()
          if (!canvas || typeof callId !== 'string' || !['undo', 'redo'].includes(action)) {
            response.writeHead(400).end()
            return
          }
          const status = action === 'undo'
            ? ctx.canvas.undoAgentCall(canvas.id, callId)
            : ctx.canvas.redoAgentCall(canvas.id, callId)
          response.writeHead(200).end(status)
          return
        }
        if (request.headers.authorization === `Bearer ${value}` && request.method === 'POST' && request.url === '/prepare-video-chain') {
          const body = await readJsonBody(request)
          const canvasId = typeof body.canvasId === 'string' && body.canvasId
            ? body.canvasId
            : ctx.canvas.list()[0]?.id
          const shot1ImageNodeId = body.shot1ImageNodeId
          if (typeof canvasId !== 'string' || !canvasId) {
            response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Missing canvasId' }))
            return
          }
          const origin = { author: 'person', clientId: 'e2e-fixture' }
          const chain = prepareThreeShotVideoChain(ctx.canvas, canvasId, origin, { shot1ImageNodeId })
          response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(chain))
          return
        }
        if (request.headers.authorization === `Bearer ${value}` && request.method === 'POST' && request.url === '/prepare-sections') {
          const body = await readJsonBody(request)
          const canvasId = typeof body.canvasId === 'string' && body.canvasId
            ? body.canvasId
            : ctx.canvas.list()[0]?.id
          if (typeof canvasId !== 'string' || !canvasId) {
            response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Missing canvasId' }))
            return
          }
          const origin = { author: 'person', clientId: 'e2e-fixture' }
          const scriptId = '01950000-0000-7000-8000-000000000001'
          registerReferenceImage()
          const applied = ctx.canvas.apply(canvasId, [
            {
              op: 'ensure_section',
              tempId: 'assetsSection',
              title: '本集资产',
              section: { kind: 'episode_assets', episodeId: { scriptId, episode: 1 } },
            },
            {
              op: 'add_node',
              tempId: 'leadAsset',
              node: {
                nodeType: 'image_generation',
                title: '主角定妆图',
                prompt: '江南古镇少女提灯立于雨巷石桥',
                model: openAIImageSpec.key,
              },
            },
            {
              op: 'add_node',
              tempId: 'sceneFront',
              node: {
                nodeType: 'image_generation',
                title: '雨巷场景正视',
                prompt: '青石板雨巷正面远景，灯笼微光',
                model: referenceImageSpec.key,
              },
            },
            {
              op: 'add_node',
              tempId: 'sceneSide',
              node: {
                nodeType: 'image_generation',
                title: '雨巷场景侧视',
                prompt: '青石板雨巷侧面近景，屋檐滴雨',
                model: openAIImageSpec.key,
              },
            },
            {
              op: 'group',
              tempId: 'sceneFlow',
              title: '场景三视图组',
              nodeIds: [],
              memberTempIds: ['sceneFront', 'sceneSide'],
            },
            {
              op: 'insert_section_nodes',
              sectionTempId: 'assetsSection',
              nodeIds: [],
              memberTempIds: ['leadAsset', 'sceneFlow'],
            },
            {
              op: 'ensure_section',
              tempId: 'shotsSection',
              title: '本集分镜视频',
              section: { kind: 'episode_shots', episodeId: { scriptId, episode: 1 } },
            },
            {
              op: 'add_node',
              tempId: 'shot1',
              node: {
                nodeType: 'video_generation',
                title: '第一镜雨夜出场',
                prompt: '少女提灯缓步走过石桥',
                model: VIDEO_MODEL_KEY,
                params: { durationSeconds: 5, ratio: 'adaptive', returnLastFrame: true },
              },
            },
            {
              op: 'insert_section_nodes',
              sectionTempId: 'shotsSection',
              nodeIds: [],
              memberTempIds: ['shot1'],
            },
            {
              op: 'add_node',
              tempId: 'freeNote',
              node: {
                nodeType: 'text',
                title: '自由画布备注',
                text: '第一集导演调度草稿与气氛说明',
              },
              frame: { position: { x: 120, y: 920 } },
            },
          ], origin)
          const { seq } = ctx.canvas.apply(canvasId, [{
            op: 'connect',
            edge: { kind: 'media', source: applied.created.leadAsset, target: applied.created.sceneFront, targetSlot: 'inputImages' },
          }], origin)
          response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
            canvasId,
            assetsSectionId: applied.created.assetsSection,
            shotsSectionId: applied.created.shotsSection,
            leadAssetId: applied.created.leadAsset,
            sceneFlowId: applied.created.sceneFlow,
            sceneFrontId: applied.created.sceneFront,
            sceneSideId: applied.created.sceneSide,
            shot1Id: applied.created.shot1,
            freeNoteId: applied.created.freeNote,
            seq,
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
        void writeFile(join(huaHome, 'e2e-control.json'), JSON.stringify({ port: addr.port, token: value }), { mode: 0o600 })
      }
    })
    ctx.effect(() => () => {
      controlServer.close()
      controlServer.closeAllConnections()
    }, 'stop e2e control server')
  }
}
