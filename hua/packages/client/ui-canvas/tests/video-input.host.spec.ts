import { Context } from '@deepseek-ai/cordis'
import * as canvasYjs from '@hua/canvas-yjs'
import type { CanvasOp } from '@hua/canvas'
import type { CanvasEdge, CanvasNode, EdgeInit, MediaSlotName } from '@hua/contracts'
import { openTestDatabase } from '@hua/db'
import { newMediaObjectId, newSlotItemId, type NodeId } from '@hua/ids'
import { volcengineSeedance25Spec } from '@hua/generation-volcengine-ark'
import { describe, expect, it, onTestFinished } from 'vitest'
import { collectDownstreamRunnablePlan, limitDownstreamPlan } from '../src/continuation.ts'
import { CanvasImages } from '../src/index.ts'
import type { ModelMediaCapabilities } from '../src/types.ts'
import { supportedVideoModes, videoInputMode, type VideoInputChange } from '../src/video-input.ts'

const person = { author: 'person', clientId: 'local' } as const

async function setup(capabilities: ModelMediaCapabilities = volcengineSeedance25Spec.capabilities) {
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(() => { cleanup() })
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  ctx.provide('remoteAccess', { verify: () => true } as never)
  ctx.provide('typert', { register: () => () => {} } as never)
  ctx.provide('typertGateway', { register: () => () => {} } as never)
  ctx.provide('mediaStore', { get: () => undefined, urlFor: () => '' } as never)
  ctx.provide('genTasks', { get: () => undefined, list: () => [] } as never)
  ctx.provide('connections', {} as never)
  ctx.provide('generation', { models: { has: () => true, get: () => ({ capabilities }) } } as never)
  await ctx.plugin(canvasYjs)
  const host = new CanvasImages(ctx)
  const { id: canvasId } = ctx.canvas.create({ title: 'Media use' })
  const ids: Record<string, NodeId> = {}
  const add = (nodeType: 'image_generation' | 'video_generation', ...names: string[]) => {
    const { created } = ctx.canvas.apply(canvasId, names.map((title): CanvasOp => ({
      op: 'add_node', tempId: title, node: { nodeType, title, prompt: '', model: volcengineSeedance25Spec.key },
    })), person)
    Object.assign(ids, created)
  }
  const id = (name: string) => {
    const found = ids[name]
    if (!found) throw new Error(`Unknown node ${name}`)
    return found
  }
  add('image_generation', 'I1', 'I2', 'I3')
  add('video_generation', 'A', 'B', 'C')
  const read = () => ctx.canvas.read(canvasId)
  const slots = () => {
    const data = read().nodes.find(node => node.id === id('C'))?.data
    if (data?.nodeType !== 'video_generation') throw new Error('Missing video')
    return data.mediaSlots
  }
  const nameOf = (nodeId: NodeId) => Object.keys(ids).find(name => ids[name] === nodeId) ?? nodeId
  /** Slot contents by node name, uploads as `upload`, plus the continued node. */
  const use = () => {
    const result: Record<string, string[]> = {}
    for (const [slot, items] of Object.entries(slots())) {
      result[slot] = [...items].sort((a, b) => a.order - b.order)
        .map(item => item.source.type === 'node_output' ? nameOf(item.source.nodeId) : 'upload')
    }
    const link = read().edges.find(edge => edge.kind === 'continuation' && edge.target === id('C'))
    if (link) result.continues = [nameOf(link.source)]
    return result
  }
  const itemOf = (slot: MediaSlotName, index = 0) => {
    const item = [...slots()[slot] ?? []].sort((a, b) => a.order - b.order)[index]
    if (!item) throw new Error(`Empty ${slot}`)
    return item.id
  }
  const connect = (source: string, slot?: MediaSlotName) => {
    const edge: EdgeInit = slot
      ? { kind: 'media', source: id(source), target: id('C'), targetSlot: slot }
      : { kind: 'continuation', source: id(source), target: id('C') }
    host.connectEdge({ canvasId, edge })
  }
  const upload = (slot: MediaSlotName) => {
    host.updateNode({ canvasId, nodeId: id('C'), nodeType: 'video_generation', mediaSlots: { ...slots(), [slot]: [{
      id: newSlotItemId(), order: 0, required: true, source: { type: 'media_object', mediaObjectId: newMediaObjectId() },
    }] } })
  }
  const change = (value: VideoInputChange) => host.changeVideoInput({ canvasId, nodeId: id('C'), change: value })
  const undo = () => { ctx.canvas.undo(canvasId, person) }
  const redo = () => { ctx.canvas.redo(canvasId, person) }
  return { id, use, itemOf, connect, upload, change, undo, redo, read }
}

