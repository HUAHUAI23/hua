/** Host unit tests for AssetActionsRemote: local image upload/binding and canvas image-node locate/create. */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import type { CanvasOp, CanvasService, CanvasSnapshot } from '@hua/canvas'
import type { CanvasNode } from '@hua/contracts'
import { newCanvasId, newMediaObjectId, newNodeId, type CanvasId, type MediaObjectId, type NodeId } from '@hua/ids'
import type { ImportOptions, MediaObject, MediaStoreHost } from '@hua/media-store'
import { createFakeStoryAssets, newVariantId, type AssetScope } from '@hua/story-assets'
import { AssetActionsRemote } from '../src/index.ts'

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function createHostFixture() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })

  const storyAssets = createFakeStoryAssets()
  const importedIds: MediaObjectId[] = []
  const importStreamSpy = vi.fn(async (
    _stream: ReadableStream<Uint8Array>,
    options: ImportOptions & { mimeHint?: string },
  ) => {
    const id = newMediaObjectId()
    importedIds.push(id)
    return {
      id,
      sha256: 'a'.repeat(64),
      mime: options.mimeHint ?? 'image/png',
      bytes: 68,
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
  const mediaStore = {
    importStream: importStreamSpy,
  } as Pick<MediaStoreHost, 'importStream'> as MediaStoreHost

  const canvasId = newCanvasId()
  const nodes: CanvasNode[] = []
  const canvas = {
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
              createdBy: { author: 'person' },
              data: {
                nodeType: 'image_generation',
                title: op.node.title,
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

  ctx.provide('remoteAccess', {} as never)
  ctx.provide('typert', {} as never)
  ctx.provide('typertGateway', {} as never)
  ctx.provide('storyAssets', storyAssets)
  ctx.provide('mediaStore', mediaStore)
  ctx.provide('canvas', canvas)

  const service = new AssetActionsRemote(ctx)
  return { service, storyAssets, importStreamSpy, canvas, canvasId, nodes, importedIds }
}

describe('AssetActionsRemote (Host)', () => {
  it('imports a valid local image into mediaStore and binds it to the target variant', async () => {
    const { service, storyAssets, importStreamSpy, canvasId, importedIds } = createHostFixture()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const alice = storyAssets.upsert(scope, { type: 'character', name: 'Alice' }, { author: 'person' })

    const bound = await service.uploadImage({
      variantId: alice.defaultVariantId,
      dataBase64: TINY_PNG_BASE64,
      mimeType: 'image/png',
      caption: 'Front portrait',
      isPrimary: true,
    })

    expect(importStreamSpy).toHaveBeenCalledTimes(1)
    expect(bound.variantId).toBe(alice.defaultVariantId)
    expect(bound.mediaId).toBe(importedIds[0])
    expect(bound.caption).toBe('Front portrait')
    expect(bound.isPrimary).toBe(true)

    const detail = storyAssets.get(alice.id)
    expect(detail.images).toHaveLength(1)
    expect(detail.images[0]?.id).toBe(bound.id)
  })

  it('rejects unsupported MIME types and invalid base64 payloads with HUA_ASSET_MEDIA_INVALID', async () => {
    const { service, storyAssets, canvasId } = createHostFixture()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const alice = storyAssets.upsert(scope, { type: 'character', name: 'Alice' }, { author: 'person' })

    await expect(service.uploadImage({
      variantId: alice.defaultVariantId,
      dataBase64: TINY_PNG_BASE64,
      mimeType: 'application/pdf',
    })).rejects.toMatchObject({ code: 'HUA_ASSET_MEDIA_INVALID' })

    await expect(service.uploadImage({
      variantId: alice.defaultVariantId,
      dataBase64: '***not-base64***',
      mimeType: 'image/png',
    })).rejects.toMatchObject({ code: 'HUA_ASSET_MEDIA_INVALID' })
  })

  it('creates an associated image_generation node when none exists and locates it on subsequent requests', () => {
    const { service, storyAssets, canvasId, nodes } = createHostFixture()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const alice = storyAssets.upsert(scope, {
      type: 'character',
      name: 'Alice',
      description: 'Red coat detective',
      variants: [{ stateKey: 'ep02', title: 'Rain coat' }],
    }, { author: 'person' })
    const detail = storyAssets.get(alice.id)
    const ep02 = detail.variants.find(item => item.stateKey === 'ep02')!

    const created = service.openImageNode({ canvasId, assetId: alice.id, variantId: ep02.id })
    expect(created.created).toBe(true)
    expect(created.canvasId).toBe(canvasId)
    expect(nodes).toHaveLength(1)
    expect(nodes[0]?.data.nodeType).toBe('image_generation')
    if (nodes[0]?.data.nodeType === 'image_generation') {
      expect(nodes[0].data.prompt).toContain(`@${ep02.refKey}`)
      expect(nodes[0].data.title).toContain('Rain coat')
    }

    const located = service.openImageNode({ canvasId, assetId: alice.id, variantId: ep02.id })
    expect(located).toEqual({ canvasId, nodeId: created.nodeId, created: false })
    expect(nodes).toHaveLength(1)
  })

  it('locates an existing image_generation node that already contains a bound variant mediaId', async () => {
    const { service, storyAssets, canvasId, nodes } = createHostFixture()
    const scope: AssetScope = { kind: 'canvas', id: canvasId }
    const alice = storyAssets.upsert(scope, { type: 'character', name: 'Alice' }, { author: 'person' })
    const bound = await service.uploadImage({
      variantId: alice.defaultVariantId,
      dataBase64: TINY_PNG_BASE64,
      mimeType: 'image/png',
    })

    const existingId = newNodeId()
    nodes.push({
      id: existingId,
      createdBy: { author: 'person' },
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
