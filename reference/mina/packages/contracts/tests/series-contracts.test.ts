import { describe, expect, test } from 'bun:test'

import {
  createStoryboardShotId,
  ensureStoryboardShotIds,
  mergeStoryboardByShotId,
  normalizeStoryboardText,
  parseStoryboardProtocol,
  readDurationValue,
  StoryboardShotIdRegex,
} from '../src/modules/series/storyboard-protocol'
import { ShotRefSchema } from '../src/modules/series/episode.schemas'
import { ScriptBatchSchema } from '../src/modules/series/script-batch.schemas'
import { ChatDocumentPartSchema } from '../src/modules/chat/chat.schemas'
import { StoryDocumentSchema } from '../src/modules/series/story-document.schemas'
import {
  applyStoryDocumentProposalDecisions,
  computeStoryDocumentDiff,
  mergeStoryDocumentThreeWay,
} from '../src/modules/series/document-diff'

describe('storyboard protocol parser', () => {
  test('parses shots with stable ids, duration, and title', () => {
    const result = parseStoryboardProtocol([
      '#shot 1 [sh_a1b2] - Opening',
      'duration: 12s',
      '---',
      'Cliff edge, storm clouds. @char_hero stands at the rim.',
      '',
      '#shot 2 [sh_c3d4]',
      'duration: default',
      '---',
      'The beach below.',
    ].join('\n'))
    expect(result.ok).toBe(true)
    expect(result.value).toHaveLength(2)
    expect(result.value?.[0]).toMatchObject({
      duration: { kind: 'seconds', seconds: 12 },
      index: 1,
      shotId: 'sh_a1b2',
      title: 'Opening',
    })
    expect(result.value?.[1]).toMatchObject({
      duration: { kind: 'default' },
      index: 2,
      shotId: 'sh_c3d4',
    })
  })

  test('tolerates rows without an id (hand edits never invalidate the document)', () => {
    const result = parseStoryboardProtocol('#shot 1\nduration: 3s\n---\nBody text.')
    expect(result.ok).toBe(true)
    expect(result.value?.[0]?.shotId).toBeUndefined()
  })

  test('rejects duplicate shot ids', () => {
    const result = parseStoryboardProtocol([
      '#shot 1 [sh_dup1]',
      '---',
      'A.',
      '#shot 2 [sh_dup1]',
      '---',
      'B.',
    ].join('\n'))
    expect(result.ok).toBe(false)
    expect(result.errors.some((error) => error.code === 'duplicate_shot_id')).toBe(true)
  })

  test('keeps the shots it can read when one block is malformed', () => {
    const result = parseStoryboardProtocol([
      '#shot 1 [sh_a1b2]',
      'duration: a while',
      '---',
      'The rim of the cliff.',
      '',
      '#shot 2 [sh_c3d4]',
      'duration: 8s',
      '---',
      'The beach below.',
    ].join('\n'))

    // An unreadable duration falls back to the default and is reported, never refused.
    expect(result.ok).toBe(true)
    expect(result.warnings.map((warning) => warning.code)).toEqual(['invalid_duration'])
    expect(result.warnings[0]?.line).toBe(2)
    expect(result.value.map((shot) => shot.shotId)).toEqual(['sh_a1b2', 'sh_c3d4'])
    expect(result.value[0]?.duration).toEqual({ kind: 'default' })
  })

  test('reads durations the way people write them', () => {
    for (const [value, seconds] of [['12 秒', 12], ['5.5s', 6], ['约8秒', 8], ['4-6秒', 5], ['7 s', 7], ['9', 9]] as const) {
      const result = parseStoryboardProtocol(`#shot 1 [sh_a1b2]\n时长：${value}\n---\nA.`)
      expect(result.ok).toBe(true)
      expect(result.value[0]?.duration).toEqual({ kind: 'seconds', seconds })
    }
    expect(readDurationValue('默认')).toEqual({ kind: 'default' })
    expect(readDurationValue('soon')).toBeUndefined()
  })

  test('reads a block whose delimiter is missing rather than dropping it', () => {
    const result = parseStoryboardProtocol('#shot 1 [sh_a1b2]\nduration: 6s\nThe rim of the cliff.')

    expect(result.ok).toBe(true)
    expect(result.warnings.map((warning) => warning.code)).toEqual(['missing_delimiter'])
    expect(result.value).toHaveLength(1)
    expect(result.value[0]?.body).toBe('The rim of the cliff.')
    expect(result.value[0]?.duration).toEqual({ kind: 'seconds', seconds: 6 })
  })

  test('keeps header lines that are not settings as shot text', () => {
    const result = parseStoryboardProtocol('#shot 1 [sh_a1b2]\nduration: 6s\n景别: 近景\n---\nA.')
    expect(result.ok).toBe(true)
    expect(result.value[0]?.body).toBe('景别: 近景\nA.')
  })

  test('a preface before the first shot is a warning, a deleted header is an error', () => {
    const preface = parseStoryboardProtocol('以下是本集分镜：\n\n#shot 1 [sh_a1b2]\n---\nA.')
    expect(preface.ok).toBe(true)
    expect(preface.warnings.map((warning) => warning.code)).toEqual(['preamble'])
  })

  test('keeps a duplicated block as an unbound row', () => {
    const result = parseStoryboardProtocol([
      '#shot 1 [sh_dup1]',
      '---',
      'A.',
      '#shot 2 [sh_dup1]',
      '---',
      'B.',
    ].join('\n'))

    expect(result.value).toHaveLength(2)
    expect(result.value[0]?.shotId).toBe('sh_dup1')
    // The copy loses the contested identity instead of the whole document losing its shots.
    expect(result.value[1]?.shotId).toBeUndefined()
  })

  test('reports a header buried in markup instead of losing its block', () => {
    const result = parseStoryboardProtocol([
      '**#shot 1 [sh_a1b2]**',
      'duration: 6s',
      '---',
      'A.',
      '',
      '#shot 2 [sh_c3d4]',
      'duration: 6s',
      '---',
      'B.',
    ].join('\n'))

    expect(result.errors.map((error) => error.code)).toEqual(['unanchored_shot_header'])
    expect(result.errors[0]?.line).toBe(1)
    // Where text enters the pipeline, the dressed-up header is written in canonical form.
    const normalized = parseStoryboardProtocol(normalizeStoryboardText([
      '**#shot 1 [SH_A1B2]**', 'duration: 6s', '---', 'A.', '', '### 镜头 2：海滩', '---', 'B.', '', '- #shot3', '---', 'C.',
    ].join('\n')))
    expect(normalized.ok).toBe(true)
    expect(normalized.value.map((shot) => [shot.index, shot.shotId, shot.title])).toEqual([[1, 'sh_a1b2', undefined], [2, undefined, '海滩'], [3, undefined, undefined]])
    const canonical = '#shot 1 [sh_a1b2] - Cliff\nduration: 6s\n---\nA.'
    expect(normalizeStoryboardText(canonical)).toBe(canonical)
  })

  test('leaves a shot mentioned inside prose alone', () => {
    const result = parseStoryboardProtocol([
      '#shot 1 [sh_a1b2]',
      'duration: 6s',
      '---',
      'Continues the move from #shot 4 without a cut.',
    ].join('\n'))

    expect(result.ok).toBe(true)
  })

  test('reports a damaged shot header instead of silently absorbing it into the previous body', () => {
    const result = parseStoryboardProtocol('#shot 1 [sh_a1b2]\n---\nA.\n\n#shot two [sh_c3d4]\n---\nB.')
    expect(result.ok).toBe(false)
    expect(result.errors).toMatchObject([{ code: 'invalid_shot_header', line: 5 }])
    expect(result.value[0]?.body).toContain('B.')
  })

  test('strips a surrounding code fence', () => {
    const result = parseStoryboardProtocol('```text\n#shot 1 [sh_ab12]\n---\nBody.\n```')
    expect(result.ok).toBe(true)
    expect(result.value?.[0]?.shotId).toBe('sh_ab12')
  })

  test('reports deleted headers before the first shot and inside another shot', () => {
    const first = '#shot 1 [sh_a1b2]\nduration: 6s\n---\nFirst.'
    const second = '#shot 2 [sh_c3d4]\nduration: 6s\n---\nSecond.'
    for (const content of [
      `${first.replace('#shot 1', '')}\n\n${second}`,
      `${first}\n\n${second.replace('#shot 2 [sh_c3d4]\n', '')}`,
      `${first}\n\n${second.replace('#shot 2', '')}`,
    ]) {
      expect(parseStoryboardProtocol(content).ok).toBe(false)
      expect(parseStoryboardProtocol(content).errors.some(error => error.code === 'invalid_shot_header')).toBe(true)
    }
  })

  test('keeps legacy no-id documents parseable with an unreadable duration reported', () => {
    const result = parseStoryboardProtocol('#shot 1\nduration: nope\n---\nBody.')
    expect(result.ok).toBe(true)
    expect(result.warnings[0]?.code).toBe('invalid_duration')
  })
})

