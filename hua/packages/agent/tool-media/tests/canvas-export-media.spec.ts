import { createFakeRestartGuard } from '@hua/restart-guard'
import { buffer } from 'node:stream/consumers'
import { mkdir, mkdtemp, open, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness, provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalAttachmentStore from '@deepseek-ai/dsh-attachment-local'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import { SessionId } from '@deepseek-ai/dsh-session'
import SessionProjections from '@deepseek-ai/dsh-session-projection'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as kit from '@hua/agent-kit'
import * as canvasYjs from '@hua/canvas-yjs'
import * as db from '@hua/db'
import * as documents from '@hua/documents'
import { newEdgeId, newGenTaskId, newNodeId } from '@hua/ids'
import * as media from '@hua/media-store'
import sharp from 'sharp'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as toolMedia from '../src/index.ts'

const disk = vi.hoisted(() => ({ hardLinks: true }))
vi.mock(import('node:fs/promises'), async load => {
  const actual = await load()
  return {
    ...actual,
    link: (from, to) => !disk.hardLinks && String(from).includes('.hua-export-')
      ? Promise.reject(Object.assign(new Error('operation not supported'), { code: 'ENOTSUP' }))
      : actual.link(from, to),
  }
})

async function createExportHost(options: {
  readonly sandboxMode?: 'read-only' | 'workspace-write'
  readonly config?: Partial<toolMedia.Config>
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'hua-export-media-'))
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
  if (!ctx.get('sessionProjections')) {
    await ctx.plugin(SessionProjections)
  }
  await ctx.plugin(SandboxPolicy, {
    mode: options.sandboxMode ?? 'workspace-write',
    workspaceRoot: workspace,
  })
  await ctx.plugin(LocalAttachmentStore, { dshHome: huaHome })
  await ctx.plugin(LocalJobRegistry)
  const detachController = ctx.jobs.attachController('export-test-controller')
  onTestFinished(detachController)
  await ctx.plugin(db)
  ctx.provide('ffmpeg', {
    resolve: () => ({ ffmpeg: '/ffmpeg', ffprobe: '/ffprobe', version: 'test' }),
    async probe() {
      return {
        format: { format_name: 'mp4', duration: '4.5' },
        streams: [{ codec_type: 'video', width: 1920, height: 1080, avg_frame_rate: '30/1' }, { codec_type: 'audio' }],
      }
    },
    run: vi.fn(async () => ''),
  })
  await ctx.plugin(media)
  await ctx.plugin(documents)
  await ctx.plugin(canvasYjs)
  await ctx.plugin(kit)
  await mountAgentLoopTestHarness(ctx)

  const { agent } = await ctx.agents.create({
    sessionId: SessionId('export-session'),
    agentOptions: { provider: 'mock', model: 'vision' },
    setup: async scoped => {
      await scoped.plugin(toolMedia, toolMedia.Config(options.config ?? {}))
    },
  })

  return { ctx, agent, root, huaHome, workspace, outside }
}

