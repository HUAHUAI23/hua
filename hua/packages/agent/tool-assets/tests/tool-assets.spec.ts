import { Context } from '@deepseek-ai/cordis'
import {
  mountAgentLoopTestDependencies, mountAgentLoopTestHarness,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { createFakeDocuments } from '@hua/documents'
import type { CanvasNode } from '@hua/contracts'
import type { CanvasService } from '@hua/canvas'
import * as kit from '@hua/agent-kit'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId, newProjectId, newSlotItemId } from '@hua/ids'
import { MediaError, type ImageEditId, type MediaDerive, type MediaObject, type MediaStoreHost } from '@hua/media-store'
import { AssetError, createFakeStoryAssets, StoryAssetsController, type AssetScope } from '@hua/story-assets'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { CANVAS_MIGRATIONS, CanvasServiceController, CanvasYjsProviderService } from '@hua/canvas-yjs'
import { openTestDatabase } from '@hua/db'
import * as plugin from '../src/index.ts'

const sessionId = SessionId('asset-tools-session')
const callId = ToolCallId('asset-tools-call')

function mediaObject(mime: MediaObject['mime'] = 'image/png'): MediaObject {
  return {
    id: newMediaObjectId(), mime, sha256: 'a'.repeat(64), bytes: 100, width: null, height: null,
    fps: null, durationMs: null, hasAudio: null, purpose: 'upload', sourceKind: 'file', status: 'ready',
  }
}

async function setup(scope: AssetScope = { kind: 'canvas', id: newCanvasId() }, realCanvas = false) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(kit)
  const canvasId = scope.kind === 'canvas' ? scope.id : newCanvasId()
  const projectId = scope.kind === 'project' ? scope.id : undefined
  const canvas = {
    canvasForSession: vi.fn<CanvasService['canvasForSession']>(() => canvasId),
    get: vi.fn<CanvasService['get']>(() => ({
      id: canvasId, title: 'Test canvas', ...(projectId ? { projectId } : {}),
      sessionId, createdAt: 1, updatedAt: 1,
    })),
    manage: vi.fn(), create: vi.fn(), list: vi.fn(), read: vi.fn(), bindSession: vi.fn(), apply: vi.fn(),
    undo: vi.fn(), redo: vi.fn(), canUndoAgentCall: vi.fn(), undoAgentCall: vi.fn(), redoAgentCall: vi.fn(),
    fingerprint: vi.fn(), describeChanges: vi.fn(),
  } satisfies CanvasService
  const storyAssets = createFakeStoryAssets()
  const listMedia = vi.fn<MediaStoreHost['list']>(() => ({ items: [] }))
  const getMedia = vi.fn<MediaStoreHost['get']>()
  ctx.provide('mediaStore', {
    list: listMedia, removeFromLibrary: vi.fn(), get: getMedia, importFile: vi.fn(), importStream: vi.fn(), importUrl: vi.fn(), open: vi.fn(),
    ref: vi.fn(), unref: vi.fn(), restore: vi.fn(), urlFor: vi.fn(), registerOwnerKind: vi.fn(), pathFor: vi.fn(),
    registerOwnerScope: vi.fn(), projectAccess: vi.fn(),
  })
  ctx.provide('documents', createFakeDocuments())
  if (realCanvas) {
    const entry = openTestDatabase()
    entry.database.registerMigrations('canvas', CANVAS_MIGRATIONS)
    const provider = new CanvasYjsProviderService(entry.database, {
      snapshotUpdateThreshold: 50, snapshotIdleMs: 30_000, maxFrameBytes: 1_048_576, ackTimeoutMs: 30_000,
    })
    onTestFinished(() => {
      provider.dispose()
      entry.cleanup()
    })
    new CanvasServiceController(ctx, provider)
    const { id } = ctx.canvas.create({ title: '分镜' })
    ctx.canvas.bindSession(id, sessionId)
    scope = { kind: 'canvas', id }
  } else {
    ctx.provide('canvas', canvas)
  }
  ctx.provide('storyAssets', storyAssets)
  const registration = ctx.plugin(plugin)
  await registration
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(sessionId)
  const invoke = (name: string, args: object) => executeModelToolFixture(ctx, {
    name, agent, callId, arguments: args, signal: new AbortController().signal,
  })
  return { ctx, canvas, storyAssets, getMedia, listMedia, registration, agent, invoke, scope }
}

afterEach(() => vi.restoreAllMocks())

