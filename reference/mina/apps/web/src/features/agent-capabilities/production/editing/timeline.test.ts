import { describe, expect, test } from 'bun:test'
import { editDurationMs, type Edit, type EditClip, type Take } from '@mina/contracts/modules/production/edit-protocol'
import { atTimeline, splitClip, trimClip, trimAtPlayhead } from './timeline'
import { EditHistory } from './edit-history'

const clip = (id = 'a'): EditClip => ({ id, take: { mediaObjectId: 'media' }, in: 0, out: 8064, audio: 'mute', note: '' })
const edit = (): Edit => ({ mode: 'free', clips: [clip(), { ...clip('b'), in: 1000, out: 7072 }] })
const takes = [{ mediaObjectId: 'media', fps: 30 }] as Take[]

describe('timeline operations', () => {
  test('speed, a held frame and a dissolve move clips on the timeline; a split keeps the hold at the end and the dissolve at the start', () => {
    const document: Edit = { mode: 'free', clips: [clip(), { ...clip('b'), in: 1000, out: 7000, speed: 2, holdMs: 1000, dissolveMs: 1000, audioShiftMs: -300 }] }
    const at = (ms: number) => { const found = atTimeline(document, ms); return found ? [found.index, found.sourceMs] : null }
    // b starts at 8064 - 1000 and shows its source at twice the speed.
    expect(at(7064)).toEqual([1, 1000])
    expect(at(8064)).toEqual([1, 3000])
    // The held frame shows the out.
    expect(at(10_500)).toEqual([1, 7000])
    const split = splitClip(document, 8064, takes, 'right')!
    expect([split.clips[1]!.in, split.clips[1]!.out, split.clips[1]!.dissolveMs, split.clips[1]!.audioShiftMs]).toEqual([1000, 3000, 1000, -300])
    expect(split.clips[1]!.holdMs).toBeUndefined()
    expect([split.clips[2]!.in, split.clips[2]!.out, split.clips[2]!.holdMs]).toEqual([3000, 7000, 1000])
    expect(split.clips[2]!.dissolveMs).toBeUndefined()
    expect(trimAtPlayhead(document, 'b', 'in', 8064, takes)?.in).toBe(3000)
    expect(trimAtPlayhead(document, 'b', 'in', 10_500, takes)).toBeNull()
  })
  test('a frame-snapped split preserves duration, source identity and sound', () => {
    const before = edit(), next = splitClip(before, 3010, takes, 'right')!
    expect(next.clips.map(({ id, in: start, out, audio }) => ({ id, in: start, out, audio }))).toEqual([
      { id: 'a', in: 0, out: 3000, audio: 'mute' },
      { id: 'right', in: 3000, out: 8064, audio: 'mute' },
      { id: 'b', in: 1000, out: 7072, audio: 'mute' },
    ])
    expect(editDurationMs(next)).toBe(editDurationMs(before))
    expect(atTimeline(next, 3000)?.clip.id).toBe('right')
    expect(before.clips).toHaveLength(2)
  })
  test('a split at a boundary or within a frame of it makes no unusable fragment', () => {
    for (const ms of [0, 1, 10, 8064, editDurationMs(edit())]) expect(splitClip(edit(), ms, takes)).toBeNull()
  })
  test('playhead trimming uses the selected clip and its source offset, and never crosses clip boundaries', () => {
    const document = edit()
    expect(trimAtPlayhead(document, 'b', 'in', 10_064, takes)?.in).toBe(3000)
    expect(trimAtPlayhead(document, 'b', 'out', 10_064, takes)?.out).toBe(3000)
    expect(trimAtPlayhead(document, 'a', 'in', 10_064, takes)).toBeNull()
    expect(trimAtPlayhead(document, 'b', 'out', 8064, takes)).toBeNull()
    expect(trimAtPlayhead(document, 'missing', 'in', 4000, takes)).toBeNull()
    expect(document.clips[1]?.in).toBe(1000)
  })
  test('trimming clamps within media and always keeps a nonempty clip, even for short residual frames', () => {
    for (const fps of [24, 29.97, 30, 60]) for (const duration of [10, 33, 8064]) {
      const original = { ...clip(), out: duration }
      for (const edge of ['in', 'out'] as const) for (const ms of [-1000, 0, 2, duration, duration + 1000]) {
        const next = trimClip(original, edge, ms, duration, fps)
        expect(next.in).toBeGreaterThanOrEqual(0)
        expect(next.out).toBeLessThanOrEqual(duration)
        expect(next.out).toBeGreaterThan(next.in)
      }
    }
  })
})

describe('local edit history', () => {
  test('continuous drag is one reversible operation, and cancellation restores its starting point', () => {
    const initial = edit(), history = new EditHistory(initial)
    history.begin()
    for (let out = 7000; out > 4000; out -= 10) history.change({ ...initial, clips: [{ ...clip(), out }, initial.clips[1]!] })
    expect(history.entries).toHaveLength(1)
    history.commit(); expect(history.entries).toHaveLength(2)
    const trimmed = history.present
    history.travel(-1); expect(history.present).toEqual(initial)
    history.travel(1); expect(history.present).toEqual(trimmed)
    history.begin(); history.change(initial); history.cancel()
    expect(history.present).toEqual(trimmed)
    expect(history.entries).toHaveLength(2)
  })
  test('save acknowledgements preserve undo and edits made during the request', () => {
    const initial = edit(), history = new EditHistory(initial)
    history.change({ ...initial, clips: [{ ...clip(), out: 6000 }, initial.clips[1]!] })
    const submitted = history.present
    history.change({ ...submitted, clips: [{ ...submitted.clips[0]!, note: 'newer local note' }, submitted.clips[1]!] })
    const remote = { ...submitted, clips: [submitted.clips[0]!, { ...submitted.clips[1]!, note: 'agent note' }] }
    history.rebase(submitted, remote)
    expect(history.present.clips.map(value => value.note)).toEqual(['newer local note', 'agent note'])
    history.travel(-1); expect(history.present.clips[0]?.out).toBe(6000)
    history.travel(-1); expect(history.present.clips[0]?.out).toBe(8064)
    expect(history.present.clips[1]?.note).toBe('agent note')
  })
  test('a new edit after undo discards redo, and memory remains bounded', () => {
    const history = new EditHistory(edit())
    for (let i = 0; i < 100; i++) history.change({ ...history.present, notes: String(i) })
    expect(history.entries).toHaveLength(80)
    history.travel(-1); expect(history.canRedo).toBe(true)
    history.change({ ...history.present, notes: 'replacement' })
    expect(history.canRedo).toBe(false)
    expect(history.canUndo).toBe(true)
  })
})