it('exports selected versions in storyboard/continuation order with manifest and isolated byte copies', async () => {
  const { ctx, agent, huaHome, workspace } = await createExportHost({ config: { ioChunkBytes: 4096 } })
  const canvasMeta = ctx.canvas.create({ title: '分镜成片画布' })
  ctx.canvas.bindSession(canvasMeta.id, agent.session.id)

  // Import two versions for Shot 1 (to test selected version override) and one version for Shot 2 + one reference image
  const v1OldBytes = Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypmp42'), Buffer.from('shot1-selected-v1-bytes')])
  const v1LatestBytes = Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypmp42'), Buffer.from('shot1-unselected-v2-bytes')])
  const shot2Bytes = Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypmp42'), Buffer.from('shot2-latest-bytes')])
  const imageBytes = await sharp({ create: { width: 640, height: 360, channels: 3, background: 'orange' } }).png().toBuffer()

  const staging = join(workspace, '.seed')
  await mkdir(staging, { recursive: true })
  await writeFile(join(staging, 's1-v1.mp4'), v1OldBytes)
  await writeFile(join(staging, 's1-v2.mp4'), v1LatestBytes)
  await writeFile(join(staging, 's2.mp4'), shot2Bytes)
  await writeFile(join(staging, 'ref.png'), imageBytes)

  const mediaS1V1 = await ctx.mediaStore.importFile(join(staging, 's1-v1.mp4'), { purpose: 'generation_output' })
  const mediaS1V2 = await ctx.mediaStore.importFile(join(staging, 's1-v2.mp4'), { purpose: 'generation_output' })
  const mediaS2 = await ctx.mediaStore.importFile(join(staging, 's2.mp4'), { purpose: 'generation_output' })
  const mediaImg = await ctx.mediaStore.importFile(join(staging, 'ref.png'), { purpose: 'upload' })
  await rm(staging, { recursive: true, force: true })

  // Create a storyboard document defining S01 -> S02 order, while placing S02 to the LEFT of S01 on canvas to prove storyboard order wins!
  const storyboard = ctx.documents.create(
    { kind: 'canvas', id: canvasMeta.id },
    {
      kind: 'storyboard',
      title: '第一集分镜',
      content: '# 分镜表\n\n### S01 破晓森林\n全景推进。\n\n### S02 溪流特写\n接续上镜。\n',
      author: 'person',
    },
  )
  expect(storyboard.kind).toBe('storyboard')

  const taskV1 = newGenTaskId()
  const taskV2 = newGenTaskId()
  const taskS2 = newGenTaskId()
  const nodeS1 = newNodeId()
  const nodeS2 = newNodeId()
  const nodeUpload = newNodeId()

  ctx.canvasYjs.transact(canvasMeta.id, { author: 'person', clientId: 'seed' }, [
    {
      kind: 'write_node',
      node: {
        id: nodeS2,
        createdBy: 'person',
        frame: { position: { x: 0, y: 0 } },
        data: {
          nodeType: 'video_generation',
          title: 'S02 溪流特写',
          prompt: '清澈溪流近景特写，水花飞溅',
          params: {},
          mediaSlots: {},
          mediaView: {
            versions: [{ taskId: taskS2, mediaIds: [mediaS2.id] }],
          },
        },
      },
    },
    {
      kind: 'write_node',
      node: {
        id: nodeS1,
        createdBy: 'person',
        frame: { position: { x: 800, y: 400 } },
        data: {
          nodeType: 'video_generation',
          title: 'S01 破晓森林',
          prompt: '清晨阳光穿透森林薄雾',
          params: {},
          mediaSlots: {},
          mediaView: {
            versions: [
              { taskId: taskV1, mediaIds: [mediaS1V1.id] },
              { taskId: taskV2, mediaIds: [mediaS1V2.id] },
            ],
            // Explicitly select version 1 instead of latest version 2
            selected: { taskId: taskV1, index: 0 },
          },
        },
      },
    },
    {
      kind: 'write_node',
      node: {
        id: nodeUpload,
        createdBy: 'agent',
        frame: { position: { x: 1200, y: 800 } },
        data: {
          nodeType: 'local_upload',
          title: '参考色板',
          media: {
            mediaObjectId: mediaImg.id,
            kind: 'image',
            mimeType: 'image/png',
            width: 640,
            height: 360,
          },
        },
      },
    },
    {
      kind: 'write_edge',
      edge: { id: newEdgeId(), kind: 'continuation', source: nodeS1, target: nodeS2 },
    },
  ])

  ;(ctx as { provide(name: string, value: object): void }).provide('mcpManager', {
    list: () => [{ name: 'jianying', status: { state: 'reconnecting' } }],
  })
  const tools = ctx.tools.getAll()
  const stale = vi.spyOn(ctx.tools, 'getAll').mockReturnValue([...tools, { ...tools[0]!, name: 'mcp__jianying__create_draft' }])
  const exportRes = await executeModelToolFixture(ctx, {
    name: 'canvas_export_media',
    agent,
    callId: ToolCallId('export-all'),
    arguments: { directory: 'deliverables/ep01' },
    signal: new AbortController().signal,
  })

  stale.mockRestore()
  expect(JSON.stringify(exportRes.content)).toContain('未接入剪映扩展')
  expect(JSON.stringify(exportRes.content)).toContain('使用手册')
  expect(exportRes.isError).toBe(false)
  if (exportRes.isError) throw new Error(exportRes.error.message)
  const value = exportRes.value as unknown as toolMedia.CanvasExportMediaResult
  expect(value.order).toBe('storyboard')
  expect(value.directory).toBe('deliverables/ep01')
  expect(value.totalItems).toBe(3)
  expect(value.items.map(item => item.fileName)).toEqual([
    '01-S01-破晓森林.mp4',
    '02-S02-溪流特写.mp4',
    '03-参考色板.png',
  ])

  // Verify no internal media-store paths are exposed anywhere in tool output, presentationMeta, or manifest.json
  const outDir = join(workspace, 'deliverables', 'ep01')
  const manifestRaw = await readFile(join(outDir, 'manifest.json'), 'utf8')
  expect(manifestRaw).not.toContain(huaHome)
  expect(JSON.stringify(exportRes.content)).not.toContain(huaHome)
  expect(JSON.stringify(exportRes.meta)).not.toContain(huaHome)

  const manifest = JSON.parse(manifestRaw) as toolMedia.CanvasMediaExportManifest
  expect(manifest.jianyingExtensionConnected).toBe(false)
  expect(value.jianyingExtensionConnected).toBe(false)
  expect(manifest.items).toHaveLength(3)
  expect(manifest.items[0]).toMatchObject({
    index: 1,
    fileName: '01-S01-破晓森林.mp4',
    nodeId: nodeS1,
    title: 'S01 破晓森林',
    durationMs: 4500,
    dimensions: { width: 1920, height: 1080 },
    prompt: '清晨阳光穿透森林薄雾',
  })
  expect(manifest.items[1]).toMatchObject({
    index: 2,
    fileName: '02-S02-溪流特写.mp4',
    nodeId: nodeS2,
    title: 'S02 溪流特写',
    durationMs: 4500,
    dimensions: { width: 1920, height: 1080 },
    prompt: '清澈溪流近景特写，水花飞溅',
  })
  expect(manifest.items[2]).toMatchObject({
    index: 3,
    fileName: '03-参考色板.png',
    nodeId: nodeUpload,
    title: '参考色板',
    durationMs: null,
    dimensions: { width: 640, height: 360 },
    prompt: null,
  })

  // Selected version v1 bytes were exported (NOT unselected v2!)
  const exportedShot1Path = join(outDir, '01-S01-破晓森林.mp4')
  expect(await readFile(exportedShot1Path)).toEqual(v1OldBytes)

  // Exported file is an independent copy (nlink === 1) — mutating it in place does NOT alter mediaStore original!
  expect((await stat(exportedShot1Path)).nlink).toBe(1)
  const mutateHandle = await open(exportedShot1Path, 'r+')
  try {
    await mutateHandle.write(Buffer.from('CORRUPTED_BY_EXTERNAL_TOOL'), 0)
  } finally {
    await mutateHandle.close()
  }
  const { stream: storeStream } = await ctx.mediaStore.open(mediaS1V1.id)
  expect(await buffer(storeStream)).toEqual(v1OldBytes)

  // Re-exporting to the same non-empty folder MUST refuse to overwrite existing files!
  const overwriteAttempt = await executeModelToolFixture(ctx, {
    name: 'canvas_export_media',
    agent,
    callId: ToolCallId('export-overwrite'),
    arguments: { directory: 'deliverables/ep01', nodeIds: [nodeS2] },
    signal: new AbortController().signal,
  })
  expect(overwriteAttempt.isError).toBe(true)
  if (overwriteAttempt.isError) {
    expect(overwriteAttempt.error.info?.code).toBe('HUA_MEDIA_EXPORT_EXISTS')
  }

  const captions = [
    { startMs: 7, endMs: 4500, text: '破晓\r\n\n森林' },
    { startMs: 4500, endMs: 8901, text: '溪流' },
  ]
  const exportShots = (directory: string, cues: typeof captions) => executeModelToolFixture(ctx, {
    name: 'canvas_export_media', agent, callId: ToolCallId(`shots-${directory}`),
    arguments: { directory, nodeIds: [nodeS2, nodeS1], kinds: ['video'], captions: cues },
    signal: new AbortController().signal,
  })
  const shots = await exportShots('shots', captions)
  if (shots.isError) throw new Error(shots.error.message)
  expect(shots.value).toMatchObject({
    subtitleFile: 'subtitles.srt', items: [{ nodeId: nodeS1 }, { nodeId: nodeS2 }],
  })
  expect(JSON.stringify(shots.content)).toContain('subtitles.srt')
  expect(JSON.parse(await readFile(join(workspace, 'shots/manifest.json'), 'utf8'))).toMatchObject({ subtitleFile: 'subtitles.srt' })
  expect(await readFile(join(workspace, 'shots/subtitles.srt'), 'utf8')).toBe(
    '1\r\n00:00:00,007 --> 00:00:04,500\r\n破晓\r\n森林\r\n\r\n2\r\n00:00:04,500 --> 00:00:08,901\r\n溪流\r\n\r\n',
  )
  await mkdir(join(workspace, 'occupied'))
  const existing = join(workspace, 'occupied/subtitles.srt')
  await writeFile(existing, '原字幕')
  expect(await exportShots('occupied', captions)).toMatchObject({ isError: true, error: { info: { code: 'HUA_MEDIA_EXPORT_EXISTS' } } })
  expect(await readFile(existing, 'utf8')).toBe('原字幕')
  expect(await readdir(join(workspace, 'occupied'))).toEqual(['subtitles.srt'])
  for (const [index, cues] of [[], captions.toReversed(), [{ startMs: 0, endMs: 100, text: ' ' }]].entries()) {
    expect(await exportShots(`invalid-${index}`, cues)).toMatchObject({ isError: true, error: { info: { code: 'HUA_MEDIA_INVALID_ARGS' } } })
  }

  // Exporting specific nodeIds to a fresh directory succeeds with 1-based sequential numbering
  const subsetRes = await executeModelToolFixture(ctx, {
    name: 'canvas_export_media',
    agent,
    callId: ToolCallId('export-subset'),
    arguments: { directory: 'deliverables/subset', nodeIds: [nodeS2] },
    signal: new AbortController().signal,
  })
  expect(subsetRes.isError).toBe(false)
  if (!subsetRes.isError) {
    const subsetValue = subsetRes.value as unknown as toolMedia.CanvasExportMediaResult
    expect(subsetValue.items.map(item => item.fileName)).toEqual(['01-S02-溪流特写.mp4'])
  }
})