describe('changing how a video node uses its media', () => {
  it('keeps connected and uploaded frames in order when switching to references and back', async () => {
    const canvas = await setup()
    canvas.connect('I1', 'firstFrame')
    canvas.upload('lastFrame')
    canvas.connect('I2', 'referenceImages')
    canvas.change({ kind: 'mode', mode: 'references' })
    expect(canvas.use()).toEqual({ referenceImages: ['I1', 'upload', 'I2'] })
    canvas.undo()
    expect(canvas.use()).toEqual({ firstFrame: ['I1'], lastFrame: ['upload'], referenceImages: ['I2'] })
    canvas.redo()
    canvas.change({ kind: 'mode', mode: 'frames' })
    expect(canvas.use()).toEqual({ firstFrame: ['I1'], lastFrame: ['upload'], referenceImages: ['I2'] })
  })

  it('turns a continuation into a reference video and back in one undoable step', async () => {
    const canvas = await setup()
    canvas.connect('A')
    canvas.upload('lastFrame')
    canvas.change({ kind: 'mode', mode: 'references' })
    expect(canvas.use()).toEqual({ referenceVideos: ['A'], referenceImages: ['upload'] })
    canvas.change({ kind: 'mode', mode: 'frames' })
    expect(canvas.use()).toEqual({ continues: ['A'], lastFrame: ['upload'] })
    canvas.change({ kind: 'uncontinue' })
    expect(canvas.use()).toEqual({ referenceVideos: ['A'], lastFrame: ['upload'] })
    canvas.undo()
    expect(canvas.use()).toEqual({ continues: ['A'], lastFrame: ['upload'] })
  })

  it('replaces an occupied first frame without dropping it', async () => {
    const canvas = await setup()
    canvas.connect('I1', 'firstFrame')
    canvas.connect('A', 'referenceVideos')
    canvas.change({ kind: 'continue', source: canvas.id('A') })
    expect(canvas.use()).toEqual({ continues: ['A'], referenceImages: ['I1'] })
    canvas.change({ kind: 'continue', source: canvas.id('B') })
    expect(canvas.use()).toEqual({ continues: ['B'], referenceVideos: ['A'], referenceImages: ['I1'] })
    canvas.undo()
    canvas.undo()
    expect(canvas.use()).toEqual({ firstFrame: ['I1'], referenceVideos: ['A'] })
  })

  it('swaps frames, moves a reference into a frame, and releases a frame', async () => {
    const canvas = await setup()
    canvas.connect('I1', 'firstFrame')
    canvas.connect('I2', 'lastFrame')
    canvas.connect('I3', 'referenceImages')
    canvas.change({ kind: 'frame', slot: 'firstFrame', itemId: canvas.itemOf('lastFrame') })
    expect(canvas.use()).toEqual({ firstFrame: ['I2'], lastFrame: ['I1'], referenceImages: ['I3'] })
    canvas.change({ kind: 'frame', slot: 'lastFrame', itemId: canvas.itemOf('referenceImages') })
    expect(canvas.use()).toEqual({ firstFrame: ['I2'], lastFrame: ['I3'], referenceImages: ['I1'] })
    canvas.change({ kind: 'reference', itemId: canvas.itemOf('lastFrame') })
    expect(canvas.use()).toEqual({ firstFrame: ['I2'], referenceImages: ['I1', 'I3'] })
  })

  it('rejects changes the media or model cannot serve and writes nothing for a repeated change', async () => {
    const canvas = await setup({ outputKind: 'video', supportsReferenceImages: true })
    canvas.connect('I1', 'referenceImages')
    const { seq } = canvas.read()
    expect(() => canvas.change({ kind: 'mode', mode: 'frames' })).toThrow('Cannot change')
    expect(() => canvas.change({ kind: 'continue', source: canvas.id('A') })).toThrow('Cannot change')
    expect(() => canvas.change({ kind: 'uncontinue' })).toThrow('Cannot change')
    expect(() => canvas.change({ kind: 'frame', slot: 'firstFrame', itemId: newSlotItemId() })).toThrow('Cannot change')
    expect(canvas.change({ kind: 'mode', mode: 'references' })).toBe(seq)
    expect(canvas.read().seq).toBe(seq)
  })
})

describe('video mode', () => {
  const both = { outputKind: 'video', supportsFirstFrame: true, supportsReferenceVideos: true } as const
  const item = [{ id: newSlotItemId(), order: 0, required: true, source: { type: 'media_object', mediaObjectId: newMediaObjectId() } }] as const

  it('follows the media, then the model, then the choice made in the form', () => {
    expect(videoInputMode({}, false, both)).toBe('frames')
    expect(videoInputMode({}, false, both, 'references')).toBe('references')
    expect(videoInputMode({}, true, both, 'references')).toBe('frames')
    expect(videoInputMode({ lastFrame: [...item] }, false, both, 'references')).toBe('frames')
    expect(videoInputMode({ referenceAudios: [...item] }, false, both)).toBe('references')
    expect(videoInputMode({}, false, { outputKind: 'video', supportsReferenceImages: true }, 'frames')).toBe('references')
    expect(supportedVideoModes(undefined)).toEqual(['frames', 'references'])
  })
})

describe('running up to one node', () => {
  it('keeps only the nodes the target needs', () => {
    const node = (id: string) => ({ id, data: { nodeType: 'video_generation' } }) as CanvasNode
    const edge = (source: string, target: string) => ({ id: source + target, kind: 'continuation', source, target }) as CanvasEdge
    const plan = collectDownstreamRunnablePlan('a' as NodeId, ['a', 'b', 'c', 'd'].map(node), [edge('a', 'b'), edge('b', 'c'), edge('a', 'd')])
    expect(limitDownstreamPlan(plan, 'c' as NodeId).order).toEqual(['a', 'b', 'c'])
    expect(limitDownstreamPlan(plan, 'x' as NodeId).order).toEqual([])
  })
})
