import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import {
  ModelKeySchema, type CanvasNode, type MediaSlotItem, type NodeData, type NodeMediaSlots, type NodeMediaView,
} from '@hua/contracts'
import type { ModelCapabilities } from '@hua/generation'
import { newCanvasId, newEdgeId, newGenTaskId, newMediaObjectId, newNodeId, newSlotItemId, type NodeId } from '@hua/ids'
import { resolveNodeMediaInputs, resolveNodeQuoteInput } from '../src/index.ts'

const model = ModelKeySchema.parse('mock')
const base = { title: 'Shot', model, prompt: '', params: {}, mediaView: { versions: [] }, mediaSlots: {} }
const images: ModelCapabilities = { outputKind: 'image', supportsReferenceImages: true, maxInputImages: 5 }
const video: ModelCapabilities = {
  ...images, outputKind: 'video', supportsFirstFrame: true, supportsLastFrame: true,
  supportsReferenceVideos: true, supportsReferenceAudio: true, maxInputVideos: 2, maxInputAudio: 1,
}

function node(data: NodeData): CanvasNode {
  return { id: newNodeId(), createdBy: 'person', data, frame: { position: { x: 0, y: 0 } } }
}

function from(nodeId: NodeId, order = 0, required = true): MediaSlotItem {
  return { id: newSlotItemId(), order, required, source: { type: 'node_output', nodeId } }
}

function direct(order = 0) {
  return { id: newSlotItemId(), order, required: true, source: { type: 'media_object' as const, mediaObjectId: newMediaObjectId() } }
}

function fixture(mediaSlots: NodeMediaSlots, sources: CanvasNode[], capabilities: ModelCapabilities) {
  const nodeType = capabilities.outputKind === 'image' ? 'image_generation' : 'video_generation'
  const target = node({ ...base, nodeType, mediaSlots })
  const snapshot = { id: newCanvasId(), seq: 1, nodes: [...sources, target], edges: [] }
  const spec = vi.fn(() => ({ kind: capabilities.outputKind, capabilities }))
  const ctx = new Context()
  ctx.provide('generation', { spec })
  const resolve = () => resolveNodeMediaInputs(ctx, snapshot, target.id)
  return { resolve, spec }
}