describe('ensureStoryboardShotIds', () => {
  test('backfills missing ids and preserves existing ones', () => {
    let counter = 0
    const text = [
      '#shot 1 [sh_keep]',
      '---',
      'A.',
      '#shot 2',
      'duration: 5s',
      '---',
      'B.',
    ].join('\n')
    const filled = ensureStoryboardShotIds(text, () => `sh_new${counter += 1}`)
    expect(filled).toContain('#shot 1 [sh_keep]')
    expect(filled).toContain('#shot 2 [sh_new1]')
    const parsed = parseStoryboardProtocol(filled)
    expect(parsed.ok).toBe(true)
  })

  test('keeps titles after the header when backfilling', () => {
    const filled = ensureStoryboardShotIds('#shot 3 - Finale\n---\nEnd.', () => 'sh_zz99')
    expect(filled).toContain('#shot 3 [sh_zz99] - Finale')
  })

  test('generated ids match the grammar', () => {
    for (let index = 0; index < 20; index += 1) {
      expect(createStoryboardShotId()).toMatch(StoryboardShotIdRegex)
    }
  })
})

describe('mergeStoryboardByShotId', () => {
  test('scoped continuations cannot attach to unrelated shots or precede the target', () => {
    const first = '#shot 1 [sh_a1b2]\n---\nFirst.'
    const second = '#shot 2 [sh_c3d4]\n---\nSecond.'
    const added = '#shot 3 [sh_e5f6]\n---\nContinuation.'
    const current = `${first}\n\n${second}`
    for (const response of [`${added}\n\n${first}`, `${first}\n\n${second}\n\n${added}`]) {
      expect(mergeStoryboardByShotId(current, response, ['sh_a1b2'], { allowTargetedSplits: true }).outcome).toBe('invalid')
    }
    const result = mergeStoryboardByShotId(current, `${first}\n\n${added}`, ['sh_a1b2'], { allowTargetedSplits: true })
    expect(result).toMatchObject({ outcome: 'merged', content: `${first}\n\n${added.replace('#shot 3', '#shot 2')}\n\n${second.replace('#shot 2', '#shot 3')}` })
  })
  test('targeted revision preserves neighbours and numbering even when the model edits them', () => {
    const current = '#shot 1 [sh_a1b2]\n---\nKeep exactly.\n\n#shot 2 [sh_c3d4]\n---\nPlaceholder.'
    const response = '#shot 8 [sh_a1b2]\n---\nUnrequested edit.\n\n#shot 9 [sh_c3d4]\n---\nNew shot.'
    const result = mergeStoryboardByShotId(current, response, ['sh_c3d4'])
    expect(result.outcome).toBe('merged')
    if (result.outcome !== 'merged') return
    expect(result.content).toBe(current.replace('Placeholder.', 'New shot.'))
    expect(result.changes.map((change) => change.shotId)).toEqual(['sh_c3d4'])
  })

  test('targeted revision refuses a missing target instead of reporting success', () => {
    const current = '#shot 1 [sh_a1b2]\n---\nKeep.'
    expect(mergeStoryboardByShotId(current, current, ['sh_none']).outcome).toBe('invalid')
    expect(mergeStoryboardByShotId(current, '#shot 1 [sh_none]\n---\nWrong id.', ['sh_a1b2']).outcome).toBe('invalid')
  })
  test('replaces only returned shot blocks and preserves all other text byte-for-byte', () => {
    const current = [
      '#shot 1 [sh_a1b2]', 'duration: 3s', '---', 'Keep this exactly.', '',
      '#shot 2 [sh_c3d4]', 'duration: 5s', '---', 'Old body.', '',
      '#shot 3 [sh_e5f6]', 'duration: default', '---', 'Also unchanged.',
    ].join('\n')
    const changed = ['#shot 2 [sh_c3d4]', 'duration: 5s', '---', 'New body.'].join('\n')
    const result = mergeStoryboardByShotId(current, changed)
    expect(result.outcome).toBe('merged')
    if (result.outcome === 'merged') {
      expect(result.content).toBe(current.replace('Old body.', 'New body.'))
      expect(result.changes.map((item) => item.shotId)).toEqual(['sh_c3d4'])
    }
  })

  test('rejects differential blocks without stable ids', () => {
    const result = mergeStoryboardByShotId(
      '#shot 1 [sh_a1b2]\n---\nOld.',
      '#shot 1\n---\nNew.',
    )
    expect(result.outcome).toBe('invalid')
  })

  test('inserts split continuations after their source, renumbers ordinals and preserves stable identities', () => {
    const current = '#shot 1 [sh_a1b2]\n---\nLong dialogue.\n\n#shot 2 [sh_c3d4]\n---\nNext scene.'
    const split = '#shot 1 [sh_a1b2]\n---\nFirst half.\n\n#shot 2 [sh_e5f6]\n---\nSecond half.\n\n#shot 3 [sh_g7h8]\n---\nLast half.'
    const result = mergeStoryboardByShotId(current, split)
    expect(result.outcome).toBe('merged')
    if (result.outcome !== 'merged') throw new Error('expected merged storyboard')
    const shots = parseStoryboardProtocol(result.content).value!
    expect(shots.map(shot => shot.shotId)).toEqual(['sh_a1b2', 'sh_e5f6', 'sh_g7h8', 'sh_c3d4'])
    expect(shots.map(shot => shot.index)).toEqual([1, 2, 3, 4])
    expect(shots.at(-1)?.body).toBe('Next scene.')
    expect(result.changes.find(change => change.shotId === 'sh_e5f6')?.before).toBe('')
    expect(result.changes.find(change => change.shotId === 'sh_c3d4')?.after).toContain('#shot 4 [sh_c3d4]')
  })

  test('places leading new shots before the next known anchor, and standalone additions at the end', () => {
    const current = '#shot 1 [sh_a1b2]\n---\nKeep.\n\n#shot 2 [sh_c3d4]\n---\nOther.'
    const inserted = mergeStoryboardByShotId(current, '#shot 1 [sh_e5f6]\n---\nInsert.\n\n#shot 2 [sh_c3d4]\n---\nOther.')
    const appended = mergeStoryboardByShotId(current, '#shot 9 [sh_e5f6]\n---\nEnd.')
    if (inserted.outcome !== 'merged' || appended.outcome !== 'merged') throw new Error('expected merged storyboard')
    expect(parseStoryboardProtocol(inserted.content).value!.map(shot => shot.shotId)).toEqual(['sh_a1b2', 'sh_e5f6', 'sh_c3d4'])
    expect(parseStoryboardProtocol(appended.content).value!.map(shot => shot.shotId)).toEqual(['sh_a1b2', 'sh_c3d4', 'sh_e5f6'])
  })
})