describe('story asset tools', () => {
  it('returns no asset matches without creating a canvas for reads', async () => {
    const { canvas, invoke } = await setup()
    vi.mocked(canvas.canvasForSession).mockReturnValue(undefined)
    expect(await invoke('asset_list', {})).toMatchObject({ isError: false, value: { assets: [] } })
    expect(await invoke('asset_list', { type: 'media' })).toMatchObject({ value: { media: [] } })
    expect(await invoke('list_reserved_refs', {})).toMatchObject({ isError: false, value: { refs: [] } })
    const detail = await invoke('asset_read', { ref: '@character_1' })
    expect(detail.isError).toBe(false)
    expect(detail.value).not.toHaveProperty('asset')
    expect(canvas.create).not.toHaveBeenCalled()
  })

  it('returns media IDs and a continuation without exposing story references or workspace IDs', async () => {
    const projectId = newProjectId()
    const { invoke, listMedia } = await setup({ kind: 'project', id: projectId })
    const mediaId = newMediaObjectId()
    listMedia.mockReturnValueOnce({
      items: [{ id: mediaId, revision: 0, title: 'Harbor.mp4', mime: 'video/mp4', source: 'upload', kind: 'video',
        width: 1920, height: 1080, durationMs: 2200, createdAt: 1, projectIds: [projectId], canvasIds: [] }],
      next: '1:' + mediaId,
    })
    const result = await invoke('asset_list', { type: 'media', source: 'upload' })
    expect(listMedia).toHaveBeenCalledWith({ projectId, source: 'upload', limit: 20 }, undefined)
    expect(result).toMatchObject({ isError: false, value: {
      media: [{ mediaId, title: 'Harbor.mp4', kind: 'video', source: 'upload' }], next: '1:' + mediaId,
    } })
    expect(result.value).not.toHaveProperty('assets')
    expect(JSON.stringify(result.value)).not.toContain(projectId)
    expect(JSON.stringify(result.content)).toContain(mediaId)
  })

  it('resolves the same role name in the session workspace before any canvas exists', async () => {
    const { ctx, canvas, storyAssets, invoke, listMedia } = await setup()
    canvas.canvasForSession.mockReturnValue(undefined)
    const seaside = newProjectId()
    const snowfield = newProjectId()
    const roles = [[seaside, '守塔人'], [snowfield, '列车长']] as const
    for (const [id, description] of roles) {
      storyAssets.upsert({ kind: 'project', id }, { type: 'character', name: '林岚', description }, { author: 'person' })
    }
    for (const [id, description] of roles) {
      ctx.canvas.projectForSession = () => id
      expect(await invoke('asset_list', { type: 'media', mediaKind: 'movie', source: 'generated', search: '港口' }))
        .toMatchObject({ isError: false, value: { media: [] } })
      expect(listMedia).toHaveBeenLastCalledWith({
        projectId: id, kind: 'movie', source: 'generated', search: '港口', limit: 20,
      }, undefined)
      expect(await invoke('asset_read', { ref: '@林岚' })).toMatchObject({ value: { asset: { description } } })
      expect(await invoke('asset_list', {})).toMatchObject({ value: { assets: [{ description }] } })
    }
    expect(canvas.create).not.toHaveBeenCalled()
  })

  it('registers read and draft metadata and resolves the project scope for the Session canvas', async () => {
    const scope: AssetScope = { kind: 'project', id: newProjectId() }
    const { ctx, canvas, scope: actualScope, registration, agent, invoke } = await setup(scope)
    expect(ctx.huaTools.get('asset_list', agent)).toMatchObject({ sideEffect: 'read', kind: 'instant' })
    expect(ctx.huaTools.get('asset_read', agent)).toMatchObject({ sideEffect: 'read', kind: 'instant' })
    expect(ctx.huaTools.get('update_asset', agent)).toMatchObject({ sideEffect: 'draft', kind: 'instant' })
    expect(ctx.huaTools.get('asset_attach_image', agent)).toMatchObject({ sideEffect: 'draft', kind: 'instant' })
    await invoke('asset_list', {})
    expect(canvas.get).toHaveBeenCalledWith(canvas.canvasForSession(sessionId))
    expect(actualScope).toEqual(scope)
    await registration.dispose()
    expect(ctx.tools.get('asset_list', agent)).toBeUndefined()
  })

  it('copies an asset from another workspace and never merges a same-name asset', async () => {
    const scope: AssetScope = { kind: 'project', id: newProjectId() }
    const { ctx, agent, storyAssets, invoke } = await setup(scope)
    const person = { author: 'person' } as const
    const other = { kind: 'project', id: newProjectId() } as const
    ctx.canvas.workspaces = () => [scope, other].map(({ id }) => ({ projectId: id, title: '片子', path: `/${id}`, sessionIds: [] }))
    const source = storyAssets.upsert(other, { type: 'character', name: '阿林', description: '船夫' }, person)
    storyAssets.addImage(source.defaultVariantId, newMediaObjectId())
    storyAssets.changeVoice(source.id, newMediaObjectId(), 'bind')

    expect(await invoke('asset_list', {})).toMatchObject({ value: { assets: [] } })
    expect(await invoke('asset_list', { workspaceId: other.id })).toMatchObject({ value: { assets: [{ ref: '@阿林', description: '船夫' }] } })
    const args = { workspaceId: other.id, ref: '@阿林' }
    expect(await invoke('copy_asset', args)).toMatchObject({ isError: false, value: { name: '阿林', summary: '已复制角色 @阿林。' } })
    const [copy] = storyAssets.list(scope)
    expect(copy).toMatchObject({ description: '船夫', origin: { author: 'agent', sessionId: agent.id } })
    const detail = storyAssets.get(copy!.id)
    expect([detail.images.length, detail.voices.length]).toEqual([1, 1])

    const conflict = await invoke('copy_asset', args)
    expect(conflict).toMatchObject({ isError: true, error: { info: { code: 'HUA_ASSET_CONFLICT' } } })
    expect(JSON.stringify(conflict.content)).toContain('先问用户是否仍要复制')
    expect(await invoke('copy_asset', { ...args, name: '船夫阿林' })).toMatchObject({ isError: false, value: { name: '船夫阿林' } })
    const twin = await invoke('create_asset', { type: 'character', name: '阿林', description: '送信人' })
    expect(JSON.stringify(twin.content)).toContain('先问用户是不是同一个')
    expect(storyAssets.get(copy!.id).description).toBe('船夫')

    expect(await invoke('copy_asset', { ...args, workspaceId: scope.id })).toMatchObject({ isError: true, error: { info: { code: 'HUA_ASSET_INVALID_INPUT' } } })
    for (const [tool, input] of [['copy_asset', { ...args, workspaceId: newProjectId() }], ['asset_list', { workspaceId: 'x' }]] as const) {
      expect(await invoke(tool, input)).toMatchObject({ isError: true, error: { info: { code: 'HUA_ASSET_WORKSPACE_NOT_FOUND' } } })
    }
    expect(storyAssets.list(other)).toHaveLength(1)
  })

  it('separates create-only writes from partial updates and explicit image selection', async () => {
    const { ctx, agent, storyAssets, scope, invoke } = await setup()
    expect(ctx.huaTools.get('asset_upsert', agent)).toBeUndefined()
    const input = { type: 'character', name: '林花', description: '蓝衣' }
    expect(await invoke('create_asset', input)).toMatchObject({ isError: false })
    expect(await invoke('create_asset', { ...input, description: '红衣' })).toMatchObject({ isError: true })
    const [asset] = storyAssets.list(scope)
    const ref = asset!.refKey
    await invoke('update_asset', { ref, name: '林雪' })
    expect(storyAssets.get(asset!.id)).toMatchObject({ name: '林雪', description: '蓝衣' })
    const first = storyAssets.addImage(asset!.defaultVariantId, newMediaObjectId())
    const next = storyAssets.addImage(asset!.defaultVariantId, newMediaObjectId())
    expect(await invoke('adopt_asset_image', { ref: next.refKey })).toMatchObject({ isError: false })
    expect(storyAssets.get(asset!.id).images.map(image => image.isPrimary)).toEqual([false, true])
    expect(await invoke('remove_asset_image', { ref: first.refKey })).toMatchObject({ isError: false })
    expect(storyAssets.get(asset!.id).images.map(image => image.id)).toEqual([next.id])
    expect(await invoke('remove_asset_image', { ref })).toMatchObject({ isError: true })
  })

  it('returns preview clips and removes their bindings by scoped asset reference', async () => {
    const { storyAssets, scope, invoke } = await setup()
    const { id, refKey: ref } = storyAssets.upsert(scope, { type: 'prop', name: '灯' }, { author: 'person' })
    const mediaId = newMediaObjectId()
    expect(await invoke('asset_video', { action: 'bind', ref, mediaId })).toMatchObject({ isError: false })
    expect(JSON.stringify(await invoke('asset_read', { ref }))).toContain('预览视频 ' + mediaId)
    await invoke('asset_video', { action: 'remove', ref, mediaId })
    expect(storyAssets.get(id).videos).toEqual([])
  })

  it('binds and selects character audio by scoped reference', async () => {
    const { storyAssets, scope, invoke } = await setup()
    const { id, refKey: ref } = storyAssets.upsert(scope, { type: 'character', name: 'Lin' }, { author: 'person' })
    const primary = newMediaObjectId()
    for (const mediaId of [newMediaObjectId(), primary, primary]) {
      expect(await invoke('asset_voice', { action: 'bind', ref, mediaId })).toMatchObject({ isError: false })
    }
    await invoke('asset_voice', { action: 'primary', ref, mediaId: primary })
    expect(storyAssets.get(id).voices).toHaveLength(2)
    expect(JSON.stringify(await invoke('asset_read', { ref }))).toContain('主声音 ' + primary)
  })

  it('invalidates deletion when a node consumes the selected output or character voice', async () => {
    const { scope, canvas, invoke, storyAssets } = await setup()
    const voiceMediaId = newMediaObjectId()
    const asset = storyAssets.upsert(scope, { name: '林花', type: 'character', voiceMediaId }, { author: 'person' })
    const image = storyAssets.addImage(asset.defaultVariantId, newMediaObjectId())
    const taskId = newGenTaskId()
    const source = newNodeId()
    const consumer = newNodeId()
    const audio = newNodeId()
    const versions = [
      { taskId, mediaIds: [newMediaObjectId(), image.mediaId] },
      { taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] },
    ]
    const preview = async (confirmation?: string) => {
      const result = await invoke('delete_asset', { ref: asset.refKey, ...(confirmation && { confirmation }) })
      expect(result.value).toMatchObject({ deleted: false })
      return result.value as { confirmation: string; references: string[] }
    }
    const base = { createdBy: 'person', frame: { position: { x: 0, y: 0 } } } as const
    const data = { prompt: '', params: {}, mediaView: { versions: [] } }
    const slot = () => ({ id: newSlotItemId(), order: 0, required: true })
    const nodes: CanvasNode[] = [
      { ...base, id: source, data: { ...data, nodeType: 'image_generation', title: '原图', mediaSlots: {}, mediaView: { versions } } },
      { ...base, id: consumer, data: { ...data, nodeType: 'image_generation', title: '下游',
        mediaSlots: { inputImages: [{ ...slot(), source: { type: 'node_output', nodeId: source } }] } } },
    ]
    canvas.read.mockReturnValue({ id: scope.id, nodes, edges: [], seq: 1 })
    const initial = await preview()
    expect(initial.references).toEqual([expect.stringContaining(source)])
    nodes[0] = { ...base, id: source, data: { ...data, nodeType: 'image_generation', title: '原图',
      mediaSlots: {}, mediaView: { versions, selected: { taskId, index: 1 } } } }
    const selected = await preview(initial.confirmation)
    expect(selected.references).toEqual([expect.stringContaining(source), expect.stringContaining(consumer)])
    nodes.push({ ...base, id: audio, data: { ...data, nodeType: 'video_generation', title: '对白',
      mediaSlots: { referenceAudios: [{ ...slot(), source: { type: 'media_object', mediaObjectId: voiceMediaId } }] } } })
    const voiced = await preview(selected.confirmation)
    expect(voiced.references).toContainEqual(expect.stringContaining(audio))
    expect(storyAssets.list(scope)).toHaveLength(1)
  })

  it('previews project shots and nodes again if references change before deletion', async () => {
    const { ctx, scope, canvas, invoke, storyAssets } = await setup({ kind: 'project', id: newProjectId() })
    const asset = storyAssets.upsert(scope, { name: '林花', type: 'character' }, { author: 'person' })
    const ref = asset.refKey
    ctx.documents.create(scope, {
      kind: 'storyboard', title: '渡口', author: 'person',
      content: '#shot 1 [sh_aaaa]\nduration: 4s\n---\n@林花 抬头',
    })
    const id = newCanvasId()
    canvas.list.mockReturnValue([{ ...canvas.get(id), id }])
    canvas.read.mockReturnValue({ id, nodes: [], edges: [], seq: 0 })
    const preview = await invoke('delete_asset', { ref })
    expect(preview.value).toMatchObject({ deleted: false, references: [expect.stringContaining('第1镜')] })
    const nodeId = newNodeId()
    canvas.read.mockReturnValue({ id, seq: 1, edges: [], nodes: [{
      id: nodeId, createdBy: 'person', frame: { position: { x: 0, y: 0 } },
      data: { nodeType: 'text', title: '对白', text: '@' + ref },
    }] })
    const confirm = (value: unknown) => invoke('delete_asset', { ref, confirmation: (value as { confirmation: string }).confirmation })
    const changed = await confirm(preview.value)
    expect(changed.value).toMatchObject({ deleted: false, references: [expect.any(String), expect.stringContaining(nodeId)] })
    expect(storyAssets.list(scope)).toHaveLength(1)
    expect((await confirm(changed.value)).value).toMatchObject({ deleted: true })
    expect(storyAssets.list(scope)).toEqual([])
  })

  it('lists assets and reads a matching detail using the service reference index', async () => {
    const { storyAssets, scope, invoke } = await setup()
    const created = storyAssets.upsert(scope, { type: 'character', name: '林花', description: '穿蓝色外套' }, { author: 'person' })
    const listed = await invoke('asset_list', { type: 'character' })
    expect(listed).toMatchObject({ isError: false, value: { assets: [{ ref: '@林花', name: '林花' }] } })
    expect(listed.content).toEqual([{ type: 'text', text: `1 个故事资产：@林花` }])

    const base = storyAssets.get(created.id).variants.find(variant => variant.stateKey === 'base')
    if (!base) throw new Error('Missing default state')
    const read = await invoke('asset_read', { ref: '@林花' })
    expect(read).toMatchObject({
      isError: false,
      value: { asset: { ref: '@林花', name: '林花', variants: [{ ref: base.refKey, stateKey: 'base' }] } },
    })
    expect(storyAssets.resolveRef(scope, created.refKey)).toMatchObject({ kind: 'asset', assetId: created.id })
  })

  it('renders only the requested asset, state or image in model content', async () => {
    const { storyAssets, scope, invoke } = await setup()
    const asset = storyAssets.upsert(scope, {
      type: 'character', name: '林花', description: '穿蓝色外套',
      variants: [{ stateKey: 'rain', title: '雨天' }],
    }, { author: 'person' })
    const [base, rain] = storyAssets.get(asset.id).variants
    if (!base || !rain) throw new Error('Missing test states')
    const front = storyAssets.addImage(rain.id, newMediaObjectId(), { caption: '撑伞正面' })
    const side = storyAssets.addImage(rain.id, newMediaObjectId(), { caption: '侧面' })
    const header = `@林花（character）穿蓝色外套`
    const baseLine = `状态 ${base.refKey} 默认（base）`
    const rainLine = `状态 ${rain.refKey} 雨天（rain）`
    const frontLine = `主图 ${front.refKey} ${rain.refKey} ${front.mediaId} 撑伞正面`
    const sideLine = `图片 ${side.refKey} ${rain.refKey} ${side.mediaId} 侧面`
    for (const [ref, lines] of [
      [asset.refKey, [header, baseLine, rainLine, frontLine, sideLine]],
      [rain.refKey, [header, rainLine, frontLine, sideLine]],
      [side.refKey, [header, rainLine, sideLine]],
    ] as const) {
      const result = await invoke('asset_read', { ref })
      expect(result.content).toEqual([{ type: 'text', text: lines.join('\n') }])
    }
  })

  it.each(['base', 'rain'])('matches Remote edits and primary selection for the %s state', async stateKey => {
    const { ctx, storyAssets, scope, invoke, getMedia } = await setup()
    const original = mediaObject()
    const annotated = mediaObject()
    const collage = vi.fn<MediaDerive['collage']>()
    ctx.provide('mediaDerive', {
      probe: vi.fn(), derive: vi.fn(), get: vi.fn(), collage,
      editImage: vi.fn(), recordImageEdit: vi.fn(), derivedFrom: vi.fn(),
      imageLineage(outputMediaId) {
        if (outputMediaId !== annotated.id) return undefined
        return {
          id: '019b76da-a800-7000-8000-000000000001' as ImageEditId,
          outputMediaId, sourceMediaIds: [original.id], kind: 'annotate', params: {}, createdAt: 1,
        }
      },
    } satisfies MediaDerive)
    const remote = new StoryAssetsController(ctx, createFakeStoryAssets())
    const input = { type: 'scene', name: '旧车站', description: '老式站台' } as const
    const seed = { ...input, name: '车站', variants: [{ stateKey: 'rain', title: '雨天' }] }
    const uiSeed = remote.upsert(scope, seed)
    const toolSeed = storyAssets.upsert(scope, seed, { author: 'person' })
    const uiResult = remote.upsert(scope, { ...input, id: uiSeed.id })
    const write = await invoke('update_asset', { name: input.name, description: input.description, ref: toolSeed.refKey })
    expect(write.value).toMatchObject({ ref: uiResult.refKey, name: uiResult.name, type: uiResult.type })
    expect(write.meta).toEqual({
      schema: 'hua.asset.changed.v1', version: 1, action: 'upsert',
      ref: uiResult.refKey, name: uiResult.name, type: uiResult.type,
    })

    const state = remote.get(uiResult.id).variants.find(variant => variant.stateKey === stateKey)
    if (!state) throw new Error('Missing Remote state')
    const ref = stateKey === 'base' ? toolSeed.refKey : state.refKey
    for (const [media, caption, isPrimary] of [[annotated, '站台标注', false], [original, '站台原图', true]] as const) {
      getMedia.mockReturnValueOnce(media)
      const request = { mediaId: media.id, caption, isPrimary }
      const uiImage = remote.addImage(state.id, request)
      const attachment = await invoke('asset_attach_image', { ref, ...request })
      const binding = { ref: uiImage.refKey, assetRef: uiResult.refKey, mediaId: media.id }
      expect(attachment.value).toMatchObject(binding)
      expect(attachment.meta).toEqual({ schema: 'hua.asset.changed.v1', version: 1, action: 'attach_image', ...binding })
    }

    const ui = remote.get(uiResult.id)
    expect(ui.images.map(image => image.isPrimary)).toEqual([false, true])
    expect(ui.images.map(image => image.annotated)).toEqual([true, undefined])
    const read = await invoke('asset_read', { ref: toolSeed.refKey })
    expect(read.value).toMatchObject({
      asset: {
        ref: '@旧车站', name: ui.name, type: ui.type, description: ui.description,
        variants: ui.variants.map(variant => ({ ref: variant.refKey, stateKey: variant.stateKey, title: variant.title })),
        images: ui.images.map(image => ({
          ref: image.refKey, variantRef: state.refKey, mediaId: image.mediaId,
          caption: image.caption, isPrimary: image.isPrimary,
        })),
      },
    })
    expect(collage).not.toHaveBeenCalled()
  })

  it.each([
    ['asset_read', { ref: 'missing_asset' }],
    ['update_asset', { ref: 'missing_asset', name: '钥匙' }],
    ['asset_attach_image', { ref: 'missing_asset', mediaId: newMediaObjectId() }],
  ])('returns corrective guidance for stale %s references', async (name, args) => {
    const { invoke } = await setup()
    const result = await invoke(name, args)
    expect(result).toMatchObject({
      isError: true,
      error: { info: { code: 'HUA_ASSET_REF_NOT_FOUND' } },
    })
    expect(JSON.stringify(result)).toContain('asset_list')
  })

  it('rejects explicit empty and wrong-kind write references without modifying assets', async () => {
    const { storyAssets, scope, invoke } = await setup()
    const item = storyAssets.upsert(scope, { type: 'character', name: '林花' }, { author: 'person' })
    const image = storyAssets.addImage(item.defaultVariantId, newMediaObjectId())
    const before = storyAssets.get(item.id)
    const [state] = before.variants
    if (!state) throw new Error('Missing default state')
    const update = { name: '新名字' }
    for (const [tool, args, code] of [
      ['update_asset', { ...update, ref: '' }, 'HUA_ASSET_REF_NOT_FOUND'],
      ['update_asset', { ...update, ref: state.refKey }, 'HUA_ASSET_REF_INVALID'],
      ['update_asset', { ...update, ref: image.refKey }, 'HUA_ASSET_REF_INVALID'],
      ['asset_attach_image', { ref: image.refKey, mediaId: newMediaObjectId(), isPrimary: true }, 'HUA_ASSET_REF_INVALID'],
    ] as const) {
      const result = await invoke(tool, args)
      expect(result).toMatchObject({ isError: true, error: { info: { name: 'AssetToolError', code } } })
      expect(JSON.stringify(result.content)).toContain('asset_list')
      expect(storyAssets.list(scope)).toEqual([item])
      expect(storyAssets.get(item.id)).toEqual(before)
    }
  })

  it('preserves the current primary and bindings when media is invalid or unavailable', async () => {
    const { storyAssets, scope, invoke, getMedia } = await setup()
    const item = storyAssets.upsert(scope, { type: 'prop', name: '钥匙' }, { author: 'person' })
    storyAssets.addImage(item.defaultVariantId, newMediaObjectId(), { isPrimary: true })
    const before = storyAssets.get(item.id)
    const addImage = vi.spyOn(storyAssets, 'addImage')
    const checkFailure = async (mediaId: string) => {
      const result = await invoke('asset_attach_image', { ref: item.refKey, mediaId, isPrimary: true })
      expect(result).toMatchObject({
        isError: true, error: { info: { name: 'AssetToolError', code: 'HUA_ASSET_MEDIA_INVALID' } },
      })
      expect(JSON.stringify(result.content)).toContain('re-import the image')
      expect(storyAssets.get(item.id)).toEqual(before)
    }

    await checkFailure('not-a-media-id')
    expect(getMedia).not.toHaveBeenCalled()
    await checkFailure(newMediaObjectId())
    for (const media of [mediaObject('audio/wav'), mediaObject('video/mp4'), { ...mediaObject(), status: 'trashed' } as const]) {
      getMedia.mockReturnValueOnce(media)
      await checkFailure(media.id)
      expect(getMedia).toHaveBeenLastCalledWith(media.id)
    }
    getMedia.mockImplementationOnce(() => { throw new MediaError('HUA_MEDIA_FILE_MISSING') })
    await checkFailure(newMediaObjectId())
    expect(addImage).not.toHaveBeenCalled()

    const image = mediaObject()
    getMedia.mockReturnValueOnce(image)
    addImage.mockImplementationOnce(() => { throw new AssetError('HUA_ASSET_MEDIA_INVALID') })
    await checkFailure(image.id)
    expect(addImage).toHaveBeenCalledOnce()
  })
})

