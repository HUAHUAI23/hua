import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { describe, it } from 'node:test'
import { assertShotContinuity, expectedVersionReply } from '../helpers/three-shot.ts'
import type { CanvasOp, CanvasOrigin, CanvasSnapshot } from '../../packages/canvas/canvas/src/index.ts'
import { FlowError } from '../../packages/canvas/flows/src/contract.ts'
import { resolveNodeMediaInputs } from '../../packages/canvas/flows/src/media.ts'
import {
  EdgeInitSchema,
  NodeInitSchema,
  type CanvasEdge,
  type CanvasNode,
  type ModelKey,
} from '../../packages/foundation/contracts/src/index.ts'
import {
  newCanvasId,
  newConnectionId,
  newEdgeId,
  newGenTaskId,
  newMediaObjectId,
  newNodeId,
  newSlotItemId,
  type CanvasId,
  type MediaObjectId,
  type NodeId,
} from '../../packages/foundation/ids/src/index.ts'
import { edge, selectTail, tailStartMs } from '../../packages/media/media-derive/src/tail.ts'
import { VolcengineArkSeedanceCaller } from '../../packages/provider-callers/provider-callers/src/index.ts'

class TestGenerationError extends Error {
  constructor(message: string, readonly code: string) {
    super(message)
    this.name = 'GenerationError'
  }
}
import {
  ASYNC_PROVIDER_LOGICAL_ORIGIN,
  MOCK_PNG_BASE64,
  SAMPLE_SHOT_METADATA,
  SAMPLE_SHOT_MP4_PATH,
  THREE_SHOT_PROMPTS,
  THREE_SHOT_VIDEO_MODEL_KEY,
  createThreeShotLlmServer,
  getMockPngBuffer,
  loadSampleShotMp4,
  prepareThreeShotVideoChain,
  resolveThreeShotReply,
  startAsyncProviderReplay,
  type ScriptedMessageBlock,
} from './index.ts'

describe('M2 three-shot offline media fixtures', () => {
  it('provides H.264 clips with distinct non-blank tail frames for media-derive', async () => {
    const mp4 = await loadSampleShotMp4()
    assert.ok(mp4.byteLength > 1000)

    const probeRaw = execFileSync('ffprobe', [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'format=duration,start_time:stream=codec_name,width,height,duration,start_time',
      '-of', 'json',
      SAMPLE_SHOT_MP4_PATH,
    ], { encoding: 'utf8' })
    const probe = JSON.parse(probeRaw) as {
      format: { duration: string; start_time: string }
      streams: Array<{ codec_name: string; width: number; height: number; duration: string }>
    }

    assert.equal(probe.streams[0]?.codec_name, SAMPLE_SHOT_METADATA.codec)
    assert.equal(probe.streams[0]?.width, SAMPLE_SHOT_METADATA.width)
    assert.equal(probe.streams[0]?.height, SAMPLE_SHOT_METADATA.height)

    const startMs = tailStartMs(probe, Math.round(Number(probe.format.duration) * 1000))
    assert.equal(startMs, 1000)

    function tailPixels(input: Buffer) {
      const samples = execFileSync('ffmpeg', [
        '-v', 'error', '-i', 'pipe:0', '-ss', (startMs / 1000).toFixed(3),
        '-vf', `scale=${edge}:${edge},format=gray`, '-f', 'rawvideo', 'pipe:1',
      ], { input })
      const selected = selectTail(samples)
      assert.equal(selected.tailEndsFlat, false)
      const offset = selected.index * edge * edge
      return samples.subarray(offset, offset + edge * edge)
    }
    assert.notDeepEqual(tailPixels(mp4), tailPixels(await loadSampleShotMp4(2)))
  })

  it('rejects Shot 3 reusing Shot 1’s tail even when both tails are ready', () => {
    const db = new DatabaseSync(':memory:')
    try {
      db.exec(`
        CREATE TABLE gen_tasks AS SELECT 't1' id, 'p1' provider_task_id, 'succeeded' status
          UNION ALL SELECT 't2', 'p2', 'succeeded';
        CREATE TABLE gen_task_resources AS SELECT 't1' task_id, 'output' role, 'default' slot, 0 ordinal, 'v1' media_id
          UNION ALL SELECT 't2', 'output', 'default', 0, 'v2';
        CREATE TABLE media_derivations AS SELECT 'v2' media_id, 'tail_frame' kind, 'ready' status, 'hash2' output_sha256
          UNION ALL SELECT 'v1', 'tail_frame', 'ready', 'hash1';
        CREATE TABLE media_objects AS SELECT 'tail1' id, 'hash1' sha256 UNION ALL SELECT 'tail2', 'hash2';
      `)
      const request = (taskId: string, frame: string) => ({
        taskId, duplicate: false, returnLastFrame: true,
        body: { content: [{ type: 'image_url', role: 'first_frame', image_url: { url: `https://mock.test/inputs/${frame}` } }] },
      })
      const firstTwo = [request('p1', 'image'), request('p2', 'tail1')]
      assertShotContinuity(db, [...firstTwo, request('p3', 'tail2')])
      assert.throws(() => assertShotContinuity(db, [...firstTwo, request('p3', 'tail1')]), /Shot 3 must continue p2/)
    } finally {
      db.close()
    }
  })

  it('provides distinct valid PNG buffers for each fixture slot', () => {
    const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    const uniquePayloads = new Set<string>()
    for (const slot of Object.keys(MOCK_PNG_BASE64) as Array<keyof typeof MOCK_PNG_BASE64>) {
      const buf = getMockPngBuffer(slot)
      assert.equal(buf.subarray(0, 8).equals(pngSignature), true)
      uniquePayloads.add(buf.toString('hex'))
    }
    assert.equal(uniquePayloads.size, Object.keys(MOCK_PNG_BASE64).length)
  })
})