describe('series schemas', () => {
  test('ShotRef requires the stable id grammar', () => {
    expect(ShotRefSchema.safeParse({ documentId: 'doc_1', shotId: 'sh_a1b2' }).success).toBe(true)
    expect(ShotRefSchema.safeParse({ documentId: 'doc_1', shotId: '3' }).success).toBe(false)
    expect(ShotRefSchema.safeParse({ episodeId: 'ep_1', shotId: 'sh_a1b2' }).success).toBe(false)
  })

  test('StoryDocument round-trips', () => {
    const parsed = StoryDocumentSchema.parse({
      id: 'doc_1',
      accountId: 'acc_1',
      scope: { id: 'proj_1', type: 'project' },
      docType: 'episode_script',
      episodeId: 'ep_1',
      title: 'Episode 1',
      format: 'screenplay',
      content: 'Scene 1.',
      version: 3,
      sourceChainKey: 'writing.episode_breakdown',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })
    expect(parsed.version).toBe(3)
  })

  test('ScriptBatch carries its editable document and compact AI continuity analysis', () => {
    const now = new Date().toISOString()
    const parsed = ScriptBatchSchema.parse({
      accountId: 'acc_1',
      batchIndex: 2,
      createdAt: now,
      document: {
        accountId: 'acc_1',
        batchId: 'batch_2',
        content: '第3集\n场景。',
        createdAt: now,
        docType: 'script_batch',
        format: 'screenplay',
        id: 'doc_2',
        scope: { id: 'proj_1', type: 'project' },
        title: '第二批剧本',
        updatedAt: now,
        version: 2,
      },
      id: 'batch_2',
      label: '第二批剧本',
      outline: [{ anchor: '第3集', level: 'episode', title: '新阶段' }],
      projectId: 'proj_1',
      startEpisodeNumber: 3,
      status: 'ready',
      summary: {
        continuityNotes: ['钥匙仍由主角保管'],
        episodes: [{ episodeNumber: 3, synopsis: '主角进入新阶段。', title: '新阶段' }],
        storySummary: '主角进入新阶段。',
      },
      updatedAt: now,
    })

    expect(parsed.document.batchId).toBe(parsed.id)
    expect(parsed.summary?.episodes[0]?.episodeNumber).toBe(3)
    expect(ScriptBatchSchema.safeParse({
      ...parsed,
      document: { ...parsed.document, batchId: 'another_batch' },
    }).success).toBe(false)
  })
})