it('uses Host variant keys, protects the default and refreshes deletion previews for the selected state only', async () => {
  const { ctx, storyAssets, canvas, scope, invoke } = await setup()
  const asset = storyAssets.upsert(scope, { name: '林花', type: 'character' }, { author: 'person' })
  const create = { ref: asset.refKey, stateKey: 'young', title: '少年' }
  const upsert = vi.spyOn(storyAssets, 'upsert')
  const created = await invoke('create_variant', create)
  expect(upsert.mock.calls[0]?.[2]).toEqual({ author: 'agent', sessionId, callId })
  expect(created.isError).toBe(false)
  const [base, young] = storyAssets.get(asset.id).variants
  if (!base || !young) throw new Error('Expected two states')
  const ref = young.refKey
  expect(created.value).toMatchObject({ ref })
  expect((await invoke('create_variant', { ...create, stateKey: ' young ', title: '重复' })).error?.info?.code).toBe('HUA_ASSET_CONFLICT')
  expect((await invoke('delete_variant', { ref: base.refKey })).isError).toBe(true)
  expect((await invoke('update_variant', { ref, title: '受伤' })).value).toEqual({ ref, stateKey: 'young', title: '受伤' })
  expect(upsert.mock.calls.at(-1)?.[2]).toEqual({ author: 'agent', sessionId, callId })
  expect(storyAssets.get(asset.id).variants[1]).toEqual({ ...young, title: '受伤' })
  const image = storyAssets.addImage(young.id, newMediaObjectId())
  canvas.read.mockReturnValue({ nodes: [] })
  const addDoc = (title: string, key: string) => ctx.documents.create(scope, {
    kind: 'storyboard', title, author: 'person', content: '@' + key,
  })
  addDoc('默认', base.refKey)
  addDoc('状态', ref)
  const preview = await invoke('delete_variant', { ref })
  expect(preview.value).toMatchObject({ deleted: false, references: [expect.stringContaining('状态')] })
  addDoc('配图', image.refKey)
  const confirm = (value: unknown) => invoke('delete_variant', { ref, confirmation: (value as { confirmation: string }).confirmation })
  const changed = await confirm(preview.value)
  expect(changed.value).toMatchObject({ deleted: false })
  expect(JSON.stringify(changed.value)).toContain('配图')
  expect((await confirm(changed.value)).value).toMatchObject({ deleted: true })
  expect(storyAssets.get(asset.id)).toMatchObject({ variants: [base], images: [] })
  storyAssets.upsert({ kind: 'canvas', id: newCanvasId() }, { type: 'prop', name: 'other' }, { author: 'person' })
  const reserved = await invoke('list_reserved_refs', {})
  expect(reserved.value).toEqual({ refs: storyAssets.reservedRefs(scope) })
  expect(storyAssets.reservedRefs(scope)).toEqual(expect.arrayContaining([ref, image.refKey]))
})

