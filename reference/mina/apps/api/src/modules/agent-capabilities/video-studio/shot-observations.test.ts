import { describe, expect, test } from 'bun:test'
import type { ShotFact, WorkspaceOverview } from './ports'
import { observationAffectsShots } from './shot-observations'

const room: ShotFact = { id: 's1', index: 1, title: 'Interior', target: 'n1', status: 'ready', refs: ['room'] }
const person: ShotFact = { id: 's2', index: 2, title: 'Closeup', target: 'n2', status: 'ready', refs: ['person_day'] }
const view = (shots: ShotFact[]): WorkspaceOverview => ({
  assets: ['room', 'person'].map(ref => ({ ref, name: ref, type: 'object',
    states: [{ ref: ref + '_day', title: 'Day', bound: 'img_' + ref, images: 1 }] })),
  shots,
})

describe('observations that may change a shot decision', () => {
  test('asset aliases, state refs, bound images and a mixed selection all resolve to their owner', () => {
    const needs = (shot: ShotFact, refs = ['room_day']) =>
      observationAffectsShots(view([shot]), 'compile_shots', { scope: 'all' }, refs, false)
    expect(needs(room)).toBeTrue()
    expect(needs({ ...room, refs: ['img_room'] })).toBeTrue()
    expect(needs({ ...person, bound: [{ ref: 'room_day', media: 'm1' }] })).toBeTrue()
    expect(needs({ ...person, bound: [{ ref: 'person', media: 'm2', image: 'img_room' }] })).toBeTrue()
    expect(needs({ ...person, bound: [{ ref: 'person', media: 'none', missing: true }] })).toBeTrue()
    expect(needs({ ...person, bound: [{ ref: 'person', media: 'm2', image: 'img_person' }] })).toBeFalse()
    const ambiguous = view([{ ...person, refs: ['img_room'] }])
    ambiguous.assets[1]!.states[0]!.bound = 'img_room'
    expect(observationAffectsShots(ambiguous, 'compile_shots', { scope: 'all' }, ['room'], false)).toBeTrue()
    expect(needs(person)).toBeFalse()
    expect(needs(person, ['room_day', 'person'])).toBeTrue()
    expect(needs({ ...person, refs: ['missing'] })).toBeTrue()
    expect(needs({ ...person, refs: [], unreferenced: true })).toBeTrue()
    expect(needs(person, ['missing'])).toBeTrue()
  })

  test('selection is narrow for work and includes the whole compiled version for review', () => {
    const scope = view([room, person])
    const forPerson = { scope: 'revise', shots: ['s2'] }
    expect(observationAffectsShots(scope, 'compile_shots', forPerson, ['room'], false)).toBeFalse()
    expect(observationAffectsShots(scope, 'compile_shots', forPerson, ['room'], true)).toBeTrue()
    expect(observationAffectsShots(scope, 'generate_shot_videos', { shots: ['s2'] }, ['room'], false)).toBeFalse()
    expect(observationAffectsShots(scope, 'generate_shot_videos', { shots: 'missing' }, ['room'], false)).toBeTrue()
    expect(observationAffectsShots(scope, 'compile_shots', { scope: 'all', shots: ['missing'] }, ['room'], false)).toBeTrue()
    const partial = view([{ ...room, stale: true }, { ...person, status: 'not_compiled' }])
    expect(observationAffectsShots(partial, 'compile_shots', { scope: 'missing' }, ['room'], false)).toBeFalse()
    expect(observationAffectsShots(partial, 'compile_shots', { scope: 'stale' }, ['room'], false)).toBeTrue()
  })

  test('a continuation can depend on a watched asset in an earlier shot', () => {
    const scope = view([room, { ...person, continues: { shot: 's1' } }])
    for (const tool of ['compile_shots', 'generate_shot_videos']) {
      expect(observationAffectsShots(scope, tool, { shots: ['s2'], scope: 'revise' }, ['room_day'], false)).toBeTrue()
    }
  })
})