it('orders plain canvas nodes by 2D canvas reading order when no storyboard metadata exists', async () => {
  const { ctx, agent, workspace } = await createExportHost()
  const canvasMeta = ctx.canvas.create({ title: '普通画布' })
  ctx.canvas.bindSession(canvasMeta.id, agent.session.id)

  const pngA = await sharp({ create: { width: 32, height: 32, channels: 3, background: 'cyan' } }).png().toBuffer()
  const pngB = await sharp({ create: { width: 48, height: 48, channels: 3, background: 'yellow' } }).png().toBuffer()
  await writeFile(join(workspace, 'a.png'), pngA)
  await writeFile(join(workspace, 'b.png'), pngB)
  const mediaA = await ctx.mediaStore.importFile(join(workspace, 'a.png'), { purpose: 'upload' })
  const mediaB = await ctx.mediaStore.importFile(join(workspace, 'b.png'), { purpose: 'upload' })

  const rightNode = newNodeId()
  const leftNode = newNodeId()
  ctx.canvasYjs.transact(canvasMeta.id, { author: 'person', clientId: 'seed' }, [
    {
      kind: 'write_node',
      node: {
        id: rightNode,
        createdBy: 'person',
        frame: { position: { x: 640, y: 100 } },
        data: {
          nodeType: 'local_upload',
          title: '右侧海报',
          media: { mediaObjectId: mediaB.id, kind: 'image', mimeType: 'image/png', width: 48, height: 48 },
        },
      },
    },
    {
      kind: 'write_node',
      node: {
        id: leftNode,
        createdBy: 'person',
        frame: { position: { x: 80, y: 100 } },
        data: {
          nodeType: 'local_upload',
          title: '左侧海报',
          media: { mediaObjectId: mediaA.id, kind: 'image', mimeType: 'image/png', width: 32, height: 32 },
        },
      },
    },
  ])

  const res = await executeModelToolFixture(ctx, {
    name: 'canvas_export_media',
    agent,
    callId: ToolCallId('export-canvas-order'),
    arguments: { directory: 'canvas-ordered' },
    signal: new AbortController().signal,
  })
  expect(res.isError).toBe(false)
  // 不支持硬链接的磁盘改用复制发布，仍不覆盖已有文件。
  disk.hardLinks = false
  onTestFinished(() => { disk.hardLinks = true })
  await mkdir(join(workspace, 'external-disk'))
  await writeFile(join(workspace, 'external-disk', '01-左侧海报.png'), 'original')
  const copied = await executeModelToolFixture(ctx, {
    name: 'canvas_export_media', agent, callId: ToolCallId('export-no-links'),
    arguments: { directory: 'external-disk' }, signal: new AbortController().signal,
  })
  expect(copied.isError).toBe(false)
  expect((await readdir(join(workspace, 'external-disk'))).sort()).toEqual(['01-左侧海报 (1).png', '01-左侧海报.png', '02-右侧海报.png', 'manifest.json'])
  expect(await readFile(join(workspace, 'external-disk', '01-左侧海报.png'), 'utf8')).toBe('original')
  expect(await readFile(join(workspace, 'external-disk', '01-左侧海报 (1).png'))).toEqual(pngA)
  if (!res.isError) {
    const val = res.value as unknown as toolMedia.CanvasExportMediaResult
    expect(val.order).toBe('canvas')
    expect(val.items.map(item => item.fileName)).toEqual([
      '01-左侧海报.png',
      '02-右侧海报.png',
    ])
  }
})

