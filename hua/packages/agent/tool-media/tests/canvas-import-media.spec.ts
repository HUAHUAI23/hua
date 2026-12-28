import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as kit from '@hua/agent-kit'
import * as canvasYjs from '@hua/canvas-yjs'
import { planCut } from '@hua/compose-planner'
import { ModelKeySchema } from '@hua/contracts'
import * as db from '@hua/db'
import { resolveNodeMediaInputs } from '@hua/flows'
import * as generation from '@hua/generation'
import type { ModelSpec } from '@hua/generation'
import * as media from '@hua/media-store'
import { createFakeStoryAssets } from '@hua/story-assets'
import * as toolCanvas from '@hua/tool-canvas'
import sharp from 'sharp'
import { assert, expect, it, onTestFinished, vi } from 'vitest'
import { z } from 'zod'
import * as toolMedia from '../src/index.ts'

const referenceVideoModelSpec: ModelSpec = {
  key: ModelKeySchema.parse('mock:ref-video'),
  kind: 'video',
  displayName: 'Mock Reference Video Model',
  paramsSchema: z.object({ prompt: z.string().min(1) }),
  capabilities: {
    outputKind: 'video',
    supportsReferenceVideos: true,
    supportsReferenceImages: true,
    supportsReferenceAudio: true,
    maxInputVideos: 2,
    maxReferenceVideos: 2,
    maxInputImages: 4,
    maxReferenceImages: 4,
    maxInputAudio: 2,
    maxReferenceAudio: 2,
  },
  pricingProfile: { currency: 'CNY', estimate: () => ({ currency: 'CNY', amount: 1.5, metrics: {} }) },
  prepareConfig: ({ params, media: inputs }) => ({ prompt: params.prompt, media: inputs }),
  parseConfig: config => config,
  getTaskMode: () => 'async',
  getPricingInput: () => ({}),
  collectInputResources: () => [],
}

