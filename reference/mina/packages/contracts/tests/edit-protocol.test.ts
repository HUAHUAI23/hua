import { describe, expect, test } from 'bun:test'
import { clipSpanMs, diffEdit, editDurationMs, editTimeline, EditClipSchema, MediaObservationSchema, mergeEdit, observedTextOf, offsetAtSource, sourceAtOffset, WatchTargetSchema, type Edit } from '../src/modules/production/edit-protocol'
import { editingFacts, editingFactsText } from '../src/modules/production/editing-facts'

const base: Edit = { mode: 'storyboard', clips: [
  { id: 'a', take: { mediaObjectId: 'one' }, in: 0, out: 3000, note: 'A', audio: 'keep' },
  { id: 'b', take: { mediaObjectId: 'two' }, in: 0, out: 3000, note: 'B', audio: 'keep' },
] }
describe('edit collaboration', () => {
  test('merges independent fields on the same clip and keeps authorship', () => {
    const person = structuredClone(base), agent = structuredClone(base)
    person.clips[0]!.out = 2500
    person.clips[0]!.lastEditedBy = 'person'
    agent.clips[0]!.note = 'Use the pause'
    const result = mergeEdit(base, person, agent, 'agent')
    expect(result.conflicts).toEqual([])
    expect(result.edit.clips[0]).toMatchObject({ out: 2500, note: 'Use the pause', lastEditedBy: 'agent' })
    expect(result.edit.clips[1]).toEqual(base.clips[1])
  })
  test('reports competing edits and deletion versus edit without dropping either input', () => {
    const person = structuredClone(base), agent = structuredClone(base)
    person.clips[0]!.out = 2500
    agent.clips[0]!.out = 2000
    expect(mergeEdit(base, person, agent, 'agent').conflicts).toMatchObject([{ clipId: 'a', field: 'out', current: 2500, incoming: 2000 }])
    agent.clips.shift()
    expect(mergeEdit(base, person, agent, 'agent').conflicts[0]?.field).toBe('clip')
  })
  test('preserves independent additions and reorder', () => {
    const person = structuredClone(base), agent = structuredClone(base)
    person.clips.reverse()
    agent.clips.push({ ...base.clips[0]!, id: 'c' })
    const merged = mergeEdit(base, person, agent, 'agent')
    expect(merged.conflicts).toEqual([])
    expect(merged.edit.clips.map(clip => clip.id)).toEqual(['b', 'c', 'a'])
    expect(diffEdit(base, merged.edit).some(change => change.field === 'added')).toBe(true)
  })
})

describe('media observation contract', () => {
  test('accepts null optional text returned by vision models and normalizes it', () => {
    const observation = MediaObservationSchema.parse({
      picture: [{ from: 0, to: 1, place: 'stage', people: 'dancer', action: 'steps', expression: 'focused', camera: 'wide', words: null }],
      defects: [],
      usable: [{ from: 0, to: 1, note: 'usable' }],
      sound: { speech: [{ from: 0, to: 1, text: null }], pauses: [], recognized: false },
      summary: 'A wide stage shot.',
    })

    expect(observation.picture[0]?.words).toBeUndefined()
    expect(observation.sound.speech[0]?.text).toBeUndefined()
  })

  test('accepts sparse nullable observation fields without inventing picture facts', () => {
    const observation = MediaObservationSchema.parse({
      picture: [{ from: 0, to: 1, place: null, people: null, action: null, expression: null, camera: null }],
      defects: null,
      usable: null,
      sound: { speech: null, pauses: null, recognized: null },
      summary: null,
    })

    expect(observation.picture[0]).toMatchObject({ from: 0, to: 1, place: '', people: '', action: '', expression: '', camera: '' })
    expect(observation.defects).toEqual([])
    expect(observation.usable).toEqual([])
    expect(observation.sound).toEqual({ speech: [], pauses: [], recognized: false })
    expect(observation.summary).toBe('')
  })

  test('still rejects a span without time bounds', () => {
    expect(() => MediaObservationSchema.parse({ picture: [{ place: 'stage' }], defects: [], usable: [], sound: {}, summary: '' })).toThrow()
  })
})

describe('editing beyond the trim (design 40 §3.3)', () => {
  const clip = (over: Partial<Edit['clips'][number]> = {}): Edit['clips'][number] => ({ id: 'c', take: { mediaObjectId: 'm' }, in: 1000, out: 3000, note: '', audio: 'keep', ...over })
  test('speed and a held frame set a clip\'s span; a dissolve overlaps the clip before', () => {
    expect(clipSpanMs(clip({ speed: 2, holdMs: 500 }))).toBe(1500)
    const edit: Edit = { mode: 'free', clips: [clip({ id: 'a' }), clip({ id: 'b', dissolveMs: 500 }), clip({ id: 'c', in: 0, out: 400, dissolveMs: 3000 })] }
    expect(editTimeline(edit).map(({ start, end, dissolveMs }) => ({ start, end, dissolveMs }))).toEqual([
      { start: 0, end: 2000, dissolveMs: 0 }, { start: 1500, end: 3500, dissolveMs: 500 }, { start: 3100, end: 3500, dissolveMs: 400 },
    ])
    expect(editDurationMs(edit)).toBe(3500)
  })
  test('timeline offsets and source times map through the speed, a held frame showing the out', () => {
    const slow = clip({ speed: 0.5, holdMs: 1000 })
    expect(sourceAtOffset(slow, 1000)).toBe(1500)
    expect(sourceAtOffset(slow, 4500)).toBe(3000)
    expect(offsetAtSource(slow, 2000)).toBe(2000)
  })
  test('the fields are bounded and optional', () => {
    expect(EditClipSchema.safeParse(clip({ reframe: { zoom: 2, x: 0.2, y: 0.8 }, speed: 0.5, holdMs: 800, audioShiftMs: -400, dissolveMs: 300 })).success).toBe(true)
    expect(EditClipSchema.safeParse(clip({ speed: 8 })).success).toBe(false)
    expect(EditClipSchema.safeParse(clip({ reframe: { zoom: 0.5, x: 0.5, y: 0.5 } })).success).toBe(false)
  })
  test('editing facts state what each operation does, in both languages', () => {
    expect(editingFacts('en')).toHaveLength(editingFacts('zh-Hans').length)
    for (const name of ['reframe', 'speed', 'holdMs', 'audioShiftMs', 'dissolveMs']) expect(editingFactsText('en')).toContain(name)
  })
})

describe('watching (design 40 §4)', () => {
  test('a take range is in milliseconds; a legacy range in seconds is read as what it meant', () => {
    expect(WatchTargetSchema.parse({ take: 'media_1', rangeMs: [1200, 4800] })).toEqual({ take: 'media_1', rangeMs: [1200, 4800] })
    expect(WatchTargetSchema.parse({ take: 'media_1', range: [1.2, 4.8] })).toEqual({ take: 'media_1', rangeMs: [1200, 4800] })
  })
  test('an observed field given as a list or an object is kept as text', () => {
    expect(observedTextOf(['two people', 'a table'])).toBe('two people；a table')
    expect(observedTextOf({ left: 'man', right: 'woman' })).toContain('left：man')
    expect(observedTextOf('plain')).toBe('plain')
  })
})
