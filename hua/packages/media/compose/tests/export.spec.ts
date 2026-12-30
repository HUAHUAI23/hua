import { Context } from '@deepseek-ai/cordis'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFakeCompose, type EditList } from '@hua/compose'
import { newCanvasId, newMediaObjectId, newNodeId, newProjectId } from '@hua/ids'
import { expect, it, onTestFinished } from 'vitest'
import {
  exportComposeMaterials,
  exportComposeMaterialsWithDialog,
  exportMovie,
  hasJianyingExtension,
  JIANYING_MATERIALS_NOTICE,
  type ComposeMaterialsManifest,
} from '../src/export.ts'

it('取消选择、中断或原件截短均保留目标，完整复制后重名加序号', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hua-export-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const source = join(dir, 'original')
  const target = join(dir, 'movie.mp4')
  await writeFile(source, 'movie')
  await writeFile(target, 'old')
  const choose = async () => target
  const { signal } = new AbortController()
  expect(await exportMovie(source, 5, signal, async () => '')).toEqual({ kind: 'cancelled' })
  await expect(exportMovie(source, 5, AbortSignal.abort(), choose)).rejects.toThrow('HUA_COMPOSE_EXPORT_FAILED')
  await expect(exportMovie(source, 6, signal, choose)).rejects.toThrow('HUA_COMPOSE_EXPORT_FAILED')
  expect(await readFile(target, 'utf8')).toBe('old')
  expect(await readdir(dir)).toHaveLength(2)
  const saved = await Promise.all([exportMovie(source, 5, signal, choose), exportMovie(source, 5, signal, choose)])
  expect(saved).toContainEqual({ kind: 'saved', fileName: 'movie (1).mp4' })
  expect(saved).toContainEqual({ kind: 'saved', fileName: 'movie (2).mp4' })
  expect(await readFile(join(dir, 'movie (2).mp4'), 'utf8')).toBe('movie')
  expect(await readFile(target, 'utf8')).toBe('old')
  expect(await readFile(join(dir, 'movie (1).mp4'), 'utf8')).toBe('movie')
  expect(await readFile(source, 'utf8')).toBe('movie')
})