it('edits only the caption and reuses the Host prefilled node without a generation service', async () => {
  const { storyAssets, canvas, scope, invoke } = await setup()
  const asset = storyAssets.upsert(scope, {
    name: '林花', type: 'character', description: '蓝衣', variants: [{ stateKey: 'young', title: '少年' }],
  }, { author: 'person' })
  const young = storyAssets.get(asset.id).variants[1]!
  const primary = storyAssets.addImage(young.id, newMediaObjectId(), { isPrimary: true })
  const image = storyAssets.addImage(young.id, newMediaObjectId(), { isPrimary: false })
  const ref = image.refKey
  expect((await invoke('update_asset_image', { ref, caption: '侧面' })).value).toEqual({ ref, isPrimary: false })
  expect(storyAssets.get(asset.id).images).toEqual([primary, { ...image, caption: '侧面' }])
  await invoke('update_asset_image', { ref, caption: '' })
  expect(storyAssets.get(asset.id).images[1]?.caption).toBeNull()
  const nodeId = newNodeId()
  const canvasId = canvas.canvasForSession(sessionId)
  canvas.read.mockReturnValue({ nodes: [] })
  canvas.apply.mockReturnValue({ created: { 'asset-image-node': nodeId } })
  const prepare = () => invoke('prepare_asset_node', { ref: young.refKey })
  expect((await prepare()).value).toEqual({ canvasId, nodeId, created: true })
  const prompt = `@${young.refKey} 蓝衣`
  expect(canvas.apply.mock.calls[0]?.[1]).toMatchObject([{ op: 'add_node', node: { nodeType: 'image_generation', assetVariantId: young.id, prompt } }])
  canvas.read.mockReturnValue({ nodes: [{ id: nodeId, data: { nodeType: 'image_generation', assetVariantId: young.id, prompt, mediaView: { versions: [] } } }] })
  expect((await prepare()).value).toEqual({ canvasId, nodeId, created: false })
  expect(canvas.apply).toHaveBeenCalledTimes(1)
})

