/** Host unit tests for AssetActionsRemote: binary upload route, variant save rename preservation, and canvas image-node locate/create. */
import { dirname } from 'node:path'
import { ReadableStream as NodeStream } from 'node:stream/web'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { CanvasOp, CanvasService, CanvasSnapshot } from '@hua/canvas'
import { apply as applyCanvas, CanvasRemoteController, Config as CanvasConfig } from '@hua/canvas-yjs'
import { openTestDatabase } from '@hua/db'
import { apply as applyMedia, Config as MediaConfig } from '@hua/media-store'
import { TaskInitiatorSchema, type CanvasNode } from '@hua/contracts'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId, newProjectId, newSlotItemId, type CanvasId, type MediaObjectId, type NodeId } from '@hua/ids'
import type { ImportOptions, MediaObject, MediaStoreHost } from '@hua/media-store'
import { createFakeStoryAssets, newVariantId, type AssetScope } from '@hua/story-assets'
import {
  ASSET_IMAGE_UPLOAD_PATH,
  AssetActionsRemote,
  MAX_ASSET_IMAGE_UPLOAD_BYTES,
} from '../src/index.ts'

const TINY_PNG_BYTES = Uint8Array.from(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
)

function requestFrom(ctx: Context, id: string): RemoteInvocation {
  const signal = new AbortController().signal
  return {
    request: { namespace: 'assetActions', method: 'addMedia', args: {} }, service: 'assetActionsRemote', signal,
    peer: { id: id as PeerId, ctx, principal: { kind: 'owner' }, interactions: 'answer', signal, dispose: async () => {} },
    uplinkWindow: { maxBytes: 256, frameOverheadBytes: 54 },
    uplink: () => (async function* () {})(),
  }
}

function createHostFixture() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })

  const storyAssets = createFakeStoryAssets()
  const importedIds: MediaObjectId[] = []
  const importStreamSpy = vi.fn(async (
    stream: ReadableStream<Uint8Array>,
    options: ImportOptions & { mimeHint?: string },
  ) => {
    const reader = stream.getReader()
    let bytes = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
    }
    const id = newMediaObjectId()
    importedIds.push(id)
    return {
      id,
      sha256: 'a'.repeat(64),
      mime: options.mimeHint ?? 'image/png',
      bytes,
      width: 1,
      height: 1,
      fps: null,
      durationMs: null,
      hasAudio: null,
      purpose: options.purpose,
      sourceKind: 'stream',
      status: 'ready',
    } as MediaObject
  })
  const removeFromLibrary = vi.fn()
  const mediaStore = {
    removeFromLibrary,
    importStream: importStreamSpy,
  } as Pick<MediaStoreHost, 'importStream'> as MediaStoreHost

  const canvasId = newCanvasId()
  const nodes: CanvasNode[] = []
  const canvas = {
    list: () => [{ id: canvasId, title: '海边', createdAt: 1, updatedAt: 1 }],
    read: vi.fn((id: CanvasId) => {
      if (id !== canvasId) throw new Error('HUA_CANVAS_NOT_FOUND')
      const snapshot: CanvasSnapshot = { id: canvasId, seq: nodes.length, nodes: [...nodes], edges: [] }
      return snapshot
    }),
    apply: vi.fn((id: CanvasId, ops: readonly CanvasOp[]) => {
      if (id !== canvasId) throw new Error('HUA_CANVAS_NOT_FOUND')
      const created: Record<string, NodeId> = {}
      for (const op of ops) {
        if (op.op === 'add_node') {
          const nodeId = newNodeId()
          if (op.tempId) created[op.tempId] = nodeId
          if (op.node.nodeType === 'image_generation') {
            nodes.push({
              id: nodeId,
              createdBy: 'person',
              data: {
                ...op.node,
                prompt: op.node.prompt ?? '',
                params: op.node.params ?? {},
                mediaSlots: op.node.mediaSlots ?? {},
                mediaView: { versions: [] },
              },
              frame: op.frame ?? { position: { x: 0, y: 0 } },
            })
          }
        }
      }
      return { seq: nodes.length, created }
    }),
  } as Pick<CanvasService, 'read' | 'apply'> as CanvasService

  const registeredRoutes: Array<{
    readonly path: string
    readonly methods: readonly string[]
    readonly requestBody: string
    readonly fetch: (request: Request) => Promise<Response>
  }> = []
  const connection = {
    fetch: {
      register: vi.fn((route: (typeof registeredRoutes)[number]) => {
        registeredRoutes.push(route)
        return () => {
          const index = registeredRoutes.indexOf(route)
          if (index >= 0) registeredRoutes.splice(index, 1)
        }
      }),
    },
  }

  ctx.provide('remoteAccess', {} as never)
  ctx.provide('typert', {} as never)
  ctx.provide('typertGateway', {} as never)
  ctx.provide('storyAssets', storyAssets)
  ctx.provide('mediaStore', mediaStore)
  ctx.provide('canvas', canvas)
  ctx.provide('connection', connection as never)

  const service = new AssetActionsRemote(ctx.extend({ invocation: requestFrom(ctx, 'artist') }))
  return { ctx, service, removeFromLibrary, storyAssets, importStreamSpy, canvas, canvasId, nodes, importedIds, registeredRoutes }
}

