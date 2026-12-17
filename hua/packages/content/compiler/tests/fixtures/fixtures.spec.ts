/** Standalone verification tests for CHN compiler reference and slot regression fixtures. */

import { describe, expect, test } from 'vitest'
import {
  COMPILER_FIXTURE_FILES,
  loadAllCompilerFixtureDatasets,
  loadCompilerFixtureDataset,
  validateCompilerFixtureDataset,
} from './loader.ts'
import type { CompilerFixtureCase } from './types.ts'

function allCases(): readonly CompilerFixtureCase[] {
  return loadAllCompilerFixtureDatasets().flatMap(dataset => dataset.cases)
}

describe('CHN compiler regression fixtures', () => {
  test('reads and validates every fixture dataset deterministically', () => {
    const first = loadAllCompilerFixtureDatasets()
    const second = loadAllCompilerFixtureDatasets()

    expect(first).toHaveLength(COMPILER_FIXTURE_FILES.length)
    expect(second).toEqual(first)

    const ids = first.flatMap(dataset => dataset.cases.map(item => item.id))
    expect(new Set(ids).size).toBe(ids.length)
  })

  test('covers same-name characters, variants, uploads, voice binding, and continuation', () => {
    const dataset = loadCompilerFixtureDataset('references.fixtures.json')
    const byCategory = new Map(dataset.cases.map(item => [item.category, item]))

    const sameName = byCategory.get('same_name_characters')
    expect(sameName).toBeDefined()
    expect(sameName?.assets.filter(asset => asset.name === '林岚')).toHaveLength(2)
    expect(new Set(sameName?.assets.map(asset => asset.refKey)).size).toBe(2)

    const variantCase = byCategory.get('variant_resolution')
    expect(variantCase).toBeDefined()
    expect(variantCase?.graphInsertable).toBe(false)
    expect(variantCase?.shots.some(shot => shot.expected.issues.some(issue => issue.code === 'state_substituted'))).toBe(true)
    expect(variantCase?.shots.some(shot => shot.expected.blockedRefs.length > 0)).toBe(true)

    const uploadsCase = byCategory.get('uploads')
    expect(uploadsCase).toBeDefined()
    expect(uploadsCase?.uploads.some(upload => upload.authorized && upload.kind === 'video')).toBe(true)
    expect(uploadsCase?.uploads.some(upload => !upload.authorized)).toBe(true)
    expect(uploadsCase?.graphInsertable).toBe(false)

    const voiceCase = byCategory.get('voice_binding')
    expect(voiceCase).toBeDefined()
    expect(voiceCase?.shots[0]?.expected.mediaSlots.some(slot => slot.slot === 'referenceAudios')).toBe(true)
    expect(voiceCase?.shots[1]?.expected.mediaSlots.some(slot => slot.slot === 'referenceAudios')).toBe(false)

    const continuationCase = byCategory.get('continuation_and_keyframe')
    expect(continuationCase).toBeDefined()
    expect(continuationCase?.shots[0]?.expected.keyframeNode?.key).toBe('sh_cont_01-keyframe')
    expect(continuationCase?.shots[1]?.expected.mediaSlots[0]?.source).toEqual({
      type: 'shot_output',
      shotId: 'sh_cont_01',
      role: 'last_frame',
    })
    expect(continuationCase?.shots[2]?.expected.renderedPromptContains).toContain('上一镜的最后一帧')
    expect(continuationCase?.graphValidationCases?.map(item => item.expectedErrorCode)).toEqual([
      'duplicate_shot_id',
      'missing_predecessor_shot',
      'continuation_cycle',
    ])
  })

  test('covers bilingual slot ordering, overflow blocking, duration fallback, and mode fallback', () => {
    const dataset = loadCompilerFixtureDataset('slots-and-capabilities.fixtures.json')
    const cases = dataset.cases

    const zhSlots = cases.find(item => item.id === 'bilingual-slot-order-zh-hans')
    const enSlots = cases.find(item => item.id === 'bilingual-slot-order-en')
    expect(zhSlots?.locale).toBe('zh-Hans')
    expect(enSlots?.locale).toBe('en')
    expect(zhSlots?.shots[0]?.expected.promptMentions.map(item => item.token)).toEqual([
      '图1',
      '图2',
      '图3',
      '视频1',
      '音频1',
    ])
    expect(enSlots?.shots[0]?.expected.promptMentions.map(item => item.token)).toEqual([
      'image1',
      'image2',
      'video1',
      'audio1',
    ])

    const overflow = cases.find(item => item.id === 'slot-overflow-blocking')
    expect(overflow?.graphInsertable).toBe(false)
    expect(overflow?.shots.every(shot => shot.expected.status === 'blocked' && shot.expected.blockedRefs.length > 0)).toBe(true)
    expect(overflow?.shots[0]?.expected.mediaSlots).toHaveLength(9)
    expect(overflow?.shots[0]?.expected.blockedRefs).toEqual([
      { refKey: 'img_10', reason: 'reference_image_cap_exceeded' },
    ])

    const duration = cases.find(item => item.id === 'duration-fallback-and-precedence')
    expect(duration?.shots.map(shot => [shot.input.shotId, shot.expected.durationSeconds])).toEqual([
      ['sh_dur_over_max', 15],
      ['sh_dur_under_min', 4],
      ['sh_dur_storyboard_wins', 13],
      ['sh_dur_default', 5],
    ])
    expect(duration?.shots[0]?.expected.adjustments).toContainEqual({
      code: 'duration_clamped',
      from: 20,
      to: 15,
    })

    const modeFallback = cases.find(item => item.id === 'mode-fallback-and-unsupported-seedance-15-pro')
    expect(modeFallback?.graphInsertable).toBe(false)
    expect(modeFallback?.shots[0]?.expected.mode).toBe('first_frame')
    expect(modeFallback?.shots[0]?.expected.durationSeconds).toBe(12)
    expect(modeFallback?.shots[1]?.expected.status).toBe('blocked')
  })

  test('rejects invalid fixture datasets that violate schema or cross-field invariants', () => {
    const valid = loadCompilerFixtureDataset('references.fixtures.json')
    const baseCase = valid.cases[0]
    expect(baseCase).toBeDefined()
    if (!baseCase) return

    // Wrong graphInsertable vs shot insertable
    expect(() => validateCompilerFixtureDataset({
      ...valid,
      cases: [{ ...baseCase, graphInsertable: false }],
    })).toThrow(/graphInsertable/)

    // Locale-mismatched promptMention token
    const firstShot = baseCase.shots[0]
    expect(firstShot).toBeDefined()
    if (!firstShot) return
    expect(() => validateCompilerFixtureDataset({
      ...valid,
      cases: [{
        ...baseCase,
        shots: [{
          ...firstShot,
          expected: {
            ...firstShot.expected,
            promptMentions: [{ slotKey: 'slot-image-1', token: 'image1' }],
          },
        }],
      }],
    })).toThrow(/does not match locale/)

    // Out-of-bounds durationSeconds
    expect(() => validateCompilerFixtureDataset({
      ...valid,
      cases: [{
        ...baseCase,
        shots: [{
          ...firstShot,
          expected: {
            ...firstShot.expected,
            durationSeconds: 99,
          },
        }],
      }],
    })).toThrow(/outside model bounds/)
  })

  test('every fixture case records a valid model profile and non-empty shots', () => {
    const cases = allCases()
    expect(cases.length).toBeGreaterThanOrEqual(9)
    for (const item of cases) {
      expect(item.modelProfile.modelKey).toMatch(/^volcengine:video:/)
      expect(item.shots.length).toBeGreaterThan(0)
    }
  })
})