it.each(['少年', 'YOUNG'])('invalidates deletion confirmation when a shot selects a state by %s', async hint => {
  const { ctx, storyAssets, scope, canvas, invoke } = await setup()
  canvas.read.mockReturnValue({ nodes: [] })
  const asset = storyAssets.upsert(scope, {
    type: 'character', name: '林花', variants: [{ stateKey: 'young', title: '少年' }],
  }, { author: 'person' })
  const [base, young] = storyAssets.get(asset.id).variants
  if (!base || !young) throw new Error('Expected two states')
  storyAssets.addImage(base.id, newMediaObjectId())
  storyAssets.addImage(young.id, newMediaObjectId())
  const ref = young.refKey
  const content = '#shot 1 [sh_aaaa]\nduration: 4s\n---\n@' + asset.refKey + ' 抬头\n#shot 2 [sh_bbbb]\nduration: 4s\n---\n'
  const doc = ctx.documents.create(scope, { kind: 'storyboard', title: '渡口', author: 'person', content })
  const preview = await invoke('delete_variant', { ref })
  expect(preview.value).toMatchObject({ deleted: false, references: [] })
  const { confirmation } = preview.value as { confirmation: string }
  ctx.documents.save(doc.id, content + '@' + asset.refKey + ' ' + hint, { expectedVersion: doc.currentVersion, author: 'person' })
  const changed = await invoke('delete_variant', { ref, confirmation })
  expect(changed.value).toMatchObject({
    deleted: false,
    references: [expect.stringMatching(/第2镜 sh_bbbb$/)],
  })
  expect(changed.value).not.toMatchObject({ confirmation })
  expect(JSON.stringify(changed.value)).not.toContain('第1镜')
  expect(storyAssets.get(asset.id).variants).toContainEqual(expect.objectContaining(young))
})