describe('resolveNodeMediaInputs', () => {
  it('orders direct and uploaded media with the selected output without changing slot order', () => {
    const taskId = newGenTaskId()
    const chosen = newMediaObjectId()
    const mediaView: NodeMediaView = {
      versions: [
        { taskId, mediaIds: [newMediaObjectId(), chosen] },
        { taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] },
      ],
      selected: { taskId, index: 1 },
    }
    const generated = node({ ...base, nodeType: 'image_generation', mediaView })
    const mediaObjectId = newMediaObjectId()
    const upload = node({ nodeType: 'local_upload', title: 'Upload', media: { kind: 'image', mediaObjectId, mimeType: 'image/png' } })
    const local = direct(1)
    const inputImages = [from(generated.id, 2), local, from(upload.id)]
    const { resolve, spec } = fixture({ inputImages }, [generated, upload], images)
    expect(resolve()).toEqual([mediaObjectId, local.source.mediaObjectId, chosen].map(id => ({
      kind: 'image', role: 'reference', mediaObjectId: id,
    })))
    expect(spec).toHaveBeenCalledWith(model)
    expect(inputImages.map(item => item.order)).toEqual([2, 1, 0])
  })

  it('uses every item of the latest success and checks limits after expansion', async () => {
    const latest = [newMediaObjectId(), newMediaObjectId()]
    const generated = node({ ...base, nodeType: 'image_generation', mediaView: { versions: [
      { taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] },
      { taskId: newGenTaskId(), mediaIds: latest },
    ] } })
    const slots = { inputImages: [from(generated.id)] }
    expect((await fixture(slots, [generated], images).resolve()).map(input => input.mediaObjectId)).toEqual(latest)
    for (const limits of [{ maxInputImages: 1 }, { maxReferenceImages: 1 }]) {
      expect(fixture(slots, [generated], { ...images, ...limits }).resolve)
        .toThrow(expect.objectContaining({ code: 'HUA_FLOW_INPUT_LIMIT' }))
    }
    expect(fixture({ firstFrame: [from(generated.id)] }, [generated], video).resolve)
      .toThrow(expect.objectContaining({ code: 'HUA_FLOW_INPUT_LIMIT' }))
  })

  it('maps frame and reference roles and counts frames towards the total image limit', () => {
    const upstream = node({ ...base, nodeType: 'video_generation', mediaView: {
      versions: [{ taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] }],
    } })
    const slots = {
      lastFrame: [direct()], firstFrame: [direct()], referenceAudios: [direct()],
      referenceImages: [direct()], referenceVideos: [from(upstream.id)],
    }
    expect(fixture(slots, [upstream], { ...video, maxReferenceImages: 1 }).resolve()).toMatchObject([
      { kind: 'image', role: 'first_frame' }, { kind: 'image', role: 'last_frame' },
      { kind: 'image', role: 'reference' }, { kind: 'video', role: 'reference' }, { kind: 'audio', role: 'reference' },
    ])
    for (const limits of [{ maxInputImages: 2 }, { maxReferenceVideos: 0 }, { maxInputAudio: 0 }, { maxReferenceAudio: 0 }]) {
      expect(fixture(slots, [upstream], { ...video, ...limits }).resolve)
        .toThrow(expect.objectContaining({ code: 'HUA_FLOW_INPUT_LIMIT' }))
    }
  })

  it('skips missing optional uploads and outputs but reports missing required inputs', () => {
    for (const source of [node({ ...base, nodeType: 'image_generation' }), node({ nodeType: 'local_upload', title: 'Empty' })]) {
      expect(fixture({ inputImages: [from(source.id, 0, false)] }, [source], images).resolve()).toEqual([])
      expect(fixture({ inputImages: [from(source.id)] }, [source], images).resolve)
        .toThrow(expect.objectContaining({ code: 'HUA_FLOW_NO_OUTPUT' }))
    }
  })

  it('defers only scheduled inputs when another required source has no media', () => {
    const sources = [node({ ...base, nodeType: 'image_generation' }), node({ ...base, nodeType: 'image_generation' })]
    const inputImages = sources.map(({ id }, order) => from(id, order))
    const target = node({ ...base, nodeType: 'image_generation', mediaSlots: { inputImages } })
    const edges = sources.map(({ id }, index) => ({
      id: newEdgeId(), kind: 'media' as const, source: id, target: target.id,
      targetSlot: 'inputImages' as const, targetSlotItemId: inputImages[index]!.id,
    }))
    const snapshot = { id: newCanvasId(), seq: 1, nodes: [...sources, target], edges }
    const ctx = new Context()
    ctx.provide('generation', { spec: () => ({ kind: 'image', capabilities: images }) })
    ctx.provide('connections', { resolveSource: () => 'cloud' })
    const ids = sources.map(source => source.id)
    expect(() => resolveNodeQuoteInput(ctx, snapshot, target.id, ids.slice(0, 1)))
      .toThrow(expect.objectContaining({ code: 'HUA_FLOW_NO_OUTPUT' }))
    expect(resolveNodeQuoteInput(ctx, snapshot, target.id, ids)).toMatchObject({ source: 'cloud', draft: { model, media: [] } })
    expect(() => resolveNodeMediaInputs(ctx, snapshot, target.id))
      .toThrow(expect.objectContaining({ code: 'HUA_FLOW_NO_OUTPUT' }))
  })

  it('rejects incompatible uploads and unsupported model capabilities', () => {
    const upload = node({ nodeType: 'local_upload', title: 'Clip', media: {
      kind: 'video', mediaObjectId: newMediaObjectId(), mimeType: 'video/mp4',
    } })
    for (const { resolve } of [
      fixture({ inputImages: [from(upload.id)] }, [upload], images),
      fixture({ referenceVideos: [from(upload.id)] }, [upload], { ...video, supportsReferenceVideos: false }),
      fixture({ lastFrame: [direct()] }, [], { ...video, supportsLastFrame: false }),
    ]) expect(resolve).toThrow(expect.objectContaining({ code: 'HUA_FLOW_INPUT_UNSUPPORTED' }))
  })
})

it.each([false, true])('标注图用作视频首帧或参考图需明确选用，已选用 %s', async selected => {
  const original = newMediaObjectId()
  const marked = newMediaObjectId()
  const annotation = { original, marks: [{ kind: 'text' as const, size: 1, text: '修改', color: '#171717' as const, points: [{ x: 0, y: 0 }] }] }
  const taskId = newGenTaskId()
  const generated = node({ ...base, nodeType: 'image_generation', mediaView: {
    versions: [{ taskId: newGenTaskId(), mediaIds: [original] }, { taskId, mediaIds: [marked], annotation }],
    ...(selected && { selected: { taskId, index: 0 } }),
  } })
  const media = { kind: 'image' as const, mimeType: 'image/png', mediaObjectId: marked }
  const upload = node({ nodeType: 'local_upload', title: '参考', media, uploadHistory: {
    versions: [{ ...media, mediaObjectId: original }, media], selected: 1,
    annotations: [{ index: 1, ...annotation }], ...(selected && { useAnnotated: true as const }),
  } })
  for (const source of [generated, upload]) {
    expect((await fixture({ firstFrame: [from(source.id)] }, [source], video).resolve())[0]?.mediaObjectId).toBe(selected ? marked : original)
    expect((await fixture({ inputImages: [from(source.id)] }, [source], images).resolve())[0]?.mediaObjectId).toBe(selected ? marked : original)
  }
})