/** 建出绑定会话的画布和若干带视频的节点，节点按传入顺序写入。 */
async function seedVideoNodes(
  { ctx, agent, workspace }: Awaited<ReturnType<typeof createExportHost>>,
  nodes: ReadonlyArray<{ readonly title: string; readonly x: number; readonly y: number }>,
) {
  const canvas = ctx.canvas.create({ title: '导出顺序' })
  ctx.canvas.bindSession(canvas.id, agent.session.id)
  const ids = nodes.map(() => newNodeId())
  for (const [index, { title, x, y }] of nodes.entries()) {
    const file = join(workspace, `seed-${index}.mp4`)
    await writeFile(file, Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypmp42'), Buffer.from(title)]))
    const { id } = await ctx.mediaStore.importFile(file, { purpose: 'generation_output' })
    ctx.canvasYjs.transact(canvas.id, { author: 'person', clientId: 'seed' }, [{
      kind: 'write_node',
      node: {
        id: ids[index]!, createdBy: 'person', frame: { position: { x, y } },
        data: {
          nodeType: 'video_generation', title, prompt: title, params: {}, mediaSlots: {},
          mediaView: { versions: [{ taskId: newGenTaskId(), mediaIds: [id] }] },
        },
      },
    }])
  }
  const exportTo = async (directory: string) => {
    const result = await executeModelToolFixture(ctx, {
      name: 'canvas_export_media', agent, callId: ToolCallId(`export-${directory}`),
      arguments: { directory }, signal: new AbortController().signal,
    })
    if (result.isError) throw new Error(result.error.message)
    return JSON.parse(await readFile(join(workspace, directory, 'manifest.json'), 'utf8')) as toolMedia.CanvasMediaExportManifest
  }
  return { canvas, ids, exportTo }
}

it('follows the shot order of a structured storyboard regardless of node creation order', async () => {
  const host = await createExportHost()
  const { ctx } = host
  // 第 2 镜的节点最后创建，投影记录也最后写入。已删除镜头的节点排在分镜之后。
  const { canvas, ids, exportTo } = await seedVideoNodes(host, [
    { title: '已删除镜头', x: -400, y: 0 },
    { title: '画面1', x: 0, y: 0 },
    { title: '画面3', x: 800, y: 0 },
    { title: 'sh_zz9k1a', x: 400, y: 0 },
  ])
  const shot = (index: number, id: string) => `#shot ${index} [${id}]\n时长: 5\n---\n画面 ${id}\n`
  const storyboard = ctx.documents.create({ kind: 'canvas', id: canvas.id }, {
    kind: 'storyboard', title: '第一集分镜', author: 'person',
    content: [shot(1, 'sh_mm3b7c'), shot(2, 'sh_zz9k1a'), shot(3, 'sh_aa2d4e')].join('\n'),
  })
  ctx.huaDb.transaction(tx => {
    for (const [index, shotId] of ['sh_gone00', 'sh_mm3b7c', 'sh_aa2d4e', 'sh_zz9k1a'].entries()) {
      tx.run(
        'INSERT INTO canvas_plan_projections (canvas_id, projection_key, node_id, document_id, input_fingerprint) VALUES (?, ?, ?, ?, ?)',
        [canvas.id, JSON.stringify([`shot:${storyboard.id}:${shotId}`, `${shotId}-video`]), ids[index]!, storyboard.id, 'a'.repeat(64)],
      )
    }
  })

  const manifest = await exportTo('structured')
  expect(manifest.order).toBe('storyboard')
  expect(manifest.items.map(({ fileName, shotId }) => [fileName, shotId])).toEqual([
    ['01-S01-画面1.mp4', 'sh_mm3b7c'],
    ['02-S02-video.mp4', 'sh_zz9k1a'],
    ['03-S03-画面3.mp4', 'sh_aa2d4e'],
    ['04-已删除镜头.mp4', undefined],
  ])

  // 在文档中调换镜头后，导出跟随新的顺序。
  ctx.documents.save(storyboard.id, [shot(1, 'sh_aa2d4e'), shot(2, 'sh_mm3b7c'), shot(3, 'sh_zz9k1a')].join('\n'), {
    author: 'person', expectedVersion: storyboard.currentVersion,
  })
  expect((await exportTo('reordered')).items.map(item => item.shotId)).toEqual(['sh_aa2d4e', 'sh_mm3b7c', 'sh_zz9k1a', undefined])
})

it('groups nodes into rows before ordering them, and keeps continuations in sequence', async () => {
  const host = await createExportHost()
  const { canvas, ids: [low, middle, high], exportTo } = await seedVideoNodes(host, [
    { title: '下', x: 0, y: 60 },
    { title: '中', x: 100, y: 30 },
    { title: '上', x: 200, y: 0 },
  ])
  // 相邻两个节点的高度差都在同一行的容差内，首尾之差超出容差。
  const plain = await exportTo('rows')
  expect(plain.order).toBe('canvas')
  expect(plain.items.map(item => item.title)).toEqual(['中', '上', '下'])

  host.ctx.canvasYjs.transact(canvas.id, { author: 'person', clientId: 'seed' }, [
    { kind: 'write_edge', edge: { id: newEdgeId(), kind: 'continuation', source: low!, target: middle! } },
  ])
  const continued = await exportTo('continued')
  expect(continued.order).toBe('storyboard')
  expect(continued.items.map(item => item.nodeId)).toEqual([high, low, middle])
})

it('rejects read-only sandbox, out-of-bounds directories, and external symlinks on export', async () => {
  const { ctx, agent, workspace, outside } = await createExportHost({ sandboxMode: 'workspace-write' })
  const canvasMeta = ctx.canvas.create({ title: '导出边界测试' })
  ctx.canvas.bindSession(canvasMeta.id, agent.session.id)

  const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'purple' } }).png().toBuffer()
  const seedFile = join(workspace, 'seed.png')
  await writeFile(seedFile, png)
  const imported = await ctx.mediaStore.importFile(seedFile, { purpose: 'upload' })
  ctx.canvas.apply(canvasMeta.id, [{
    op: 'add_node',
    node: {
      nodeType: 'local_upload',
      title: '素材图',
      media: { mediaObjectId: imported.id, kind: 'image', mimeType: 'image/png', width: 16, height: 16 },
    },
  }], { author: 'person', clientId: 'ui' })

  await symlink(outside, join(workspace, 'outside-link'))

  for (const badDir of ['../outside/stolen', join(outside, 'stolen'), 'outside-link/stolen']) {
    const res = await executeModelToolFixture(ctx, {
      name: 'canvas_export_media',
      agent,
      callId: ToolCallId(`bad-${badDir}`),
      arguments: { directory: badDir },
      signal: new AbortController().signal,
    })
    expect(res.isError).toBe(true)
    if (res.isError) expect(res.error.info?.code).toBe('HUA_MEDIA_SANDBOX_DENIED')
  }
  expect(await readdir(outside)).toEqual([])

  // Read-only session cannot export files to disk
  const roHost = await createExportHost({ sandboxMode: 'read-only' })
  const roCanvas = roHost.ctx.canvas.create({ title: '只读会话画布' })
  roHost.ctx.canvas.bindSession(roCanvas.id, roHost.agent.session.id)
  const roSeed = join(roHost.workspace, 'ro.png')
  await writeFile(roSeed, png)
  const roMedia = await roHost.ctx.mediaStore.importFile(roSeed, { purpose: 'upload' })
  roHost.ctx.canvas.apply(roCanvas.id, [{
    op: 'add_node',
    node: {
      nodeType: 'local_upload',
      title: '只读素材',
      media: { mediaObjectId: roMedia.id, kind: 'image', mimeType: 'image/png', width: 16, height: 16 },
    },
  }], { author: 'person', clientId: 'ui' })

  const roRes = await executeModelToolFixture(roHost.ctx, {
    name: 'canvas_export_media',
    agent: roHost.agent,
    callId: ToolCallId('ro-export'),
    arguments: { directory: 'out' },
    signal: new AbortController().signal,
  })
  expect(roRes.isError).toBe(true)
  if (roRes.isError) expect(roRes.error.info?.code).toBe('HUA_MEDIA_SANDBOX_DENIED')
})