it('在选中的其他会话画布读取保留引用并准备节点', async () => {
  const { ctx, agent, storyAssets, scope, invoke } = await setup(undefined, true)
  if (scope.kind !== 'canvas') throw new Error('Expected bound canvas')
  const { id } = ctx.canvas.create({ title: '其他会话' })
  ctx.canvas.bindSession(id, SessionId('other'))
  ctx.canvasSelection.select(ctx.canvas, agent.session, id, 'open')
  const selected = { kind: 'canvas', id } as const
  const asset = storyAssets.upsert(selected, { type: 'prop', name: '雨伞' }, { author: 'person' })
  expect((await invoke('list_reserved_refs', {})).value).toEqual({ refs: storyAssets.reservedRefs(selected) })
  expect((await invoke('prepare_asset_node', { ref: asset.refKey })).value).toMatchObject({ canvasId: id, created: true })
  expect(ctx.canvas.read(id).nodes).toHaveLength(1)
  expect(ctx.canvas.read(scope.id).nodes).toEqual([])
})

it('places prepared nodes beyond moved and resized shots with room for connectors', async () => {
  const { ctx, storyAssets, scope, invoke } = await setup(undefined, true)
  if (scope.kind !== 'canvas') throw new Error('Expected bound canvas')
  const asset = storyAssets.upsert(scope, { type: 'character', name: '林岚' }, { author: 'person' })
  for (const width of [280, 790]) {
    ctx.canvas.apply(scope.id, [{
      op: 'add_node', node: { nodeType: 'image_generation', title: '镜头', prompt: `@${asset.refKey} 在码头争吵` },
      frame: { position: { x: 420, y: 100 }, size: { width, height: 240 } },
    }], { author: 'person', clientId: 'artist' })
    expect((await invoke('prepare_asset_node', { ref: asset.refKey })).value).toMatchObject({ created: true })
    const created = ctx.canvas.read(scope.id).nodes.find(node => node.createdBy === 'agent')
    expect(created?.frame.position.x).toBeGreaterThanOrEqual(420 + width + 60)
    expect(ctx.canvas.undoAgentCall(scope.id, callId)).toBe('undone')
  }
})

