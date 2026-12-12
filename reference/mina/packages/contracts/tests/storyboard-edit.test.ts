import { describe, expect, test } from 'bun:test'

import {
  insertStoryboardShot,
  removeStoryboardShots,
  repairStoryboardShotIds,
  replaceStoryboardShot,
} from '../src/modules/series/storyboard-edit'
import { parseStoryboardProtocol } from '../src/modules/series/storyboard-protocol'

const storyboard = [
  '#shot 1 [sh_a1b2]',
  'duration: 12s',
  '---',
  'The rim of the cliff.',
  '',
  '#shot 2 [sh_c3d4]',
  'duration: 8s',
  '---',
  'The beach below.',
  '',
  '#shot 3 [sh_e5f6]',
  'duration: 6s',
  '---',
  'A gull turns.',
].join('\n')

const ids = (text: string) => parseStoryboardProtocol(text).value.map((shot) => shot.shotId)
const ordinals = (text: string) => parseStoryboardProtocol(text).value.map((shot) => shot.index)

describe('removeStoryboardShots', () => {
  test('drops the named blocks and renumbers what is left', () => {
    const result = removeStoryboardShots(storyboard, ['sh_c3d4'])

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(ids(result.content)).toEqual(['sh_a1b2', 'sh_e5f6'])
    expect(ordinals(result.content)).toEqual([1, 2])
    expect(result.content).toContain('A gull turns.')
    expect(result.content).not.toContain('The beach below.')
  })

  test('removes several at once', () => {
    const result = removeStoryboardShots(storyboard, ['sh_a1b2', 'sh_e5f6'])

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(ids(result.content)).toEqual(['sh_c3d4'])
    expect(ordinals(result.content)).toEqual([1])
  })

  test('refuses an id that is not in the document', () => {
    const result = removeStoryboardShots(storyboard, ['sh_zzzz'])

    expect(result.ok).toBe(false)
  })
})