describe('story document diff', () => {
  test('builds stable source hunks and Chinese inline tokens', () => {
    const input = {
      after: '# 第一场\n主角快步走进房间。\n对白。',
      before: '# 第一场\n主角走进房间。\n对白。',
      format: 'screenplay' as const,
      fromVersion: 3,
      toVersion: 4,
    }
    const first = computeStoryDocumentDiff(input)
    const second = computeStoryDocumentDiff(input)
    expect(first).toEqual(second)
    expect(first.stats.hunkCount).toBe(1)
    expect(first.hunks[0]?.semantic?.type).toBe('heading')
    expect(first.hunks[0]?.tokens.some((token) => token.type === 'insert' && token.value.includes('快步'))).toBe(true)
  })

  test('tags storyboard changes with stable shot identity', () => {
    const before = '#shot 1 [sh_ab12]\nduration: 12s\n---\n旧动作。'
    const after = '#shot 1 [sh_ab12]\nduration: 12s\n---\n新动作。'
    const diff = computeStoryDocumentDiff({ after, before, format: 'storyboard', fromVersion: 1, toVersion: 2 })
    expect(diff.hunks[0]?.semantic).toMatchObject({ id: 'sh_ab12', type: 'shot' })
  })

  test('applies accepted hunks and keeps rejected hunks from the base', () => {
    const baseContent = 'A\nB\nC\nD\n'
    const proposed = 'A\nB changed\nC\nD changed\n'
    const diff = computeStoryDocumentDiff({
      after: proposed,
      before: baseContent,
      format: 'screenplay',
      fromVersion: 1,
      toVersion: 2,
    })
    expect(diff.hunks).toHaveLength(2)
    const result = applyStoryDocumentProposalDecisions({
      baseContent,
      decisions: {
        [diff.hunks[0]!.id]: 'accepted',
        [diff.hunks[1]!.id]: 'rejected',
      },
      diff,
    })
    expect(result.content).toBe('A\nB changed\nC\nD\n')
  })

  test('three-way merges independent edits and reports overlapping edits', () => {
    expect(mergeStoryDocumentThreeWay({
      base: 'A\nB\nC\n',
      current: 'A current\nB\nC\n',
      format: 'screenplay',
      proposed: 'A\nB\nC proposed\n',
    })).toEqual({ content: 'A current\nB\nC proposed\n', outcome: 'merged' })

    const conflict = mergeStoryDocumentThreeWay({
      base: 'A\nB\n',
      current: 'A current\nB\n',
      format: 'screenplay',
      proposed: 'A proposed\nB\n',
    })
    expect(conflict.outcome).toBe('conflict')
    if (conflict.outcome === 'conflict') expect(conflict.conflicts).toHaveLength(1)
  })
})

describe('chat document landing', () => {
  test('keeps a durable proposal and hunk deep link in the assistant message', () => {
    const part = ChatDocumentPartSchema.parse({
      landing: {
        baseVersion: 2,
        documentId: 'doc_1',
        hunkIds: ['h_first'],
        kind: 'proposal',
        proposalId: 'proposal_1',
        stats: { addedChars: 4, addedLines: 1, deletedChars: 3, deletedLines: 1, hunkCount: 1 },
      },
      protocol: 'markdown',
      text: '# Revised scene',
      type: 'document',
    })
    expect(part.landing).toMatchObject({ documentId: 'doc_1', proposalId: 'proposal_1' })
  })
})