function makeWavBytes(sampleCount = 4000): Buffer {
  const dataSize = sampleCount * 2
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + dataSize, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(8000, 24)
  header.writeUInt32LE(16000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(dataSize, 40)
  return Buffer.concat([header, Buffer.alloc(dataSize)])
}

async function createHost(config?: Partial<toolMedia.Config>) {
  const root = await mkdtemp(join(tmpdir(), 'hua-import-media-'))
  const huaHome = join(root, 'hua-home')
  const workspace = join(root, 'workspace')
  const outside = join(root, 'outside')
  await mkdir(huaHome, { recursive: true })
  await mkdir(workspace, { recursive: true })
  await mkdir(outside, { recursive: true })
  vi.stubEnv('HUA_HOME', huaHome)

  const ctx = new Context()
  onTestFinished(async () => {
    try {
      await ctx.fiber.dispose()
    } finally {
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    }
  })

  await mountAgentLoopTestDependencies(ctx)
  provideWorkingDirectoryFixture(ctx, workspace)
  await ctx.plugin(LocalAttachmentStore, { dshHome: huaHome })
  await ctx.plugin(LocalJobRegistry)
  const detachController = ctx.jobs.attachController('import-test-controller')
  onTestFinished(detachController)
  await ctx.plugin(db)
  ctx.provide('ffmpeg', {
    resolve: () => ({ ffmpeg: '/ffmpeg', ffprobe: '/ffprobe', version: 'test' }),
    async probe(filePath: string) {
      if (filePath.endsWith('.wav') || filePath.includes('audio')) {
        return {
          format: { format_name: 'wav', duration: '0.5' },
          streams: [{ codec_type: 'audio' }],
        }
      }
      return {
        format: { format_name: 'mp4,mov', duration: '3.2' },
        streams: [
          { codec_type: 'video', width: 1280, height: 720, avg_frame_rate: '24/1' },
          { codec_type: 'audio' },
        ],
      }
    },
    run: vi.fn(async () => ''),
  })
  await ctx.plugin(media)
  ctx.provide('storyAssets', createFakeStoryAssets())
  await ctx.plugin(canvasYjs)
  await ctx.plugin(generation)
  ctx.generation.models.register(referenceVideoModelSpec)
  await ctx.plugin(kit)
  await mountAgentLoopTestHarness(ctx)

  const { agent } = await ctx.agents.create({
    sessionId: SessionId('import-session'),
    agentOptions: { provider: 'mock', model: 'vision' },
    setup: async scoped => {
      await scoped.plugin(toolCanvas)
      await scoped.plugin(toolMedia, toolMedia.Config(config ?? {}))
    },
  })

  return { ctx, agent, root, huaHome, workspace, outside }
}

it('imports workspace image, video and audio files as Agent upload nodes, connects to video_generation, and supports undo', async () => {
  const { ctx, agent, huaHome, workspace } = await createHost({ ioChunkBytes: 4096 })
  const canvasMeta = ctx.canvas.create({ title: '素材导入画布' })
  ctx.canvas.bindSession(canvasMeta.id, agent.session.id)

  const assetsDir = join(workspace, 'renders')
  await mkdir(assetsDir, { recursive: true })
  const imagePath = join(assetsDir, 'poster.png')
  const videoPath = join(assetsDir, 'render-3d.mp4')
  const audioPath = join(assetsDir, 'bgm.wav')

  await sharp({ create: { width: 320, height: 180, channels: 3, background: 'blue' } }).png().toFile(imagePath)
  await writeFile(videoPath, Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypmp42'), Buffer.alloc(16 * 1024, 7)]))
  await writeFile(audioPath, makeWavBytes(4000))

  // Override probe for wav vs mp4 based on staged file header since staged files have UUID names.
  vi.spyOn(ctx.ffmpeg, 'probe').mockImplementation(async stagedPath => {
    const { open } = await import('node:fs/promises')
    const fh = await open(stagedPath, 'r')
    const hdr = Buffer.alloc(12)
    try {
      await fh.read(hdr, 0, 12, 0)
    } finally {
      await fh.close()
    }
    if (hdr.toString('latin1', 0, 4) === 'RIFF') {
      return { format: { format_name: 'wav', duration: '0.5' }, streams: [{ codec_type: 'audio' }] }
    }
    return {
      format: { format_name: 'mp4', duration: '3.2' },
      streams: [{ codec_type: 'video', width: 1280, height: 720, avg_frame_rate: '24/1' }, { codec_type: 'audio' }],
    }
  })

  const importCallId = ToolCallId('import-batch-1')
  const result = await executeModelToolFixture(ctx, {
    name: 'canvas_import_media',
    agent,
    callId: importCallId,
    arguments: {
      files: [
        { path: 'renders/poster.png', title: '概念海报' },
        { path: 'renders/render-3d.mp4' },
        { path: 'renders/bgm.wav', title: '环境音' },
      ],
    },
    signal: new AbortController().signal,
  })

  expect(result.isError).toBe(false)
  if (result.isError) throw new Error(result.error.message)
  const value = result.value as unknown as toolMedia.CanvasImportMediaResult
  expect(value.nodes).toHaveLength(3)
  expect(value.nodes[0]).toMatchObject({
    title: '概念海报',
    createdBy: 'agent',
    kind: 'image',
    mimeType: 'image/png',
    width: 320,
    height: 180,
    recommendedVideoSlot: 'referenceImages',
  })
  expect(value.nodes[1]).toMatchObject({
    title: 'render-3d',
    createdBy: 'agent',
    kind: 'video',
    mimeType: 'video/mp4',
    width: 1280,
    height: 720,
    durationMs: 3200,
    hasAudio: true,
    recommendedVideoSlot: 'referenceVideos',
  })
  expect(value.nodes[2]).toMatchObject({
    title: '环境音',
    createdBy: 'agent',
    kind: 'audio',
    mimeType: 'audio/wav',
    durationMs: 500,
    recommendedVideoSlot: 'referenceAudios',
  })

  // Ensure neither tool text nor presentationMeta leaks internal HUA_HOME or workspace paths
  expect(JSON.stringify(result.content)).not.toContain(huaHome)
  expect(JSON.stringify(result.meta)).not.toContain(huaHome)
  expect(JSON.stringify(result.meta)).not.toContain(workspace)

  // Verify createdBy === 'agent' on the canvas snapshot
  const afterImport = ctx.canvas.read(canvasMeta.id)
  expect(afterImport.nodes).toHaveLength(3)
  for (const node of afterImport.nodes) {
    expect(node.createdBy).toBe('agent')
    expect(node.data).toMatchObject({ nodeType: 'local_upload', media: { uploaded: true } })
  }

  // Add a video_generation node and connect the imported video node directly as referenceVideos
  const { created: { videoTarget } } = ctx.canvas.apply(canvasMeta.id, [{
    op: 'add_node',
    tempId: 'videoTarget',
    node: {
      nodeType: 'video_generation',
      title: '成片镜头',
      model: referenceVideoModelSpec.key,
      prompt: '延续 3D 渲染镜头运镜',
    },
  }], { author: 'person', clientId: 'ui' })
  assert.isDefined(videoTarget)

  const videoUploadNode = value.nodes[1]!
  const connectResult = await executeModelToolFixture(ctx, {
    name: 'canvas_connect',
    agent,
    callId: ToolCallId('connect-ref-video'),
    arguments: {
      edges: [{
        kind: 'media',
        source: videoUploadNode.nodeId,
        target: videoTarget,
        targetSlot: videoUploadNode.recommendedVideoSlot,
      }],
    },
    signal: new AbortController().signal,
  })
  expect(connectResult.isError).toBe(false)

  // Verify @hua/flows resolves the imported video upload node directly as a reference input for video_generation
  const resolvedInputs = await resolveNodeMediaInputs(ctx, ctx.canvas.read(canvasMeta.id), videoTarget)
  expect(resolvedInputs).toEqual([
    {
      kind: 'video',
      role: 'reference',
      mediaObjectId: videoUploadNode.mediaId,
    },
  ])

  // Undo the connection and then undo the import call — all 3 imported nodes revert in one undo unit
  expect(ctx.canvas.undoAgentCall(canvasMeta.id, 'connect-ref-video')).toBe('undone')
  expect(ctx.canvas.canUndoAgentCall(canvasMeta.id, 'import-batch-1')).toBe('available')
  expect(ctx.canvas.undoAgentCall(canvasMeta.id, 'import-batch-1')).toBe('undone')
  expect(ctx.canvas.read(canvasMeta.id).nodes.map(node => node.id)).toEqual([videoTarget])
})

it('updates only an explicit upload and resolves the selected video through the original edge', async () => {
  const { ctx, agent, workspace } = await createHost()
  const canvasMeta = ctx.canvas.create({ title: '版本' })
  ctx.canvas.bindSession(canvasMeta.id, agent.session.id)
  const update = (callId: string, files: object[]) => executeModelToolFixture(ctx, {
    name: 'canvas_import_media', agent, callId: ToolCallId(callId), arguments: { files }, signal: new AbortController().signal,
  })
  const imagePath = 'still.png'
  const videoPath = join(workspace, 'render.mp4')
  await sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } }).png().toFile(join(workspace, imagePath))
  await writeFile(videoPath, Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypmp42'), Buffer.alloc(16 * 1024, 7)]))
  const initialBytes = await readFile(videoPath)
  expect((await update('initial-video', [{ path: videoPath }])).isError).toBe(false)
  const nodeId = ctx.canvas.read(canvasMeta.id).nodes[0]!.id
  const { created: { videoTarget } } = ctx.canvas.apply(canvasMeta.id, [
    { op: 'add_node', tempId: 'videoTarget', node: { nodeType: 'video_generation', title: '下游', model: referenceVideoModelSpec.key } },
  ], { author: 'person', clientId: 'ui' })
  assert.isDefined(videoTarget)
  ctx.canvas.apply(canvasMeta.id, [{ op: 'connect', edge: { kind: 'media', source: nodeId, target: videoTarget, targetSlot: 'referenceVideos' } }], { author: 'person', clientId: 'ui' })
  const snapshot = () => ctx.canvas.read(canvasMeta.id)
  const before = snapshot()
  const resolvedInputs = await resolveNodeMediaInputs(ctx, before, videoTarget)
  expect((await update('wrong-kind', [{ path: imagePath }, { path: imagePath, nodeId }])).isError).toBe(true)
  expect((await update('wrong-node', [{ path: videoPath, nodeId: videoTarget }])).isError).toBe(true)
  expect((await update('missing-target', [{ path: videoPath, nodeId: '' }])).isError).toBe(true)
  expect(snapshot()).toEqual(before)
  await writeFile(videoPath, Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypmp42'), Buffer.alloc(16 * 1024, 8)]))
  expect((await update('new-file', [{ path: videoPath }])).isError).toBe(false)
  expect(snapshot().nodes).toHaveLength(before.nodes.length + 1)
  expect(ctx.canvas.undoAgentCall(canvasMeta.id, 'new-file')).toBe('undone')
  expect((await update('replace-video', [{ path: videoPath, nodeId }])).isError).toBe(false)
  expect(snapshot().edges).toEqual(before.edges)
  expect(snapshot().nodes).toHaveLength(before.nodes.length)
  const current = snapshot().nodes.find(n => n.id === nodeId)?.data
  assert(current?.nodeType === 'local_upload' && current.media)
  expect(resolvedInputs).not.toContainEqual(expect.objectContaining({ mediaObjectId: current.media.mediaObjectId }))
  expect(await resolveNodeMediaInputs(ctx, snapshot(), videoTarget)).toEqual([
    { kind: 'video', role: 'reference', mediaObjectId: current.media.mediaObjectId },
  ])
  expect(ctx.canvas.undoAgentCall(canvasMeta.id, 'replace-video')).toBe('undone')
  expect(snapshot().nodes).toEqual(before.nodes)
  expect(ctx.canvas.redoAgentCall(canvasMeta.id, 'replace-video')).toBe('available')
  expect((await update('select-first', [{ nodeId, version: 1 }])).isError).toBe(false)
  expect(await resolveNodeMediaInputs(ctx, snapshot(), videoTarget)).toEqual(resolvedInputs)
  const cut = planCut(ctx, { canvasId: canvasMeta.id, scope: { kind: 'canvas', id: canvasMeta.id } })
  expect(cut.edl.clips).toMatchObject(resolvedInputs.map(({ mediaObjectId }) => ({ mediaId: mediaObjectId })))
  const exported = await executeModelToolFixture(ctx, {
    name: 'canvas_export_media', agent, callId: ToolCallId('export-selected-video'),
    arguments: { directory: 'selected', nodeIds: [nodeId] }, signal: new AbortController().signal,
  })
  expect(exported.isError).toBe(false)
  expect(await readFile(join(workspace, 'selected/01-render.mp4'))).toEqual(initialBytes)
  expect(ctx.canvas.undoAgentCall(canvasMeta.id, 'select-first')).toBe('undone')
  expect(snapshot().nodes.find(n => n.id === nodeId)?.data).toEqual(current)
})

it('rejects out-of-bounds paths, external symlinks, oversized files and unsupported formats with zero partial writes', async () => {
  const { ctx, agent, workspace, outside } = await createHost({ maxImportFileBytes: 2048 })
  const canvasMeta = ctx.canvas.create({ title: '安全边界测试' })
  ctx.canvas.bindSession(canvasMeta.id, agent.session.id)

  const smallPng = await sharp({ create: { width: 4, height: 4, channels: 3, background: 'red' } }).png().toBuffer()
  await writeFile(join(workspace, 'ok.png'), smallPng)
  await writeFile(join(outside, 'secret.png'), smallPng)
  await symlink(join(outside, 'secret.png'), join(workspace, 'escape-link.png'))
  await writeFile(join(workspace, 'too-big.mp4'), Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypmp42'), Buffer.alloc(4096, 1)]))
  await writeFile(join(workspace, 'script.py'), 'print("not media")')

  for (const [label, files, expectedCode] of [
    ['out-of-bounds', [{ path: 'ok.png' }, { path: '../outside/secret.png' }], 'HUA_MEDIA_SANDBOX_DENIED'],
    ['external-symlink', [{ path: 'escape-link.png' }], 'HUA_MEDIA_SANDBOX_DENIED'],
    ['oversized', [{ path: 'too-big.mp4' }], 'HUA_MEDIA_TOO_LARGE'],
    ['unsupported-format', [{ path: 'script.py' }], 'HUA_MEDIA_UNSUPPORTED_TYPE'],
  ] as const) {
    const res = await executeModelToolFixture(ctx, {
      name: 'canvas_import_media',
      agent,
      callId: ToolCallId(`reject-${label}`),
      arguments: { files },
      signal: new AbortController().signal,
    })
    expect(res.isError).toBe(true)
    if (res.isError) {
      expect(res.error.info?.code).toBe(expectedCode)
    }
    expect(ctx.canvas.read(canvasMeta.id).nodes).toEqual([])
  }
})

it('reports streaming progress and leaves zero temp files or canvas nodes when cancelled mid-import', async () => {
  const { ctx, agent, huaHome, workspace } = await createHost({ ioChunkBytes: 4096 })
  const canvasMeta = ctx.canvas.create({ title: '取消导入测试' })
  ctx.canvas.bindSession(canvasMeta.id, agent.session.id)

  const largeMp4 = join(workspace, 'long-render.mp4')
  await writeFile(largeMp4, Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypmp42'), Buffer.alloc(64 * 1024, 9)]))

  const controller = new AbortController()
  const progressLines: string[] = []
  const unsubscribe = ctx.jobs.events.subscribe({ owner: agent.session.id }, event => {
    if (event.type === 'progress' && event.job.progress) {
      progressLines.push(event.job.progress)
      if (progressLines.length >= 2 && !controller.signal.aborted) {
        controller.abort()
      }
    }
  })
  onTestFinished(unsubscribe)

  const res = await executeModelToolFixture(ctx, {
    name: 'canvas_import_media',
    agent,
    callId: ToolCallId('cancel-mid-import'),
    arguments: { files: [{ path: 'long-render.mp4' }] },
    signal: controller.signal,
  })

  expect(res.isError).toBe(true)
  expect(progressLines.length).toBeGreaterThanOrEqual(2)
  expect(ctx.canvas.read(canvasMeta.id).nodes).toEqual([])

  const tempImportsDir = join(huaHome, 'tmp', 'media-imports')
  const leftovers = await readdir(tempImportsDir).catch(() => [])
  expect(leftovers).toEqual([])
})

it('tells the model the import was cancelled when the job is killed from the job list', async () => {
  const { ctx, agent, workspace } = await createHost({ ioChunkBytes: 4096 })
  const canvasMeta = ctx.canvas.create({ title: '作业列表取消' })
  ctx.canvas.bindSession(canvasMeta.id, agent.session.id)
  await writeFile(join(workspace, 'long-render.mp4'), Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypmp42'), Buffer.alloc(64 * 1024, 9)]))

  let killed = false
  onTestFinished(ctx.jobs.events.subscribe({ owner: agent.session.id }, event => {
    if (event.type !== 'progress' || killed) return
    killed = true
    ctx.jobs.kill(event.job.id, agent.session.id, 'user stopped')
  }))

  const res = await executeModelToolFixture(ctx, {
    name: 'canvas_import_media',
    agent,
    callId: ToolCallId('kill-import-job'),
    arguments: { files: [{ path: 'long-render.mp4' }] },
    signal: new AbortController().signal,
  })

  expect(res.isError && res.error.info?.code).toBe('HUA_MEDIA_TRANSFER_CANCELLED')
  expect(JSON.stringify(res.content)).toContain('导入已取消')
  expect(ctx.jobs.list(agent.session.id)[0]?.status).toBe('killed')
  expect(ctx.canvas.read(canvasMeta.id).nodes).toEqual([])
})