it('reports streaming progress and leaves zero partial or temporary files when cancelled mid-export', async () => {
  const { ctx, agent, workspace } = await createExportHost({ config: { ioChunkBytes: 4096 } })
  const canvasMeta = ctx.canvas.create({ title: '取消导出测试' })
  ctx.canvas.bindSession(canvasMeta.id, agent.session.id)

  const largeVideoPath = join(workspace, 'source-large.mp4')
  await writeFile(largeVideoPath, Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypmp42'), Buffer.alloc(64 * 1024, 5)]))
  const stored = await ctx.mediaStore.importFile(largeVideoPath, { purpose: 'generation_output' })

  ctx.canvas.apply(canvasMeta.id, [{
    op: 'add_node',
    node: {
      nodeType: 'local_upload',
      title: '长视频片段',
      media: { mediaObjectId: stored.id, kind: 'video', mimeType: 'video/mp4', width: 1920, height: 1080, durationMs: 4500 },
    },
  }], { author: 'person', clientId: 'ui' })

  const controller = new AbortController()
  ctx.provide('restartGuard', createFakeRestartGuard())
  let writing = false
  const progressLines: string[] = []
  const unsubscribe = ctx.jobs.events.subscribe({ owner: agent.session.id }, event => {
    if (event.type === 'progress' && event.job.progress) {
      writing ||= ctx.restartGuard.inspect().some(blocker => blocker.kind === 'transfer')
      progressLines.push(event.job.progress)
      if (progressLines.length >= 2 && !controller.signal.aborted) {
        controller.abort()
      }
    }
  })
  onTestFinished(unsubscribe)

  const res = await executeModelToolFixture(ctx, {
    name: 'canvas_export_media',
    agent,
    callId: ToolCallId('cancel-mid-export'),
    arguments: { directory: 'partial-check' },
    signal: controller.signal,
  })

  expect(res.isError).toBe(true)
  expect(writing).toBe(true)
  expect(ctx.restartGuard.inspect()).toEqual([])
  expect(progressLines.length).toBeGreaterThanOrEqual(2)
  const targetDir = join(workspace, 'partial-check')
  const entries = await readdir(targetDir).catch(() => [])
  expect(entries).toEqual([])
})
