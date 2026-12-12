import { describe, expect, test } from 'bun:test'
import type { StoryboardIntent } from '../../core/context/storyboard-intent'
import { validatedStoryboardTargets } from './storyboard-routing'

const ids = ['sh_a1b2', 'sh_c3d4', 'sh_e5f6']
const decision = (patch: Partial<StoryboardIntent> = {}): StoryboardIntent => ({
  operation: 'revise_storyboard', scope: 'selected_shots', targetShotIds: ['sh_c3d4'], referenceShotIds: [],
  episode: 'current', certainty: 'clear', question: '', ...patch,
})

describe('classified storyboard scope validation', () => {
  test('reference shots are not edit targets', () => {
    expect(validatedStoryboardTargets(decision({ referenceShotIds: ['sh_a1b2'] }), ids, [])).toEqual(['sh_c3d4'])
  })
  test('exclusions resolved by the classifier preserve catalog order', () => {
    expect(validatedStoryboardTargets(decision({ targetShotIds: ['sh_e5f6', 'sh_a1b2'] }), ids, [])).toEqual(['sh_a1b2', 'sh_e5f6'])
  })
  test('whole table and bound nodes expand from distinct authoritative catalogs', () => {
    expect(validatedStoryboardTargets(decision({ scope: 'all_storyboard', targetShotIds: [] }), ids, [ids[0]!])).toEqual(ids)
    expect(validatedStoryboardTargets(decision({ scope: 'all_bound_videos', targetShotIds: [] }), ids, [ids[0]!])).toEqual([ids[0]!])
  })
  test.each([
    { targetShotIds: ['sh_gone'] }, { targetShotIds: [] }, { targetShotIds: ['sh_a1b2', 'sh_a1b2'] },
    { referenceShotIds: ['sh_gone'] }, { referenceShotIds: ['sh_c3d4'] },
    { scope: 'all_storyboard', targetShotIds: [], referenceShotIds: ['sh_a1b2'] },
    { certainty: 'uncertain' }, { episode: 'other' },
    { scope: 'none' }, { scope: 'all_storyboard' }, { operation: 'discuss' },
  ] as Partial<StoryboardIntent>[])('invalid scope never widens into all shots: %j', patch => {
    expect(validatedStoryboardTargets(decision(patch), ids, [])).toBeUndefined()
  })
  test.each([{ bindings: [] }, { bindings: ['sh_gone'] }, { bindings: ['sh_a1b2', 'sh_a1b2'] }])('bulk rejects missing, orphan or duplicate bindings: %j', ({ bindings }) => {
    expect(validatedStoryboardTargets(decision({ scope: 'all_bound_videos', targetShotIds: [] }), ids, bindings)).toBeUndefined()
  })
})