describe('M2 offline BYOK async provider replay', () => {
  it('works end-to-end with the real VolcengineArkSeedanceCaller over logical HTTPS URLs mapped to loopback', async () => {
    const apiKey = 'test-byok-key'
    const pollGate = Promise.withResolvers<void>()
    let gatedOnce = false
    let beforeVideoCount = 0

    const server = await startAsyncProviderReplay(apiKey, {
      videoPollsBeforeSuccess: 2,
      beforeVideo: async () => {
        beforeVideoCount += 1
      },
      beforeVideoPoll: async (_taskId, attempt) => {
        if (attempt === 1 && !gatedOnce) {
          gatedOnce = true
          await pollGate.promise
        }
      },
    })

    try {
      assert.equal(server.logicalOrigin, ASYNC_PROVIDER_LOGICAL_ORIGIN)
      assert.ok(server.videoBaseUrl.startsWith('https://'))
      assert.ok(server.imageBaseUrl.startsWith('https://'))
      assert.throws(() => server.mapLogicalUrl('https://external.example/v1/test'), /Unexpected replay request origin/)

      // Verify auth and image replay over logical HTTPS transport.
      const unauth = await server.transport.request(`${server.imageBaseUrl}/images/generations`, { method: 'POST', body: '{}' })
      assert.equal(unauth.status, 401)

      const imgRes = await server.transport.request(`${server.imageBaseUrl}/images/generations`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${apiKey}`,
          'content-type': 'application/json',
          'x-hua-submission-token': 'img-tok-1',
        },
        body: JSON.stringify({ model: 'gpt-image-1', prompt: '林岚' }),
      })
      assert.equal(imgRes.status, 200)
      const imgJson = await imgRes.json() as { data: Array<{ b64_json: string }> }
      assert.equal(imgJson.data[0]?.b64_json, MOCK_PNG_BASE64.character)
      assert.equal(server.imageRequests.length, 1)

      const imgReceipt = await server.transport.request(`${server.imageBaseUrl}/images/generations/receipt/img-tok-1`, {
        headers: { authorization: `Bearer ${apiKey}` },
      })
      assert.equal(imgReceipt.status, 200)

      // Exercise the real VolcengineArkSeedanceCaller from start -> queued -> running -> succeeded -> downloads.
      const caller = new VolcengineArkSeedanceCaller(THREE_SHOT_VIDEO_MODEL_KEY, {
        GenerationError: TestGenerationError,
        resolveMedia: () => `data:image/png;base64,${MOCK_PNG_BASE64.lastFrame}`,
      })
      const firstFrameMediaId = newMediaObjectId()
      const task = {
        taskId: newGenTaskId(),
        model: THREE_SHOT_VIDEO_MODEL_KEY,
        mode: 'async' as const,
        submissionToken: 'vid-tok-1',
        pricingInput: { durationSeconds: 5 },
        config: {
          model: THREE_SHOT_VIDEO_MODEL_KEY,
          params: {
            prompt: '接续镜头一尾帧，林岚停步抬头望向浓雾中的两盏船灯',
            durationSeconds: 5,
            returnLastFrame: true,
          },
        },
        media: [{ kind: 'image' as const, role: 'first_frame' as const, mediaObjectId: firstFrameMediaId }],
      }
      const callContext = {
        connectionId: newConnectionId(),
        source: 'byok' as const,
        baseUrl: server.videoBaseUrl,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'x-hua-submission-token': task.submissionToken,
        },
        transport: server.transport,
      }

      const started = await caller.start(task, callContext)
      assert.equal(started.status, 'running')
      assert.equal(started.providerTaskId, 'cgt-e2e-001')
      assert.equal(server.videoRequests.length, 1)
      assert.equal(server.videoRequests[0]?.duplicate, false)
      assert.equal(server.videoRequests[0]?.returnLastFrame, true)
      assert.deepEqual(server.videoTaskIds, ['cgt-e2e-001'])
      assert.equal(beforeVideoCount, 1)

      // Verify idempotent submission token replay keeps one task while recording both POST attempts.
      const dupStarted = await caller.start(task, callContext)
      assert.equal(dupStarted.providerTaskId, started.providerTaskId)
      assert.equal(server.videoRequests.length, 2)
      assert.equal(server.videoRequests[1]?.taskId, started.providerTaskId)
      assert.equal(server.videoRequests[1]?.duplicate, true)
      assert.equal(server.videoRequests[1]?.submissionToken, task.submissionToken)
      assert.deepEqual(server.videoTaskIds, ['cgt-e2e-001'])
      assert.equal(beforeVideoCount, 2)

      const pollContext = { ...callContext, providerTaskId: started.providerTaskId }
      const poll1 = await caller.poll(task, pollContext)
      assert.equal(poll1.status, 'queued')

      const poll2Promise = caller.poll(task, pollContext)
      pollGate.resolve()
      const poll2 = await poll2Promise
      assert.equal(poll2.status, 'running')

      const poll3 = await caller.poll(task, pollContext)
      assert.equal(poll3.status, 'succeeded')
      assert.ok(poll3.outputs && poll3.outputs.length === 2)
      const [videoOutput, lastFrameOutput] = poll3.outputs
      const videoUrl = videoOutput?.url
      const lastFrameUrl = lastFrameOutput?.url
      assert.ok(typeof videoUrl === 'string' && videoUrl.startsWith(`${server.logicalOrigin}/outputs/`))
      assert.ok(typeof lastFrameUrl === 'string' && lastFrameUrl.startsWith(`${server.logicalOrigin}/outputs/`))
      assert.ok(typeof videoOutput.expiresAt === 'number')
      assert.ok(typeof lastFrameOutput.expiresAt === 'number')

      // Download MP4 (both Range and full) and last-frame PNG via the logical HTTPS transport.
      const rangeRes = await server.transport.request(videoUrl, { headers: { range: 'bytes=0-15' } })
      assert.equal(rangeRes.status, 206)
      assert.equal((await rangeRes.arrayBuffer()).byteLength, 16)

      const fullMp4Res = await server.transport.request(videoUrl)
      assert.equal(fullMp4Res.status, 200)
      const downloadedMp4 = Buffer.from(await fullMp4Res.arrayBuffer())
      assert.equal(downloadedMp4.equals(await loadSampleShotMp4()), true)

      const frameRes = await server.transport.request(lastFrameUrl)
      assert.equal(frameRes.status, 200)
      assert.equal(frameRes.headers.get('content-type'), 'image/png')
      assert.equal(Buffer.from(await frameRes.arrayBuffer()).equals(getMockPngBuffer('lastFrame')), true)

      const vidReceipt = await server.transport.request(`${server.videoBaseUrl}/contents/generations/tasks/receipt/vid-tok-1`, {
        headers: { authorization: `Bearer ${apiKey}` },
      })
      assert.equal((await vidReceipt.json() as { status: string }).status, 'succeeded')

      // Exercise real caller cancellation on a queued task.
      const cancelTask = { ...task, taskId: newGenTaskId(), submissionToken: 'vid-tok-cancel' }
      const cancelContext = {
        ...callContext,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'x-hua-submission-token': cancelTask.submissionToken,
        },
      }
      const started2 = await caller.start(cancelTask, cancelContext)
      assert.equal(started2.providerTaskId, 'cgt-e2e-002')
      assert.equal(server.videoRequests.length, 3)
      assert.equal(server.videoRequests[2]?.duplicate, false)
      assert.deepEqual(server.videoTaskIds, ['cgt-e2e-001', 'cgt-e2e-002'])
      const secondVideo = await server.transport.request(`${server.logicalOrigin}/outputs/${started2.providerTaskId}.mp4`)
      assert.deepEqual(Buffer.from(await secondVideo.arrayBuffer()), await loadSampleShotMp4(2))
      await caller.cancel(cancelTask, { ...cancelContext, providerTaskId: started2.providerTaskId })
      const afterCancel = await caller.poll(cancelTask, { ...cancelContext, providerTaskId: started2.providerTaskId })
      assert.equal(afterCancel.status, 'failed')
      assert.equal(afterCancel.errorMessage, 'Ark task cancelled')
    } finally {
      await server.close()
    }
  })
})

describe('M2 three-shot video continuation chain fixture', () => {
  it('wires Shot 1 firstFrame and Shot 2/3 continuation edges so resolveNodeMediaInputs derives upstream tail frames', async () => {
    const canvasId = newCanvasId()
    const origin: CanvasOrigin = { author: 'person', clientId: 'e2e-fixture' }
    let snapshot: CanvasSnapshot = { id: canvasId, seq: 0, nodes: [], edges: [] }

    const applyOps = (targetCanvasId: CanvasId, ops: readonly CanvasOp[], opOrigin: CanvasOrigin) => {
      assert.equal(targetCanvasId, canvasId)
      const nodes = new Map<NodeId, CanvasNode>(snapshot.nodes.map(node => [node.id, structuredClone(node)]))
      const edges = new Map(snapshot.edges.map(edgeItem => [edgeItem.id, structuredClone(edgeItem)]))
      const created: Record<string, NodeId> = {}
      for (const op of ops) {
        if (op.op === 'add_node') {
          const parsed = NodeInitSchema.parse(op.node)
          assert.ok(parsed.nodeType === 'image_generation' || parsed.nodeType === 'video_generation')
          const id = newNodeId()
          nodes.set(id, {
            id,
            createdBy: opOrigin.author,
            data: {
              ...parsed,
              prompt: parsed.prompt ?? '',
              params: parsed.params ?? {},
              mediaSlots: parsed.mediaSlots ?? {},
              mediaView: { versions: [] },
            },
            frame: op.frame ?? { position: { x: 0, y: 0 } },
          })
          if (op.tempId) created[op.tempId] = id
        } else if (op.op === 'connect') {
          const parsed = EdgeInitSchema.parse('incoming' in op ? { ...op.incoming, target: created[op.targetTempId] } : op.edge)
          assert.ok(nodes.has(parsed.source) && nodes.has(parsed.target))
          const id = newEdgeId()
          if (parsed.kind === 'media') {
            const target = nodes.get(parsed.target)
            assert.ok(target && 'mediaSlots' in target.data)
            const items = target.data.mediaSlots[parsed.targetSlot] ?? []
            const targetSlotItemId = newSlotItemId()
            items.push({ id: targetSlotItemId, order: items.length, required: true, source: { type: 'node_output', nodeId: parsed.source } })
            target.data.mediaSlots[parsed.targetSlot] = items
            edges.set(id, { ...parsed, id, targetSlotItemId })
          } else {
            const edge: CanvasEdge = { ...parsed, id }
            edges.set(id, edge)
          }
        }
      }
      snapshot = {
        id: canvasId,
        seq: snapshot.seq + 1,
        nodes: [...nodes.values()],
        edges: [...edges.values()],
      }
      return { seq: snapshot.seq, created }
    }

    // Seed Shot 1 keyframe image node with a completed image output.
    const shot1ImageMediaId = newMediaObjectId()
    const seededImage = applyOps(canvasId, [{
      op: 'add_node',
      tempId: 'shot1Img',
      node: {
        nodeType: 'image_generation',
        title: '镜头一首帧',
        prompt: '远景俯拍雨夜老港口',
        model: 'image/openai/gpt-image-1' as ModelKey,
      },
    }], origin)
    const shot1ImageNodeId = seededImage.created.shot1Img as NodeId
    snapshot = {
      ...snapshot,
      nodes: snapshot.nodes.map(node => node.id === shot1ImageNodeId && node.data.nodeType === 'image_generation'
        ? { ...node, data: { ...node.data, mediaView: { versions: [{ taskId: newGenTaskId(), mediaIds: [shot1ImageMediaId], completedAt: 1 }] } } }
        : node),
    }

    const chain = prepareThreeShotVideoChain({ apply: applyOps }, canvasId, origin, { shot1ImageNodeId })
    assert.equal(chain.nodeIds.length, 3)
    assert.equal(
      snapshot.edges.some(e => e.kind === 'media' && e.source === shot1ImageNodeId && e.target === chain.shot1VideoId && e.targetSlot === 'firstFrame'),
      true,
    )
    assert.equal(
      snapshot.edges.some(e => e.kind === 'continuation' && e.source === chain.shot1VideoId && e.target === chain.shot2VideoId),
      true,
    )
    assert.equal(
      snapshot.edges.some(e => e.kind === 'continuation' && e.source === chain.shot2VideoId && e.target === chain.shot3VideoId),
      true,
    )

    const derivedFromVideos: MediaObjectId[] = []
    const importedFrames = new Map<MediaObjectId, Buffer>()
    const tailPngBytes = getMockPngBuffer('lastFrame')

    const flowCtx = {
      generation: {
        spec: () => ({
          kind: 'video' as const,
          capabilities: {
            outputKind: 'video' as const,
            supportsFirstFrame: true,
            supportsLastFrame: false,
            supportsReferenceImages: true,
            supportsReferenceVideos: false,
            supportsReferenceAudio: false,
            maxInputImages: 4,
            maxInputVideos: 0,
            maxInputAudio: 0,
          },
        }),
      },
      mediaDerive: {
        derive: async (videoId: MediaObjectId, request: { readonly kind: string }) => {
          assert.equal(request.kind, 'tail_frame')
          derivedFromVideos.push(videoId)
          return {
            mediaObjectId: videoId,
            mime: 'image/png',
            bytes: new Uint8Array(tailPngBytes),
            width: 1,
            height: 1,
          }
        },
      },
      mediaStore: {
        importStream: async (stream: ReadableStream<Uint8Array>) => {
          const chunks: Uint8Array[] = []
          for await (const chunk of stream) chunks.push(chunk)
          const id = newMediaObjectId()
          importedFrames.set(id, Buffer.concat(chunks))
          return { id }
        },
      },
    } as never

    const flowCtxTyped: Parameters<typeof resolveNodeMediaInputs>[0] = flowCtx

    // Shot 1 consumes Shot 1's keyframe image as first_frame.
    const shot1Inputs = await resolveNodeMediaInputs(flowCtxTyped, snapshot, chain.shot1VideoId)
    assert.deepEqual(shot1Inputs, [{ kind: 'image', role: 'first_frame', mediaObjectId: shot1ImageMediaId }])

    // Shot 2 cannot run before Shot 1 has a completed video output.
    assert.throws(
      () => resolveNodeMediaInputs(flowCtxTyped, snapshot, chain.shot2VideoId),
      (error: unknown) => error instanceof FlowError && error.code === 'HUA_FLOW_NO_OUTPUT',
    )

    // Complete Shot 1 video, then resolve Shot 2 inputs -> derives tail frame from Shot 1 video.
    const shot1VideoMediaId = newMediaObjectId()
    snapshot = {
      ...snapshot,
      nodes: snapshot.nodes.map(node => node.id === chain.shot1VideoId && node.data.nodeType === 'video_generation'
        ? { ...node, data: { ...node.data, mediaView: { versions: [{ taskId: newGenTaskId(), mediaIds: [shot1VideoMediaId], completedAt: 2 }] } } }
        : node),
    }
    const shot2Inputs = await resolveNodeMediaInputs(flowCtxTyped, snapshot, chain.shot2VideoId)
    assert.equal(shot2Inputs.length, 1)
    assert.equal(shot2Inputs[0]?.kind, 'image')
    assert.equal(shot2Inputs[0]?.role, 'first_frame')
    assert.deepEqual(derivedFromVideos, [shot1VideoMediaId])
    assert.equal(importedFrames.get(shot2Inputs[0].mediaObjectId)?.equals(tailPngBytes), true)

    // Complete Shot 2 video, then resolve Shot 3 inputs -> derives tail frame from Shot 2 video.
    const shot2VideoMediaId = newMediaObjectId()
    snapshot = {
      ...snapshot,
      nodes: snapshot.nodes.map(node => node.id === chain.shot2VideoId && node.data.nodeType === 'video_generation'
        ? { ...node, data: { ...node.data, mediaView: { versions: [{ taskId: newGenTaskId(), mediaIds: [shot2VideoMediaId], completedAt: 3 }] } } }
        : node),
    }
    const shot3Inputs = await resolveNodeMediaInputs(flowCtxTyped, snapshot, chain.shot3VideoId)
    assert.equal(shot3Inputs.length, 1)
    assert.equal(shot3Inputs[0]?.kind, 'image')
    assert.equal(shot3Inputs[0]?.role, 'first_frame')
    assert.deepEqual(derivedFromVideos, [shot1VideoMediaId, shot2VideoMediaId])
    assert.notEqual(shot3Inputs[0].mediaObjectId, shot2Inputs[0].mediaObjectId)
  })
})

describe('M2 scripted three-shot LLM server', () => {
  it('handles SSE framing and API key auth', async () => {
    const apiKey = 'test-llm-key'
    const llm = await createThreeShotLlmServer({ apiKey })
    try {
      const forbidden = await fetch(`${llm.baseURL}/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': 'wrong-key', 'content-type': 'application/json' },
        body: JSON.stringify({ model: 'mock', messages: [] }),
      })
      assert.equal(forbidden.status, 403)

      const sseRes = await fetch(`${llm.baseURL}/v1/messages`, {
        method: 'POST',
        headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: 'mock-model',
          messages: [{ role: 'user', content: THREE_SHOT_PROMPTS.extractAssets }],
        }),
      })
      assert.equal(sseRes.status, 200)
      const sseText = await sseRes.text()
      assert.ok(sseText.includes('event: message_start'))
      assert.ok(sseText.includes('"name":"asset_upsert"'))
      assert.ok(sseText.includes('event: message_stop'))
    } finally {
      await llm.close()
    }
  })

  it('attaches actual generated media IDs to actual asset refs in Step 3 and handles tool failures', () => {
    const charNodeId = '01950000-0000-7000-8000-000000000001'
    const sceneNodeId = '01950000-0000-7000-8000-000000000002'
    const charTaskId = '01950000-0000-7000-8000-000000000011'
    const sceneTaskId = '01950000-0000-7000-8000-000000000012'
    const charMediaId = '01950000-0000-7000-8000-000000000021'
    const sceneMediaId = '01950000-0000-7000-8000-000000000022'

    // Asset upsert failure stops cleanly.
    const failedUpsertHistory: ScriptedMessageBlock[] = [
      { type: 'text', text: THREE_SHOT_PROMPTS.extractAssets },
      { type: 'tool_use', id: 'tu1', name: 'asset_upsert' },
      { type: 'tool_result', tool_use_id: 'tu1', is_error: true, content: 'HUA_ASSET_UNAVAILABLE' },
    ]
    const failedUpsertReply = resolveThreeShotReply(failedUpsertHistory)
    assert.equal(typeof failedUpsertReply, 'string')
    assert.ok(typeof failedUpsertReply === 'string' && failedUpsertReply.includes('失败'))

    // Full Step 3 flow: real @hua/agent-kit spend decline -> no auto-retry -> explicit confirm retries original node
    // -> generate char -> wake -> attach char -> generate scene -> task_status -> attach scene.
    const step3BaseHistory: ScriptedMessageBlock[] = [
      { type: 'text', text: THREE_SHOT_PROMPTS.extractAssets },
      { type: 'tool_use', id: 'tu1', name: 'asset_upsert' },
      { type: 'tool_result', tool_use_id: 'tu1', content: '已保存角色 @char_linlan_01 林岚。' },
      { type: 'tool_use', id: 'tu2', name: 'asset_upsert' },
      { type: 'tool_result', tool_use_id: 'tu2', content: '已保存场景 @scene_harbor_01 雨夜老港口。' },
      { type: 'tool_use', id: 'tu3', name: 'canvas_add_nodes' },
      { type: 'tool_result', tool_use_id: 'tu3', content: `Added 2 nodes.\n${charNodeId} [image_generation] 角色资产：林岚: prompt\n${sceneNodeId} [image_generation] 场景资产：雨夜老港口: prompt` },
      { type: 'tool_use', id: 'tu4', name: 'generate_image', input: { nodeId: charNodeId } },
    ]
    const rejectedHistory: ScriptedMessageBlock[] = [
      ...step3BaseHistory,
      {
        type: 'tool_result',
        tool_use_id: 'tu4',
        is_error: true,
        content: 'Error: Spend approval is missing or was declined. Do not retry automatically.',
      },
    ]
    const rejectedReply = resolveThreeShotReply(rejectedHistory)
    assert.ok(typeof rejectedReply === 'string' && rejectedReply.includes('已收到拒绝审批'))

    const confirmedHistory: ScriptedMessageBlock[] = [
      ...rejectedHistory,
      { type: 'text', text: THREE_SHOT_PROMPTS.confirmAssetImages },
    ]
    assert.deepEqual(resolveThreeShotReply(confirmedHistory), {
      name: 'generate_image',
      input: { nodeId: charNodeId },
    })

    // A second decline after confirmation stops again instead of auto-retrying.
    const declinedAgainReply = resolveThreeShotReply([
      ...confirmedHistory,
      { type: 'tool_use', id: 'tu4b', name: 'generate_image', input: { nodeId: charNodeId } },
      {
        type: 'tool_result',
        tool_use_id: 'tu4b',
        is_error: true,
        content: 'Error: Spend approval is missing or was declined. Do not retry automatically.',
      },
    ])
    assert.ok(typeof declinedAgainReply === 'string' && declinedAgainReply.includes('已收到拒绝审批'))

    // Ordinary provider/budget failures stop cleanly and do NOT retry even if confirmAssetImages is sent.
    for (const ordinaryError of [
      'Error: HUA_GEN_FAILED: provider unavailable',
      'Error: Session budget exceeded. Do not retry automatically.',
    ]) {
      const failedHistory: ScriptedMessageBlock[] = [
        ...step3BaseHistory,
        { type: 'tool_result', tool_use_id: 'tu4', is_error: true, content: ordinaryError },
      ]
      const failedReply = resolveThreeShotReply(failedHistory)
      assert.equal(failedReply, '角色资产参考图生成失败，未能完成资产图绑定。')
      const failedAfterConfirmReply = resolveThreeShotReply([
        ...failedHistory,
        { type: 'text', text: THREE_SHOT_PROMPTS.confirmAssetImages },
      ])
      assert.equal(failedAfterConfirmReply, '角色资产参考图生成失败，未能完成资产图绑定。')
    }

    // After char image wakes with mediaId, responder calls asset_attach_image with actual ref and mediaId.
    const charCompletedHistory: ScriptedMessageBlock[] = [
      ...confirmedHistory,
      { type: 'tool_use', id: 'tu5', name: 'generate_image', input: { nodeId: charNodeId } },
      { type: 'tool_result', tool_use_id: 'tu5', content: `${charTaskId} [queued] 已提交后台生图任务。` },
      { type: 'text', text: `生成成功。媒体 ID：${charMediaId}` },
    ]
    assert.deepEqual(resolveThreeShotReply(charCompletedHistory), {
      name: 'asset_attach_image',
      input: { ref: '@char_linlan_01', mediaId: charMediaId, caption: '角色林岚参考图', isPrimary: true },
    })

    // If asset_attach_image fails, responder reports failure and does not claim completion.
    const attachFailedHistory: ScriptedMessageBlock[] = [
      ...charCompletedHistory,
      { type: 'tool_use', id: 'tu6', name: 'asset_attach_image', input: { ref: '@char_linlan_01', mediaId: charMediaId } },
      { type: 'tool_result', tool_use_id: 'tu6', is_error: true, content: 'HUA_ASSET_MEDIA_INVALID' },
    ]
    const attachFailedReply = resolveThreeShotReply(attachFailedHistory)
    assert.ok(typeof attachFailedReply === 'string' && attachFailedReply.includes('绑定角色资产参考图失败'))

    // After char attach succeeds -> generate scene -> [succeeded] without mediaId -> task_status -> attach scene -> done.
    const sceneNeedsStatusHistory: ScriptedMessageBlock[] = [
      ...charCompletedHistory,
      { type: 'tool_use', id: 'tu6', name: 'asset_attach_image', input: { ref: '@char_linlan_01', mediaId: charMediaId } },
      { type: 'tool_result', tool_use_id: 'tu6', content: '已将图片 @img_01 添加到 @char_linlan_01。' },
      { type: 'tool_use', id: 'tu7', name: 'generate_image', input: { nodeId: sceneNodeId } },
      { type: 'tool_result', tool_use_id: 'tu7', content: `${sceneTaskId} [succeeded] 图片已生成。` },
    ]
    assert.deepEqual(resolveThreeShotReply(sceneNeedsStatusHistory), {
      name: 'task_status',
      input: { taskId: sceneTaskId },
    })

    const sceneStatusHistory: ScriptedMessageBlock[] = [
      ...sceneNeedsStatusHistory,
      { type: 'tool_use', id: 'tu8', name: 'task_status', input: { taskId: sceneTaskId } },
      { type: 'tool_result', tool_use_id: 'tu8', content: `${sceneTaskId} [succeeded] ${sceneMediaId}` },
    ]
    assert.deepEqual(resolveThreeShotReply(sceneStatusHistory), {
      name: 'asset_attach_image',
      input: { ref: '@scene_harbor_01', mediaId: sceneMediaId, caption: '雨夜老港口场景参考图', isPrimary: true },
    })

    const allAttachedHistory: ScriptedMessageBlock[] = [
      ...sceneStatusHistory,
      { type: 'tool_use', id: 'tu9', name: 'asset_attach_image', input: { ref: '@scene_harbor_01', mediaId: sceneMediaId } },
      { type: 'tool_result', tool_use_id: 'tu9', content: '已将图片 @img_02 添加到 @scene_harbor_01。' },
    ]
    const doneReply = resolveThreeShotReply(allAttachedHistory)
    assert.ok(typeof doneReply === 'string' && doneReply.includes('@char_linlan_01') && doneReply.includes('@scene_harbor_01'))
  })

  it('resolves real document scope and asset refs before doc_create in Step 4 and handles failure results', () => {
    const canvasId = '01950000-0000-7000-8000-000000000100'
    const docId = '01950000-0000-7000-8000-000000000101'

    // Without canvas_read in history, Step 4 calls canvas_read first to discover scope.
    assert.deepEqual(
      resolveThreeShotReply([{ type: 'text', text: THREE_SHOT_PROMPTS.writeStoryboard }]),
      { name: 'canvas_read', input: {} },
    )

    // With canvas_read + asset_upsert refs, Step 4 calls doc_create with required scope and actual refs.
    const readyHistory: ScriptedMessageBlock[] = [
      { type: 'tool_use', id: 'a1', name: 'asset_upsert' },
      { type: 'tool_result', tool_use_id: 'a1', content: '已保存角色 @char_linlan_01 林岚。' },
      { type: 'tool_use', id: 'a2', name: 'asset_upsert' },
      { type: 'tool_result', tool_use_id: 'a2', content: '已保存场景 @scene_harbor_01 雨夜老港口。' },
      { type: 'text', text: THREE_SHOT_PROMPTS.writeStoryboard },
      { type: 'tool_use', id: 'r1', name: 'canvas_read', input: {} },
      { type: 'tool_result', tool_use_id: 'r1', content: JSON.stringify({ canvasId, nodes: [] }) },
    ]
    const docCall = resolveThreeShotReply(readyHistory)
    assert.equal(typeof docCall, 'object')
    assert.equal((docCall as { name: string }).name, 'doc_create')
    const docInput = (docCall as { input: Record<string, unknown> }).input
    assert.deepEqual(docInput.scope, { kind: 'canvas', id: canvasId })
    assert.equal(docInput.kind, 'storyboard')
    assert.ok(typeof docInput.content === 'string' && docInput.content.includes('@char_linlan_01') && docInput.content.includes('@scene_harbor_01'))

    // Passing a failed doc_create tool_result must NOT claim the storyboard was created.
    const failedDocReply = resolveThreeShotReply([
      ...readyHistory,
      { type: 'tool_use', id: 'd1', name: 'doc_create', input: docInput },
      { type: 'tool_result', tool_use_id: 'd1', is_error: true, content: 'HUA_DOC_INVALID_ARGS: missing scope' },
    ])
    assert.ok(typeof failedDocReply === 'string' && failedDocReply.includes('创建分镜文档失败'))
    assert.equal(typeof failedDocReply === 'string' && failedDocReply.includes('已创建分镜文档'), false)

    // Only a successful doc_create result advances to the completion message.
    const okDocReply = resolveThreeShotReply([
      ...readyHistory,
      { type: 'tool_use', id: 'd1', name: 'doc_create', input: docInput },
      { type: 'tool_result', tool_use_id: 'd1', content: `已创建文档 ${docId}，第 1 版。` },
    ])
    assert.ok(typeof okDocReply === 'string' && okDocReply.includes('已创建分镜文档'))
  })

  it('reads prepared video_generation nodes in Step 6 without invalid canvas_add_nodes calls and sequences by completion', () => {
    const canvasId = '01950000-0000-7000-8000-000000000200'
    const v1 = '01950000-0000-7000-8000-000000000201'
    const v2 = '01950000-0000-7000-8000-000000000202'
    const v3 = '01950000-0000-7000-8000-000000000203'
    const t1 = '01950000-0000-7000-8000-000000000211'
    const t2 = '01950000-0000-7000-8000-000000000212'
    const t3 = '01950000-0000-7000-8000-000000000213'
    const m1 = '01950000-0000-7000-8000-000000000221'
    const m2 = '01950000-0000-7000-8000-000000000222'
    const m3 = '01950000-0000-7000-8000-000000000223'

    // Step 6 starts with canvas_read, never canvas_add_nodes(video_generation).
    assert.deepEqual(
      resolveThreeShotReply([{ type: 'text', text: THREE_SHOT_PROMPTS.generateShotVideos }]),
      { name: 'canvas_read', input: {} },
    )

    // Missing video nodes stops cleanly without invalid canvas_add_nodes.
    const missingVideosReply = resolveThreeShotReply([
      { type: 'text', text: THREE_SHOT_PROMPTS.generateShotVideos },
      { type: 'tool_use', id: 'r1', name: 'canvas_read', input: {} },
      { type: 'tool_result', tool_use_id: 'r1', content: JSON.stringify({ canvasId, nodes: [] }) },
    ])
    assert.ok(typeof missingVideosReply === 'string' && missingVideosReply.includes('缺少 3 个视频生成节点'))

    // Prepared video chain advances strictly after each upstream shot completes.
    const readPayload = JSON.stringify({
      canvasId,
      nodes: [
        { id: v1, type: 'video_generation', title: '镜头一视频' },
        { id: v2, type: 'video_generation', title: '镜头二视频' },
        { id: v3, type: 'video_generation', title: '镜头三视频' },
      ],
    })
    const base: ScriptedMessageBlock[] = [
      { type: 'text', text: THREE_SHOT_PROMPTS.generateShotVideos },
      { type: 'tool_use', id: 'r1', name: 'canvas_read', input: {} },
      { type: 'tool_result', tool_use_id: 'r1', content: readPayload },
    ]
    assert.deepEqual(resolveThreeShotReply(base), { name: 'generate_video', input: { nodeId: v1 } })

    // While shot 1 is still running, do not submit shot 2 yet.
    const shot1Running: ScriptedMessageBlock[] = [
      ...base,
      { type: 'tool_use', id: 'g1', name: 'generate_video', input: { nodeId: v1 } },
      { type: 'tool_result', tool_use_id: 'g1', content: `${t1} [running] 已提交后台视频生成任务。` },
    ]
    const waitReply = resolveThreeShotReply(shot1Running)
    assert.ok(typeof waitReply === 'string' && waitReply.includes('等待完成'))

    // Once shot 1 wakes with succeeded media ID, submit shot 2.
    const shot1Done: ScriptedMessageBlock[] = [
      ...shot1Running,
      { type: 'text', text: `生成成功。媒体 ID：${m1}` },
    ]
    assert.deepEqual(resolveThreeShotReply(shot1Done), { name: 'generate_video', input: { nodeId: v2 } })

    // If shot 2 fails, stop instead of calling shot 3.
    const shot2FailedReply = resolveThreeShotReply([
      ...shot1Done,
      { type: 'tool_use', id: 'g2', name: 'generate_video', input: { nodeId: v2 } },
      { type: 'tool_result', tool_use_id: 'g2', is_error: true, content: 'HUA_FLOW_TAIL_FRAME_FAILED' },
    ])
    assert.ok(typeof shot2FailedReply === 'string' && shot2FailedReply.includes('失败'))

    // Shot 2 done -> submit shot 3 -> shot 3 done -> completion summary.
    const shot2Done: ScriptedMessageBlock[] = [
      ...shot1Done,
      { type: 'tool_use', id: 'g2', name: 'generate_video', input: { nodeId: v2 } },
      { type: 'tool_result', tool_use_id: 'g2', content: `${t2} [queued] 已提交后台视频生成任务。` },
      { type: 'text', text: `生成成功。媒体 ID：${m2}` },
    ]
    assert.deepEqual(resolveThreeShotReply(shot2Done), { name: 'generate_video', input: { nodeId: v3 } })

    const allDoneReply = resolveThreeShotReply([
      ...shot2Done,
      { type: 'tool_use', id: 'g3', name: 'generate_video', input: { nodeId: v3 } },
      { type: 'tool_result', tool_use_id: 'g3', content: `${t3} [queued] 已提交后台视频生成任务。` },
      { type: 'text', text: `生成成功。媒体 ID：${m3}` },
    ])
    assert.ok(typeof allDoneReply === 'string' && allDoneReply.includes('三段视频均已完成生成'))
  })

  it('verifies Step 8 version awareness strictly from independent hua-facts records for Shot 2', () => {
    const canvasId = '01950000-0000-7000-8000-000000000300'
    const shot1NodeId = '01950000-0000-7000-8000-000000000301'
    const shot2NodeId = '01950000-0000-7000-8000-000000000302'
    const shot3NodeId = '01950000-0000-7000-8000-000000000303'
    const selectedTaskId = '01950000-0000-7000-8000-000000000399'

    // Counterexample 1: bare user prompt containing "版本" with no facts injected must NOT claim awareness.
    const noFactReply = resolveThreeShotReply([{ type: 'text', text: THREE_SHOT_PROMPTS.verifyShot2Version }])
    assert.equal(noFactReply, '尚未收到第 2 镜的版本切换事实记录。')

    const withCanvasNodes: ScriptedMessageBlock[] = [
      { type: 'tool_use', id: 'r1', name: 'canvas_read', input: {} },
      {
        type: 'tool_result',
        tool_use_id: 'r1',
        content: JSON.stringify({
          canvasId,
          nodes: [
            { id: shot1NodeId, type: 'video_generation', title: '镜头一视频' },
            { id: shot2NodeId, type: 'video_generation', title: '镜头二视频' },
            { id: shot3NodeId, type: 'video_generation', title: '镜头三视频' },
          ],
        }),
      },
    ]

    // Counterexample 2: fact record for a different node (Shot 1) must NOT match Shot 2.
    const otherNodeReply = resolveThreeShotReply([
      ...withCanvasNodes,
      {
        type: 'text',
        text: [
          'Canvas changes since the last facts update:',
          `- Changed node ${shot1NodeId} field mediaView to Task ${selectedTaskId}, output 1.`,
          'Use canvas_read to inspect node details.',
        ].join('\n'),
      },
      { type: 'text', text: THREE_SHOT_PROMPTS.verifyShot2Version },
    ])
    assert.ok(typeof otherNodeReply === 'string' && otherNodeReply.includes('仅收到其他节点的变更'))

    // Counterexample 3: non-version field change (title) on Shot 2 must NOT match version selection.
    const titleChangeReply = resolveThreeShotReply([
      ...withCanvasNodes,
      {
        type: 'text',
        text: [
          'Canvas changes since the last facts update:',
          `- Changed node ${shot2NodeId} field title to 新标题.`,
          'Use canvas_read to inspect node details.',
        ].join('\n'),
      },
      { type: 'text', text: THREE_SHOT_PROMPTS.verifyShot2Version },
    ])
    assert.equal(titleChangeReply, '尚未收到第 2 镜的版本切换事实记录。')

    // Positive case: independent hua-facts mediaView change on Shot 2 returns target node and concrete version.
    const replyFor = (summary: string) => resolveThreeShotReply([
      ...withCanvasNodes,
      {
        type: 'text',
        text: [
          'Canvas changes since the last facts update:',
          `- Changed node ${shot2NodeId} field mediaView to ${summary}.`,
          'Use canvas_read to inspect node details.',
        ].join('\n'),
      },
      { type: 'text', text: THREE_SHOT_PROMPTS.verifyShot2Version },
    ])
    const expected = expectedVersionReply(shot2NodeId, `task:${selectedTaskId}:0`)
    assert.equal(replyFor(`Task ${selectedTaskId}, output 1`), expected)
    assert.notEqual(replyFor(`Task ${newGenTaskId()}, output 1`), expected)
    assert.notEqual(replyFor(`Task ${selectedTaskId}, output 2`), expected)
    assert.notEqual(replyFor('Follow latest successful output'), expected)
  })
})
