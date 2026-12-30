import { describe, expect, test } from 'bun:test'
import type { GateRecord, JobRecord } from '../agent-kernel.repository'
import type { CapabilityPack, ReviewPart } from '../public/capability'
import { relevantJob, reviewDiff } from './review-batch'
import { sameReview } from './reviews'

describe('production review boundaries', () => {
  const scope = { permissionRevision: 3, objectiveId: 'goal', objectiveRevision: 1, controlRevision: 2 }
  const pack = {
    key: 'production',
    tools: [
      { name: 'watch', sideEffect: 'read', produces: [], requires: [], readsFor: (args: { kind: string }) => [args.kind] },
      { name: 'revise', sideEffect: 'write', produces: ['assets'], requires: [] },
    ],
  } as unknown as CapabilityPack
  test('previous reads cannot delay the current delivery, but writes and unknown legacy scopes remain conservative', () => {
    const read = { pack: 'production', tool: 'watch', args: { kind: 'assets' } } as unknown as JobRecord
    const previous = { ...scope, controlRevision: 1 }
    expect(relevantJob(pack, 'assets', read, scope)).toBe(true)
    expect(relevantJob(pack, 'assets', { ...read, scope }, scope)).toBe(true)
    expect(relevantJob(pack, 'shots', { ...read, scope }, scope)).toBe(false)
    expect(relevantJob(pack, 'assets', { ...read, scope: previous }, scope)).toBe(false)
    expect(relevantJob(pack, 'assets', { ...read, tool: 'revise', scope: previous }, scope)).toBe(true)
    expect(relevantJob(pack, 'assets', { ...read, tool: 'legacy' }, scope)).toBe(true)
    expect(relevantJob(pack, 'assets', { ...read, pack: 'other' }, scope)).toBe(false)
  })

  test('the current draft is compared with the accepted version, including removed entries and retained images', () => {
    const room: ReviewPart = { ref: 'room', label: '客厅', hash: 'old', hasMedia: true, mediaHash: 'same',
      fields: { description: 'a', name: 'room' }, refs: ['day', 'night'], parts: [
        { ref: 'day', label: '白天', hash: '1' }, { ref: 'night', label: '夜晚', hash: '2' },
      ] }
    const person = { ref: 'person', label: '人物', hash: 'p', refs: ['base'], hasMedia: false }
    const revised = { ...room, hash: 'new', parts: [room.parts![0]!, { ...room.parts![1]!, hash: '3' }] }
    expect(reviewDiff([room, person], [revised, person])).toEqual({
      refs: ['night'], changes: { unchanged: 1, total: 1, items: [
        { type: 'modified', ref: 'room', label: '客厅', parts: ['夜晚'], retainsMedia: true },
      ] },
    })
    const renamed = { ...revised, label: '起居室', fields: { description: 'b', name: 'room' } }
    expect(reviewDiff([room, person], [renamed])).toMatchObject({
      refs: ['day', 'night'], changes: { unchanged: 0, total: 2, items: [
        { type: 'modified', previous: '客厅', fields: ['description'], parts: ['夜晚'] },
        { type: 'removed', ref: 'person' },
      ] },
    })
    expect(reviewDiff([room], [room])).toEqual({ refs: [], changes: { unchanged: 1, total: 0, items: [] } })
  })

  test('the old image identity is valid only on an exact match with an explicit decision', () => {
    const artifact = { pack: 'production', kind: 'assets', hash: 'legacy' }
    const gate = { status: 'approved', payload: { artifact } } as GateRecord
    const current = { ...artifact, hash: 'images', legacyHash: 'legacy' }
    expect(sameReview(gate, current)).toBe(true)
    expect(sameReview(gate, { ...current, legacyHash: 'different' })).toBe(false)
    expect(sameReview(gate, { ...current, version: 2 })).toBe(false)
    expect(sameReview({ ...gate, resolution: { byMessage: true } }, current)).toBe(false)
  })
})