it('prepares a separate node for an asset sharing the output of another look', async () => {
  const { storyAssets, canvas, scope, invoke } = await setup()
  const a = storyAssets.upsert(scope, { type: 'scene', name: '南岸' }, { author: 'person' })
  const b = storyAssets.upsert(scope, { type: 'scene', name: '北岸' }, { author: 'person' })
  const media = newMediaObjectId()
  const nodeId = newNodeId()
  const other = newNodeId()
  for (const asset of [a, b]) storyAssets.addImage(asset.defaultVariantId, media)
  storyAssets.setImageNode(a.defaultVariantId, nodeId, 'candidate')
  canvas.read.mockReturnValue({ nodes: [{ id: nodeId, data: {
    nodeType: 'image_generation', assetVariantId: a.defaultVariantId, mediaView: { versions: [{ mediaIds: [media] }] },
  } }] })
  canvas.apply.mockReturnValue({ created: { 'asset-image-node': other } })
  expect((await invoke('prepare_asset_node', { ref: b.refKey, resultPolicy: 'additional' })).value)
    .toMatchObject({ nodeId: other, created: true })
  expect(storyAssets.get(a.id).imageNodes).toEqual([{ nodeId, variantId: a.defaultVariantId, resultPolicy: 'candidate' }])
  expect(storyAssets.get(b.id).imageNodes).toEqual([{ nodeId: other, variantId: b.defaultVariantId, resultPolicy: 'additional' }])
})

it('records the agent call for undo and reuses the node without writing', async () => {
  const { ctx, storyAssets, scope, invoke } = await setup(undefined, true)
  if (scope.kind !== 'canvas') throw new Error('Expected bound canvas')
  const asset = storyAssets.upsert(scope, { type: 'prop', name: '伞' }, { author: 'person' })
  const apply = vi.spyOn(ctx.canvas, 'apply')
  const prepare = () => invoke('prepare_asset_node', { ref: asset.refKey })
  expect((await prepare()).value).toMatchObject({ created: true })
  expect(apply.mock.calls[0]?.[2]).toEqual({ author: 'agent', sessionId, callId })
  expect(ctx.canvas.read(scope.id).nodes).toMatchObject([{ createdBy: 'agent' }])
  expect((await prepare()).value).toMatchObject({ created: false })
  expect(apply).toHaveBeenCalledTimes(1)
  expect(ctx.canvas.undoAgentCall(scope.id, callId)).toBe('undone')
  expect(ctx.canvas.read(scope.id).nodes).toEqual([])
})