describe('AssetActionsRemote (Host)', () => {
  it('rejects an edit without a connected peer', () => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    const assets = new AssetActionsRemote(ctx)
    expect(() => assets.addMedia({ canvasId: newCanvasId(), items: [{ id: newMediaObjectId(), title: 'Scene' }] }))
      .toThrow('HUA_ASSET_INVALID_INPUT')
  })

  it.each([1, 2])('undoes and redoes %i originals and their media references only for the adding peer', async count => {
    const entry = openTestDatabase()
    const ctx = Object.assign(new Context(), { huaDb: entry.database })
    onTestFinished(async () => {
      await ctx.fiber.dispose()
      vi.unstubAllEnvs()
      entry.cleanup()
    })
    vi.stubEnv('HUA_HOME', dirname(entry.path))
    await applyMedia(ctx, MediaConfig({}))
    const config = CanvasConfig({})
    applyCanvas(ctx, config)
    const invocation = requestFrom(ctx, 'artist')
    const artist = ctx.extend({ invocation })
    const assets = new AssetActionsRemote(artist)
    const history = new CanvasRemoteController(artist, config)
    const original = invocation.peer
    const other = requestFrom(ctx, 'other').peer
    const projectId = newProjectId()
    const source = newProjectId()
    const { id: canvasId } = ctx.canvas.create({ title: 'Target', projectId })
    const items: { id: MediaObjectId; title: string }[] = []
    for (let i = 0; i < count; i++) {
      const { id } = await ctx.mediaStore.importStream(NodeStream.from([Buffer.concat([TINY_PNG_BYTES, Buffer.of(i)])]), {
        purpose: 'upload', owner: { kind: 'library_upload', id: source, role: 'Shared.png' },
      })
      items.push({ id, title: 'Shared.png' })
    }
    const sessionId = SessionId('canvas-' + canvasId)
    const check = (linked: boolean) => {
      expect(ctx.canvas.read(canvasId).nodes).toHaveLength(linked ? count : 0)
      for (const { id: mediaId } of items) {
        expect(ctx.mediaStore.projectAccess(source, mediaId)).toBe(true)
        expect(assets.canReferenceMedia({ sessionId, canvasId, mediaId })).toBe(linked)
        const refs = entry.database.read(db => db.all(
          "SELECT owner_id FROM media_refs WHERE owner_kind='canvas_node' AND media_id=? AND deleted_at IS NULL", [mediaId]))
        expect(refs).toHaveLength(linked ? 1 : 0)
      }
    }
    check(false)
    assets.addMedia({ canvasId, items })
    check(true)
    Object.assign(invocation, { peer: other })
    history.undo({ canvasId })
    Object.assign(invocation, { peer: original })
    check(true)
    history.undo({ canvasId })
    check(false)
    Object.assign(invocation, { peer: other })
    history.redo({ canvasId })
    Object.assign(invocation, { peer: original })
    check(false)
    history.redo({ canvasId })
    check(true)
  })

  it.each(['list', 'read'] as const)('blocks both deletion checks when canvas.%s fails', method => {
    const { service, canvas, removeFromLibrary } = createHostFixture()
    const id = newMediaObjectId()
    const previous = service.mediaUses([id])
    vi.spyOn(canvas, method).mockImplementation(() => { throw new Error('corrupt snapshot') })
    expect(() => service.mediaUses([id])).toThrow('corrupt snapshot')
    expect(() => service.removeMedia([{ id, revision: 0 }], previous)).toThrow('corrupt snapshot')
    expect(removeFromLibrary).not.toHaveBeenCalled()
  })

  it('requires a new confirmation when canvas input or version usage changes', () => {
    const { service, removeFromLibrary, canvasId, nodes } = createHostFixture()
    const id = newMediaObjectId()
    const selection = [{ id, revision: 0 }]
    const previous = service.mediaUses([id])
    expect(previous).toEqual([])
    const nodeId = newNodeId()
    nodes.push({
      id: nodeId, createdBy: 'person', frame: { position: { x: 10, y: 20 } },
      data: {
        nodeType: 'local_upload', title: '开场',
        media: { mediaObjectId: id, kind: 'image', mimeType: 'image/png' },
      },
    })
    expect(service.removeMedia(selection, previous)).toBe(false)
    expect(removeFromLibrary).not.toHaveBeenCalled()
    const current = service.mediaUses([id])
    expect(current).toEqual([{ mediaId: id, canvasId, canvasTitle: '海边', nodeId, nodeTitle: '开场' }])
    expect(service.removeMedia(selection, current)).toBe(true)
    expect(removeFromLibrary).toHaveBeenCalledWith(selection)
    expect(() => service.removeMedia([{ id, revision: -1 }], current)).toThrow()
    expect(() => service.mediaUses([id, id])).toThrow()
    expect(() => service.mediaUses([])).toThrow()
    expect(removeFromLibrary).toHaveBeenCalledTimes(1)
  })

  it('registers a streaming binary upload route and imports + binds valid raw PNG bytes', async () => {
    const { storyAssets, importStreamSpy, canvasId, importedIds, registeredRoutes } = createHostFixture()
    await Promise.resolve()
    expect(registeredRoutes).toHaveLength(1)
    expect(registeredRoutes[0]?.path).toBe(ASSET_IMAGE_UPLOAD_PATH)
    expect(registeredRoutes[0]?.methods).toEqual(['POST'])
    expect(registeredRoutes[0]?.requestBody).toBe('streaming')

    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const alice = storyAssets.upsert(scope, { type: 'character', name: 'Alice' }, { author: 'person' })

    const uploadUrl = `http://127.0.0.1${ASSET_IMAGE_UPLOAD_PATH}?variantId=${encodeURIComponent(alice.defaultVariantId)}&caption=Front+portrait&isPrimary=true`
    const addImage = vi.spyOn(storyAssets, 'addImage')
    const response = await registeredRoutes[0]!.fetch(new Request(uploadUrl, {
      method: 'POST',
      headers: {
        'content-type': 'image/png',
        'content-length': String(TINY_PNG_BYTES.byteLength),
      },
      body: TINY_PNG_BYTES,
    }))

    expect(response.status).toBe(200)
    const bound = await response.json() as {
      id: string
      variantId: string
      mediaId: string
      caption?: string
      isPrimary: boolean
    }
    expect(importStreamSpy).toHaveBeenCalledTimes(1)
    expect(bound.variantId).toBe(alice.defaultVariantId)
    expect(bound.mediaId).toBe(importedIds[0])
    expect(addImage).toHaveBeenCalledWith(alice.defaultVariantId, bound.mediaId, expect.anything(), 'upload')
    expect(bound.caption).toBe('Front portrait')
    expect(bound.isPrimary).toBe(true)

    const detail = storyAssets.get(alice.id)
    expect(detail.images).toHaveLength(1)
    expect(detail.images[0]?.id).toBe(bound.id)
  })

  it('rejects unsupported MIME types, empty bodies, and oversized uploads (both Content-Length and streaming)', async () => {
    const { service, storyAssets, importStreamSpy, canvasId } = createHostFixture()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const alice = storyAssets.upsert(scope, { type: 'character', name: 'Alice' }, { author: 'person' })
    const uploadUrl = `http://127.0.0.1${ASSET_IMAGE_UPLOAD_PATH}?variantId=${encodeURIComponent(alice.defaultVariantId)}`

    // Unsupported MIME type -> 415 without invoking mediaStore
    const badMime = await service.handleUploadHttp(new Request(uploadUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/pdf' },
      body: TINY_PNG_BYTES,
    }))
    expect(badMime.status).toBe(415)
    expect(await badMime.json()).toMatchObject({ code: 'HUA_ASSET_MEDIA_INVALID' })
    expect(importStreamSpy).not.toHaveBeenCalled()

    // Declared Content-Length exceeding 20 MiB -> 413 without reading or invoking mediaStore
    const oversizedHeader = await service.handleUploadHttp(new Request(uploadUrl, {
      method: 'POST',
      headers: {
        'content-type': 'image/png',
        'content-length': String(MAX_ASSET_IMAGE_UPLOAD_BYTES + 1),
      },
      body: TINY_PNG_BYTES,
    }))
    expect(oversizedHeader.status).toBe(413)
    expect(await oversizedHeader.json()).toMatchObject({ code: 'HUA_ASSET_MEDIA_INVALID' })
    expect(importStreamSpy).not.toHaveBeenCalled()

    // Streaming body exceeding 20 MiB without Content-Length -> 413 and aborts stream
    const chunkSize = 1024 * 1024
    let chunksSent = 0
    let cancelled = false
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (chunksSent >= 25) {
          controller.close()
          return
        }
        chunksSent += 1
        controller.enqueue(new Uint8Array(chunkSize))
      },
      cancel() {
        cancelled = true
      },
    })
    const oversizedBody = await service.handleUploadHttp(new Request(uploadUrl, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: oversizedStream,
      duplex: 'half',
    } as RequestInit))
    expect(oversizedBody.status).toBe(413)
    expect(await oversizedBody.json()).toMatchObject({ code: 'HUA_ASSET_MEDIA_INVALID' })
    expect(cancelled).toBe(true)
    expect(chunksSent).toBeLessThan(25)

    // Empty body -> 400
    const emptyRes = await service.handleUploadHttp(new Request(uploadUrl, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
    }))
    expect(emptyRes.status).toBe(400)
    expect(await emptyRes.json()).toMatchObject({ code: 'HUA_ASSET_MEDIA_INVALID' })
  })

  it('preserves concurrent asset rename when saving a variant via saveVariant', () => {
    const { service, storyAssets, canvasId } = createHostFixture()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const alice = storyAssets.upsert(scope, {
      type: 'character',
      name: 'Alice',
      description: 'Red coat detective',
    }, { author: 'person' })

    // Another window or Agent renames the asset after the client loaded its detail snapshot.
    const agentOrigin = TaskInitiatorSchema.parse({ author: 'agent', sessionId: 'sess-1', callId: 'call-1' })
    storyAssets.upsert(scope, {
      id: alice.id,
      type: 'character',
      name: 'Alice Prime',
    }, agentOrigin)

    const saved = service.saveVariant({
      assetId: alice.id,
      mode: 'create',
      variant: {
        stateKey: 'ep02',
        title: 'Episode 2 Rain Coat',
        inheritsFromVariantId: alice.defaultVariantId,
      },
    })

    expect(saved.name).toBe('Alice Prime')
    const detail = storyAssets.get(alice.id)
    expect(detail.name).toBe('Alice Prime')
    expect(detail.description).toBe('Red coat detective')
    expect(detail.variants.some(item => item.stateKey === 'ep02' && item.title === 'Episode 2 Rain Coat')).toBe(true)
  })

  it('rejects editing a deleted or replaced variant with HUA_ASSET_CONFLICT instead of recreating it', () => {
    const { service, storyAssets, canvasId } = createHostFixture()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const alice = storyAssets.upsert(scope, {
      type: 'character',
      name: 'Alice',
      variants: [{ stateKey: 'ep', title: 'Episode 1' }],
    }, { author: 'person' })

    const beforeDelete = storyAssets.get(alice.id)
    const originalEp = beforeDelete.variants.find(item => item.stateKey === 'ep')!

    // Valid edit succeeds and keeps the same variant ID and refKey.
    service.saveVariant({
      assetId: alice.id,
      mode: 'edit',
      variantId: originalEp.id,
      variant: { stateKey: 'ep', title: 'Episode 1 Revised' },
    })
    const afterValidEdit = storyAssets.get(alice.id).variants.find(item => item.id === originalEp.id)
    expect(afterValidEdit?.title).toBe('Episode 1 Revised')
    expect(afterValidEdit?.refKey).toBe(originalEp.refKey)

    // Delete the variant, then attempt to save from a stale edit form -> must conflict and NOT recreate.
    storyAssets.deleteVariant(originalEp.id)
    expect(() => service.saveVariant({
      assetId: alice.id,
      mode: 'edit',
      variantId: originalEp.id,
      variant: { stateKey: 'ep', title: 'Stale Title' },
    })).toThrow(/HUA_ASSET_CONFLICT/)

    expect(storyAssets.get(alice.id).variants.some(item => item.stateKey === 'ep')).toBe(false)

    // Recreate a new variant with the same stateKey -> stale edit targeting originalEp.id still conflicts.
    service.saveVariant({
      assetId: alice.id,
      mode: 'create',
      variant: { stateKey: 'ep', title: 'Replacement Ep' },
    })
    const replacement = storyAssets.get(alice.id).variants.find(item => item.stateKey === 'ep')!
    expect(replacement.id).not.toBe(originalEp.id)

    expect(() => service.saveVariant({
      assetId: alice.id,
      mode: 'edit',
      variantId: originalEp.id,
      variant: { stateKey: 'ep', title: 'Overwrite Attempt' },
    })).toThrow(/HUA_ASSET_CONFLICT/)
    expect(storyAssets.get(alice.id).variants.find(item => item.id === replacement.id)?.title).toBe('Replacement Ep')

    // Duplicate create with an already-live stateKey also conflicts.
    expect(() => service.saveVariant({
      assetId: alice.id,
      mode: 'create',
      variant: { stateKey: 'ep', title: 'Duplicate Ep' },
    })).toThrow(/HUA_ASSET_CONFLICT/)
  })

  it('creates a new variant node instead of jumping to an existing default-state node when a non-default variant is selected', () => {
    const { service, storyAssets, canvas, canvasId, nodes } = createHostFixture()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const alice = storyAssets.upsert(scope, {
      type: 'character',
      name: 'Alice',
      description: 'Red coat detective',
      variants: [{ stateKey: 'ep02', title: 'Rain coat' }],
    }, { author: 'person' })
    const detail = storyAssets.get(alice.id)
    const ep02 = detail.variants.find(item => item.stateKey === 'ep02')!

    // The prepared default node remains associated even after editing its prompt.
    const defaultNodeId = newNodeId()
    nodes.push({
      id: defaultNodeId,
      createdBy: 'person',
      data: {
        nodeType: 'image_generation',
        title: 'Alice',
        assetVariantId: alice.defaultVariantId,
        prompt: 'Edited portrait',
        params: {},
        mediaSlots: {},
        mediaView: { versions: [] },
      },
      frame: { position: { x: 80, y: 80 } },
    })


    const locatedBase = service.openImageNode({ canvasId, assetId: alice.id, variantId: alice.defaultVariantId })
    expect(locatedBase).toEqual({ canvasId, nodeId: defaultNodeId, created: false })

    // Non-default variant ep02 must NOT fall back to the default-state node; it creates a new node with @var_*.
    const apply = vi.spyOn(canvas, 'apply')
    const defaults = { model: 'image/openai/gpt-image-1', params: { size: '1024x1024' } }
    vi.spyOn(canvas, 'read').mockReturnValueOnce({ ...canvas.read(canvasId), generationDefaults: { image: defaults } })
    const createdEp02 = service.openImageNode({ canvasId, assetId: alice.id, variantId: ep02.id })
    expect(apply).toHaveBeenCalledWith(canvasId, expect.any(Array), { author: 'person', clientId: 'artist' })
    expect(createdEp02.created).toBe(true)
    expect(apply.mock.calls[0]?.[1][0]).toMatchObject({ node: defaults })
    expect(createdEp02.nodeId).not.toBe(defaultNodeId)
    expect(nodes).toHaveLength(2)
    const ep02Node = nodes.find(node => node.id === createdEp02.nodeId)
    expect(ep02Node?.data.nodeType).toBe('image_generation')
    if (ep02Node?.data.nodeType === 'image_generation') {
      expect(ep02Node.data.prompt).toContain(`@${ep02.refKey}`)
      expect(ep02Node.data.title).toContain('Rain coat')
    }

    // Subsequent request for ep02 locates the newly created ep02 node.
    const locatedEp02 = service.openImageNode({ canvasId, assetId: alice.id, variantId: ep02.id })
    expect(locatedEp02).toEqual({ canvasId, nodeId: createdEp02.nodeId, created: false })
    expect(nodes).toHaveLength(2)
  })

  it.each(['prompt', 'inputImages'])('creates a producer for a character only used in a shot via %s', source => {
    const { service, storyAssets, canvasId, nodes } = createHostFixture()
    const asset = storyAssets.upsert({ kind: 'canvas', id: canvasId }, { type: 'character', name: '林岚' }, { author: 'person' })
    const image = source === 'inputImages' && storyAssets.addImage(asset.defaultVariantId, newMediaObjectId())
    nodes.push({
      id: newNodeId(), createdBy: 'person',
      data: {
        nodeType: 'image_generation', title: '林岚', params: {}, mediaView: { versions: [] },
        prompt: image ? '码头' : `@${asset.refKey} 在码头争吵`,
        mediaSlots: image ? { inputImages: [{
          id: newSlotItemId(), order: 0, required: true, source: { type: 'media_object', mediaObjectId: image.mediaId },
        }] } : {},
      },
      frame: { position: { x: 420, y: 100 } },
    })
    const result = service.openImageNode({ canvasId, assetId: asset.id })
    expect(result.created).toBe(true)
    expect(service.openImageNode({ canvasId, assetId: asset.id })).toEqual({ ...result, created: false })
  })

  it.each(['explicit', 'bound'])('keeps shared output on its %s owner and opens another node for the second asset', mode => {
    const { service, storyAssets, canvasId, nodes } = createHostFixture()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const a = storyAssets.upsert(scope, { type: 'character', name: 'A' }, { author: 'person' })
    const b = storyAssets.upsert(scope, { type: 'character', name: 'B' }, { author: 'person' })
    const media = newMediaObjectId()
    for (const asset of [a, b]) storyAssets.addImage(asset.defaultVariantId, media)
    const source = newNodeId()
    nodes.push({
      id: source, createdBy: 'person', frame: { position: { x: 0, y: 0 } },
      data: {
        nodeType: 'image_generation', title: 'Shared', prompt: '', params: {}, mediaSlots: {},
        ...(mode === 'explicit' && { assetVariantId: a.defaultVariantId }),
        mediaView: { versions: [{ taskId: newGenTaskId(), mediaIds: [media] }] },
      },
    })
    if (mode === 'bound') storyAssets.setImageNode(a.defaultVariantId, source, 'candidate')
    const second = service.openImageNode({ canvasId, assetId: b.id, resultPolicy: 'additional' })
    expect(second.created).toBe(true)
    expect(second.nodeId).not.toBe(source)
    expect(service.openImageNode({ canvasId, assetId: a.id }).nodeId).toBe(source)
    expect(storyAssets.get(a.id).imageNodes?.[0]?.resultPolicy).toBe(mode === 'bound' ? 'candidate' : 'primary')
    expect(storyAssets.get(b.id).imageNodes).toEqual([{ nodeId: second.nodeId, variantId: b.defaultVariantId, resultPolicy: 'additional' }])
  })

  it('locates an existing image_generation node that already contains a bound variant mediaId', () => {
    const { service, storyAssets, canvasId, nodes } = createHostFixture()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const alice = storyAssets.upsert(scope, { type: 'character', name: 'Alice' }, { author: 'person' })
    const bound = storyAssets.addImage(alice.defaultVariantId, newMediaObjectId())

    const existingId = newNodeId()
    nodes.push({
      id: existingId,
      createdBy: 'person',
      data: {
        nodeType: 'image_generation',
        title: 'Custom shot',
        prompt: 'Harbor lighting study',
        params: {},
        mediaSlots: {},
        mediaView: { versions: [{ taskId: '01950000-0000-7000-8000-000000000001' as never, mediaIds: [bound.mediaId] }] },
      },
      frame: { position: { x: 40, y: 40 } },
    })

    const located = service.openImageNode({ canvasId, assetId: alice.id })
    expect(located).toEqual({ canvasId, nodeId: existingId, created: false })
  })

  it('rejects unknown variantId with HUA_ASSET_VARIANT_NOT_FOUND', () => {
    const { service, storyAssets, canvasId } = createHostFixture()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const alice = storyAssets.upsert(scope, { type: 'character', name: 'Alice' }, { author: 'person' })

    expect(() => service.openImageNode({
      canvasId,
      assetId: alice.id,
      variantId: newVariantId(),
    })).toThrow(/HUA_ASSET_VARIANT_NOT_FOUND/)
  })
})
