import { describe, expect, test } from 'bun:test'
import type { NodeMediaSlotItem, NodeMediaSlots } from '../src/modules/media/media.schemas'
import { attachVideoMediaItem, createVideoInput, effectiveVideoMediaSlots, switchVideoInputMode, videoImageItems, videoInputProblem, mergeVideoInputEdits } from '../src/modules/media/video-input'

const image = (id: string, slot: NodeMediaSlotItem['slot'], order = 0): NodeMediaSlotItem => ({
  id, slot, order, required: true, source: { type: 'media_object', mediaObjectId: id },
})

describe('video input modes share retained media', () => {
  test('one image can be a reference and legacy slots keep their original semantics', () => {
    const slots = { firstFrame: [image('a', 'firstFrame')] }
    expect(effectiveVideoMediaSlots(slots)).toBe(slots)
    const references = switchVideoInputMode(slots, undefined, 'references')
    expect(effectiveVideoMediaSlots(slots, references).referenceImages?.map(item => item.id)).toEqual(['a'])
    expect(effectiveVideoMediaSlots(slots, references).firstFrame).toBeUndefined()
    expect(slots.firstFrame[0]?.slot).toBe('firstFrame')
  })

  test('switching modes retains order, frame choices and source output selectors', () => {
    const slots: NodeMediaSlots = {
      firstFrame: [image('a', 'firstFrame')], lastFrame: [image('b', 'lastFrame')],
      referenceImages: [{ ...image('c', 'referenceImages'), source: {
        type: 'node_output', nodeId: 'image-node', resolve: 'run_output', selector: { resourceKind: 'image', role: 'generated_image', index: 2 },
      } }],
      referenceVideos: [image('v', 'referenceVideos')], referenceAudios: [image('s', 'referenceAudios')],
    }
    const original = structuredClone(slots)
    const references = { ...switchVideoInputMode(slots, undefined, 'references'), imageOrder: ['c', 'a', 'b'] }
    const frames = switchVideoInputMode(slots, references, 'frames')
    expect(Object.values(effectiveVideoMediaSlots(slots, frames)).flat().map(item => item.id)).toEqual(['a', 'b'])
    const restored = effectiveVideoMediaSlots(slots, switchVideoInputMode(slots, frames, 'references'))
    expect(restored.referenceImages?.map(item => item.id)).toEqual(['c', 'a', 'b'])
    expect(restored.referenceImages?.[0]?.source).toEqual(slots.referenceImages?.[0]?.source)
    expect(restored.referenceVideos?.[0]?.id).toBe('v')
    expect(restored.referenceAudios?.[0]?.id).toBe('s')
    expect(slots).toEqual(original)
  })

  test('extra frame uploads remain retained and deletion does not silently reassign a frame', () => {
    let slots: NodeMediaSlots = { firstFrame: [image('a', 'firstFrame')] }
    const attached = attachVideoMediaItem(slots, createVideoInput(slots), image('b', 'firstFrame', Number.MAX_SAFE_INTEGER))
    slots = attached.mediaSlots
    expect(videoImageItems(slots, attached.videoInput).map(item => item.id)).toEqual(['a', 'b'])
    expect(effectiveVideoMediaSlots(slots, attached.videoInput).firstFrame?.[0]?.id).toBe('b')
    slots.referenceImages = []
    expect(effectiveVideoMediaSlots(slots, attached.videoInput).firstFrame).toEqual([])
    expect(slots.firstFrame?.[0]?.id).toBe('a')
  })

  test('model changes keep unsupported media retained and over-limit references are never silently truncated', () => {
    const slots = { referenceImages: [image('a', 'referenceImages'), image('b', 'referenceImages', 1)], referenceVideos: [image('v', 'referenceVideos')] }
    const binding = createVideoInput(slots, 'references')
    const capabilities = { firstFrame: true, referenceImages: { max: 1 } }
    const active = effectiveVideoMediaSlots(slots, binding, capabilities)
    expect(active.referenceImages).toHaveLength(2)
    expect(active.referenceVideos).toBeUndefined()
    expect(slots.referenceVideos).toHaveLength(1)
    expect(videoInputProblem(slots, binding, capabilities)).toBe('limit')
    expect(videoInputProblem(slots, { mode: 'frames', firstFrameId: 'deleted' }, capabilities)).toBe('firstFrame')
  })

  test('editing visible inputs preserves unused media and removes an item from its original storage role', () => {
    const slots = { firstFrame: [image('a', 'firstFrame')], lastFrame: [image('b', 'lastFrame')], referenceImages: [image('c', 'referenceImages')] }
    const binding = createVideoInput(slots)
    const active = effectiveVideoMediaSlots(slots, binding)
    const frames = mergeVideoInputEdits(slots, binding, active, { firstFrame: active.firstFrame })
    expect(frames.mediaSlots.referenceImages?.[0]?.id).toBe('c')
    expect(frames.mediaSlots.lastFrame).toEqual([])
    const refMode = switchVideoInputMode(slots, binding, 'references')
    const refs = effectiveVideoMediaSlots(slots, refMode)
    const merged = mergeVideoInputEdits(slots, refMode, refs, { referenceImages: refs.referenceImages?.filter(item => item.id !== 'a').reverse() })
    expect(merged.mediaSlots.firstFrame).toEqual([])
    expect(effectiveVideoMediaSlots(merged.mediaSlots, merged.videoInput).referenceImages?.map(item => item.id)).toEqual(['c', 'b'])
    expect(slots.firstFrame).toHaveLength(1)
  })
})