it('导出剪辑素材包写出编号视频、配乐、SRT 与清单，非空目录自动新建子目录且不覆盖已有文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hua-compose-materials-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })

  const projectId = newProjectId()
  const canvasId = newCanvasId()
  const clip1Id = newMediaObjectId()
  const clip2Id = newMediaObjectId()
  const musicId = newMediaObjectId()
  const node1 = newNodeId()
  const node2 = newNodeId()
  await writeFile(join(dir, 'v1.mp4'), 'video-one')
  await writeFile(join(dir, 'v2.mp4'), 'video-two')
  await writeFile(join(dir, 'bgm.wav'), 'wave-audio')

  ctx.provide('compose', createFakeCompose({
    media(scope, mediaId) {
      if (scope !== projectId) return undefined
      if (mediaId === clip1Id || mediaId === clip2Id) return { kind: 'video', durationMs: 4000 }
      if (mediaId === musicId) return { kind: 'audio', durationMs: 5000 }
      return undefined
    },
  }))
  const files = new Map([
    [clip1Id, { id: clip1Id, status: 'ready', mime: 'video/mp4', bytes: 9, durationMs: 4000, width: 1920, height: 1080, fps: 30, path: join(dir, 'v1.mp4') }],
    [clip2Id, { id: clip2Id, status: 'ready', mime: 'video/mp4', bytes: 9, durationMs: 4000, width: 1920, height: 1080, fps: 30, path: join(dir, 'v2.mp4') }],
    [musicId, { id: musicId, status: 'ready', mime: 'audio/wav', bytes: 10, durationMs: 5000, width: null, height: null, fps: null, path: join(dir, 'bgm.wav') }],
  ])
  ctx.provide('mediaStore', {
    get: (id: typeof clip1Id) => files.get(id),
    pathFor: (id: typeof clip1Id) => files.get(id)?.path ?? '',
  })

  const edl: EditList = {
    version: 1,
    clips: [
      { mediaId: clip1Id, inMs: 0, outMs: 4000, audio: 'keep', dissolveMs: 0 },
      { mediaId: clip2Id, inMs: 200, outMs: 3800, audio: 'mute', dissolveMs: 0 },
    ],
    tracks: [{ mediaId: musicId, inMs: 0, outMs: 4000, atMs: 0, gain: 0.7 }],
    captions: [
      { startMs: 0, endMs: 1800, text: '灯塔窗前展开旧信' },
      { startMs: 2000, endMs: 3600, text: '浓雾深处亮起船灯' },
    ],
    output: { size: '1920x1080', fps: 30, format: 'mp4' },
  }
  const labels = new Map([
    [clip1Id, [{ title: '生成视频', nodeId: node1 }]],
    [clip2Id, [{ title: '生成视频', nodeId: node2 }]],
    [musicId, [{ title: '风雪配乐.wav' }]],
  ])
  const { signal } = new AbortController()
  const outDir = join(dir, 'bundle')
  const exported = await exportComposeMaterials(ctx, {
    projectId,
    edl,
    targetDir: outDir,
    signal,
    canvasId,
    canvasTitle: '第 2 集',
    labels,
  })
  expect(exported.jianyingExtensionConnected).toBe(false)
  expect(exported.notice).toBe(JIANYING_MATERIALS_NOTICE)
  expect(exported.items.map(item => [item.fileName, item.role, item.title])).toEqual([
    ['01-生成视频-1.mp4', 'clip', '生成视频 1'],
    ['02-生成视频-2.mp4', 'clip', '生成视频 2'],
    ['03-风雪配乐.wav', 'track', '风雪配乐.wav'],
  ])
  expect(await readFile(join(outDir, '01-生成视频-1.mp4'), 'utf8')).toBe('video-one')
  expect(await readFile(join(outDir, '02-生成视频-2.mp4'), 'utf8')).toBe('video-two')
  expect(await readFile(join(outDir, '03-风雪配乐.wav'), 'utf8')).toBe('wave-audio')
  const srt = await readFile(join(outDir, 'subtitles.srt'), 'utf8')
  expect(srt).toContain('00:00:00,000 --> 00:00:01,800\r\n灯塔窗前展开旧信')
  expect(srt).toContain('00:00:02,000 --> 00:00:03,600\r\n浓雾深处亮起船灯')
  const manifest = JSON.parse(await readFile(join(outDir, 'manifest.json'), 'utf8')) as ComposeMaterialsManifest
  expect(manifest.subtitleFile).toBe('subtitles.srt')
  expect(manifest.items.map(item => item.nodeId)).toEqual([node1, node2, undefined])

  const copies = [node1, node2].map((nodeId, index) => ({
    ...edl.clips[0]!, nodeId, title: '生成视频 ' + String(index + 1),
  }))
  const duplicateLabels = new Map([[clip1Id, [{ nodeId: node1, title: '生成视频' }, { nodeId: node2, title: '生成视频' }]]])
  for (const clips of [[copies[1]!], [copies[1]!, copies[0]!], [copies[1]!, copies[1]!]]) {
    const targetDir = join(dir, clips.map(clip => clip.nodeId).join('-'))
    await exportComposeMaterials(ctx, {
      projectId, edl: { ...edl, clips, tracks: [], captions: [] }, labels: duplicateLabels, targetDir, signal,
    })
    const saved = JSON.parse(await readFile(join(targetDir, 'manifest.json'), 'utf8')) as ComposeMaterialsManifest
    expect(saved.items).toMatchObject(clips.map(({ nodeId, title }, index) => ({
      nodeId, title, fileName: '0' + String(index + 1) + '-' + title.replace(' ', '-') + '.mp4',
    })))
  }
  const ambiguous = await exportComposeMaterials(ctx, {
    projectId, edl, labels: duplicateLabels, targetDir: join(dir, '未指明节点'), signal,
  })
  expect(ambiguous.items[0]).not.toHaveProperty('nodeId')

  const sharedDir = join(dir, '并发导出')
  const publish = () => exportComposeMaterials(ctx, { projectId, edl, targetDir: sharedDir, labels, signal })
  const publications = await Promise.allSettled([publish(), publish()])
  expect(publications.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect((await readdir(sharedDir)).sort()).toEqual((await readdir(outDir)).sort())
  expect(await readFile(join(sharedDir, '01-生成视频-1.mp4'), 'utf8')).toBe('video-one')

  const interruptedDir = join(dir, '截短原件')
  await writeFile(join(dir, 'v2.mp4'), 'short')
  await expect(exportComposeMaterials(ctx, { projectId, edl, targetDir: interruptedDir, labels, signal }))
    .rejects.toThrow('HUA_COMPOSE_EXPORT_FAILED')
  expect(await readdir(interruptedDir)).toEqual([])
  await writeFile(join(dir, 'v2.mp4'), 'video-two')

  // 直接导出到已有导出文件的目录拒绝覆盖；手动目录选择器选到非空目录时自动建不重名子目录。
  await expect(exportComposeMaterials(ctx, { projectId, edl, targetDir: outDir, signal })).rejects.toThrow('HUA_COMPOSE_EXPORT_FAILED')
  const dialogSaved = await exportComposeMaterialsWithDialog(
    ctx,
    { projectId, edl, signal, canvasId, canvasTitle: '第 2 集', labels },
    async () => outDir,
  )
  expect(dialogSaved.kind).toBe('saved')
  if (dialogSaved.kind === 'saved') {
    expect(dialogSaved.result.targetDir).toBe(join(outDir, '第 2 集-剪辑素材'))
    expect((await readdir(dialogSaved.result.targetDir)).sort()).toEqual([
      '01-生成视频-1.mp4',
      '02-生成视频-2.mp4',
      '03-风雪配乐.wav',
      'manifest.json',
      'subtitles.srt',
    ])
  }

  expect(hasJianyingExtension(ctx)).toBe(false)
  ;(ctx as { provide(name: string, value: object): void }).provide('mcpManager', {
    list: () => [{ name: 'jianying-drafts', status: { state: 'connected' } }],
  })
  expect(hasJianyingExtension(ctx)).toBe(true)
})

it('扩展服务使用别名时可从已注册的剪映工具识别接入状态', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const servers = [
    { name: 'edit', status: { state: 'connected' } },
    { name: 'editing', status: { state: 'connected' } },
    { name: 'jianying', status: { state: 'failed' } },
    { name: 'edit__video', status: { state: 'reconnecting' } },
  ]
  ;(ctx as { provide(name: string, value: object): void }).provide('mcpManager', { list: () => servers })
  const names = ['mcp__editing__list_projects', 'mcp__jianying__create_draft', 'mcp__edit__video__capcut_draft']
  ctx.provide('tools', { getAll: () => names.map(name => ({ name })) })
  expect(hasJianyingExtension(ctx)).toBe(false)
  names.push('mcp__editing__capcut_create_draft')
  expect(hasJianyingExtension(ctx)).toBe(true)
  for (const state of ['failed', 'reconnecting']) {
    servers[1]!.status.state = state
    servers[2]!.status.state = state
    expect(hasJianyingExtension(ctx)).toBe(false)
  }
  servers[2]!.status.state = 'connected'
  expect(hasJianyingExtension(ctx)).toBe(true)
})
