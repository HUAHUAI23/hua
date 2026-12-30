import { expect, test } from 'bun:test'
import { addMaterial, cutPosition, groupMedia, nextCut, type Material } from './studio-media'
import type { Edit } from '@mina/contracts/modules/production/edit-protocol'

const item = (media: string): Material => ({
  media,
  node: 'n',
  task: 't' + media,
  output: 0,
  kind: 'video',
  missing: false,
  duration: 3,
})
const group = groupMedia([item('a'), item('b')], {}, new Map([['n', { title: 'Scene 1', id: 's' }]]), () => true, true)[0]!
const source = group.items[0]!
const base: Edit = {
  mode: 'free',
  clips: ['a', 'b'].map((id) => ({
    id,
    take: { mediaObjectId: id },
    in: 0,
    out: 2000,
    note: '',
    audio: 'keep',
    dissolveMs: 500,
  })),
}
test('version numbering is stable across filtering and reverse order', () => {
  expect(group.items.map((i) => i.version)).toEqual([2, 1])
  expect(groupMedia([item('a'), item('b')], {}, new Map(), (i) => i.media === 'b', false)[0]?.items[0]?.version).toBe(2)
  expect(group.title).toBe('Scene 1')
})
test('drop and cut navigation follow actual transition starts', () => {
  expect(cutPosition(base, 1550)).toEqual({ index: 1, at: 1500 })
  expect(nextCut(base, 1500, 1)).toBe(3500)
  expect(nextCut(base, 1500, -1)).toBe(0)
  const edit = addMaterial(base, source, 'video', 1460)
  const inserted = edit.clips[1]!
  expect([inserted.take.mediaObjectId, inserted.take.nodeId, inserted.shotId, inserted.out]).toEqual(['b', 'n', 's', 3000])
  expect(base.clips).toHaveLength(2)
  expect(addMaterial(base, source, 'video', 3500).clips.at(-1)?.out).toBe(3000)
  expect(addMaterial(base, source, 'video', 0).clips[0]?.out).toBe(3000)
})
test('replacement retains clip identity and clamps to the shorter source', () => {
  const replaced = addMaterial(base, { ...source, duration: 990 }, 'video', 0, 'a').clips[0]!
  expect([replaced.id, replaced.in, replaced.out, replaced.take.mediaObjectId]).toEqual(['a', 0, 990, 'b'])
  expect(addMaterial(base, { ...source, duration: 0 }, 'video', 0)).toBe(base)
  expect(addMaterial(base, source, 'video', 0, 'deleted')).toBe(base)
})
test('audio lands at the dropped time and never reuses a populated track', () => {
  const first = addMaterial(base, source, 'audio', 234.7)
  first.audioRegions![0]!.trackId = '2'
  expect(addMaterial(first, source, 'audio', 1200).audioRegions?.map((r) => [r.trackId, r.startMs])).toEqual([
    ['2', 235],
    ['1', 1200],
  ])
})