describe('insertStoryboardShot', () => {
  test('does not silently append when the insertion anchor was deleted', () => {
    expect(insertStoryboardShot(storyboard, { afterShotId: 'sh_gone' }).ok).toBe(false)
  })
  test('inserts after the named shot with a fresh id', () => {
    const result = insertStoryboardShot(storyboard, {
      afterShotId: 'sh_a1b2',
      createId: () => 'sh_new1',
      draft: { body: 'A hand on the rope.', durationSeconds: 5 },
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.shotId).toBe('sh_new1')
    expect(ids(result.content)).toEqual(['sh_a1b2', 'sh_new1', 'sh_c3d4', 'sh_e5f6'])
    expect(ordinals(result.content)).toEqual([1, 2, 3, 4])
    expect(parseStoryboardProtocol(result.content).value[1]?.duration).toEqual({ kind: 'seconds', seconds: 5 })
  })

  test('appends when no anchor is given, and keeps the document valid', () => {
    const result = insertStoryboardShot(storyboard, { createId: () => 'sh_new2' })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(ids(result.content).at(-1)).toBe('sh_new2')
    expect(parseStoryboardProtocol(result.content).ok).toBe(true)
  })
})

describe('repairStoryboardShotIds', () => {
  test('reserves later intact identities before assigning a new missing marker', () => {
    const inserted = '#shot 0\nduration: 5s\n---\nNew opening.\n\n' + storyboard
    const repaired = repairStoryboardShotIds(storyboard, inserted, () => 'sh_new0')
    expect(ids(repaired.content)).toEqual(['sh_new0', 'sh_a1b2', 'sh_c3d4', 'sh_e5f6'])
  })
  test('puts back an id a hand edit deleted', () => {
    const edited = storyboard.replace('#shot 2 [sh_c3d4]', '#shot 2')
    const repaired = repairStoryboardShotIds(storyboard, edited, () => 'sh_mint1')

    expect(ids(repaired.content)).toEqual(['sh_a1b2', 'sh_c3d4', 'sh_e5f6'])
    expect(repaired).toMatchObject({ minted: 0, restored: 1 })
  })

  test('gives a copied block its own identity instead of leaving the document unreadable', () => {
    const copied = `${storyboard}\n\n#shot 4 [sh_a1b2]\nduration: 4s\n---\nA reprise.`
    const repaired = repairStoryboardShotIds(storyboard, copied, () => 'sh_mint2')

    expect(ids(repaired.content)).toEqual(['sh_a1b2', 'sh_c3d4', 'sh_e5f6', 'sh_mint2'])
    expect(parseStoryboardProtocol(repaired.content).ok).toBe(true)
    expect(repaired).toMatchObject({ minted: 1, restored: 0 })
  })

  test('leaves an untouched document byte for byte', () => {
    const repaired = repairStoryboardShotIds(storyboard, storyboard)

    expect(repaired.content).toBe(storyboard)
    expect(repaired).toMatchObject({ minted: 0, restored: 0 })
  })

  test('mints for a genuinely new block once the old ids are all claimed', () => {
    const added = `${storyboard}\n\n#shot 4\nduration: 4s\n---\nA new beat.`
    const repaired = repairStoryboardShotIds(storyboard, added, () => 'sh_mint3')

    expect(ids(repaired.content)).toEqual(['sh_a1b2', 'sh_c3d4', 'sh_e5f6', 'sh_mint3'])
    expect(repaired).toMatchObject({ minted: 1, restored: 0 })
  })
})

describe('edits against a storyboard that is already broken', () => {
  const broken = [
    '#shot 1 [sh_a1b2]',
    'duration: 12 秒',
    '---',
    '悬崖边缘。',
    '',
    '#shot 2 [sh_c3d4]',
    'duration: 8s',
    '---',
    '下方的沙滩。',
  ].join('\n')

  test('still inserts: the existing problem is not this edit to answer for', () => {
    const result = insertStoryboardShot(broken, { createId: () => 'sh_new3' })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.content).toContain('[sh_new3]')
    expect(result.content).toContain('duration: 12 秒')
  })

  test('still deletes, and deleting the malformed block repairs the document', () => {
    const result = removeStoryboardShots(broken, ['sh_a1b2'])

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(parseStoryboardProtocol(result.content).ok).toBe(true)
  })

  test('allows deleting the last shot and then starting a new storyboard', () => {
    const result = removeStoryboardShots('#shot 1 [sh_a1b2]\nduration: 6s\n---\nOnly one.', ['sh_a1b2'])

    expect(result).toEqual({ content: '', ok: true })
    if (!result.ok) return
    const inserted = insertStoryboardShot(result.content, { createId: () => 'sh_new4' })
    expect(inserted.ok).toBe(true)
    if (inserted.ok) expect(parseStoryboardProtocol(inserted.content).value).toHaveLength(1)
  })
})

describe('replaceStoryboardShot', () => {
  test('does not let pasted protocol create extra shots through the body editor', () => {
    expect(replaceStoryboardShot(storyboard, 'sh_a1b2', { body: 'A.\n\n#shot 2 [sh_new1]\n---\nB.' }).ok).toBe(false)
    expect(replaceStoryboardShot(storyboard, 'sh_a1b2', { body: 'A.', title: 'Title\n---\nInjected' }).ok).toBe(false)
  })
  test('rewrites one block and leaves identity, position and neighbours alone', () => {
    const result = replaceStoryboardShot(storyboard, 'sh_c3d4', {
      body: '浪打在礁石上，镜头缓缓上摇。',
      durationSeconds: 9,
      title: '沙滩',
    })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    const shots = parseStoryboardProtocol(result.content).value
    expect(shots.map((shot) => shot.shotId)).toEqual(['sh_a1b2', 'sh_c3d4', 'sh_e5f6'])
    expect(shots.map((shot) => shot.index)).toEqual([1, 2, 3])
    expect(shots[1]).toMatchObject({
      body: '浪打在礁石上，镜头缓缓上摇。',
      duration: { kind: 'seconds', seconds: 9 },
      title: '沙滩',
    })
    expect(shots[0]?.body).toBe('The rim of the cliff.')
    expect(shots[2]?.body).toBe('A gull turns.')
  })

  test('writes the system default when no duration is given', () => {
    const result = replaceStoryboardShot(storyboard, 'sh_a1b2', { body: 'A.' })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(parseStoryboardProtocol(result.content).value[0]?.duration).toEqual({ kind: 'default' })
  })

  test('refuses an id the document does not have', () => {
    expect(replaceStoryboardShot(storyboard, 'sh_zzzz', { body: 'A.' }).ok).toBe(false)
  })
})
