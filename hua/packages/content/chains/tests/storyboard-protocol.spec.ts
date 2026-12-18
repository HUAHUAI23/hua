/** 分镜固定读写格式、重复镜号与接续校验、以及手改稿往返编辑的单元测试。 */
import {
  createStoryboardShotId,
  ensureStoryboardShotIds,
  formatStoryboardDocument,
  insertStoryboardShot,
  MAX_STORYBOARD_CHARS,
  mergeStoryboardByShotId,
  normalizeStoryboardText,
  parseStoryboardDocument,
  parseStoryboardOutput,
  readStoryboardContinuation,
  readStoryboardDuration,
  removeStoryboardShots,
  renumberStoryboardShots,
  repairStoryboardShotIds,
  replaceStoryboardShot,
} from '@hua/chains'
import { parseShotText } from '@hua/compiler'
import { ShotIdSchema } from '@hua/contracts'
import { describe, expect, it } from 'vitest'

const canonicalBoard = [
  '#shot 1 [sh_a1b2] - 渡口清晨',
  'duration: 6s',
  'source: 剧本第1场',
  '---',
  '【构图1｜0–6秒｜中景】@char_lin 站在 @scene_dock 木栈道边，迎着江风望向远方。',
  '--- keyframe ---',
  '@char_lin 站在清晨薄雾的 @scene_dock 木栈道边，侧身望向江面。',
  '',
  '#shot 2 [sh_c3d4] - 递出船票',
  'duration: 8s',
  'continues: sh_a1b2 | 延续渡口站位与朝向',
  'source: 剧本第1场',
  '---',
  '【构图1｜0–4秒｜近景】@char_lin 转身从大衣口袋取出 @prop_ticket 递向镜头左侧。',
  '【构图2｜4–8秒｜特写】手指松开船票，江面雾气在背景中流动。',
  '',
  '#shot 3 [sh_e5f6] - 汽笛响起',
  'duration: 5s',
  'continues: sh_c3d4 | 承接手持船票姿态',
  '---',
  '【构图1｜0–5秒｜中近景】远处汽笛拉响，@char_lin 抬眼看向雾中的渡轮。',
].join('\n')

const idsOf = (text: string) => parseStoryboardDocument(text).shots.map(shot => shot.shotId)
const ordinalsOf = (text: string) => parseStoryboardDocument(text).shots.map(shot => shot.index)

describe('固定分镜读写格式与编译器互操作', () => {
  it('解析并往返保留镜号、标题、时长、接续、来源、正文提示词与首帧提示词，且与编译器 parseShotText 零诊断兼容', () => {
    const parsed = parseStoryboardDocument(canonicalBoard)
    expect(parsed.ok).toBe(true)
    expect(parsed.errors).toEqual([])
    expect(parsed.warnings).toEqual([])
    expect(parsed.shots).toHaveLength(3)
    expect(parsed.shots[0]).toMatchObject({
      index: 1,
      shotId: 'sh_a1b2',
      title: '渡口清晨',
      duration: { kind: 'seconds', seconds: 6 },
      source: '剧本第1场',
      body: '【构图1｜0–6秒｜中景】@char_lin 站在 @scene_dock 木栈道边，迎着江风望向远方。',
      firstFrame: '@char_lin 站在清晨薄雾的 @scene_dock 木栈道边，侧身望向江面。',
    })
    expect(parsed.shots[1]).toMatchObject({
      index: 2,
      shotId: 'sh_c3d4',
      title: '递出船票',
      duration: { kind: 'seconds', seconds: 8 },
      continues: { shotId: 'sh_a1b2', basis: '延续渡口站位与朝向' },
      source: '剧本第1场',
    })
    expect(parsed.shots[2]).toMatchObject({
      index: 3,
      shotId: 'sh_e5f6',
      duration: { kind: 'seconds', seconds: 5 },
      continues: { shotId: 'sh_c3d4', basis: '承接手持船票姿态' },
    })

    const formatted = formatStoryboardDocument(parsed.shots)
    expect(formatted).toBe(canonicalBoard)
    expect(formatStoryboardDocument(parseStoryboardDocument(formatted).shots)).toBe(formatted)

    const compiled = parseShotText(formatted)
    expect(compiled.diagnostics).toEqual([])
    expect(compiled.shots).toEqual([
      {
        index: 1,
        shotId: 'sh_a1b2',
        duration: { kind: 'seconds', seconds: 6 },
        body: '【构图1｜0–6秒｜中景】@char_lin 站在 @scene_dock 木栈道边，迎着江风望向远方。',
        firstFrame: '@char_lin 站在清晨薄雾的 @scene_dock 木栈道边，侧身望向江面。',
      },
      {
        index: 2,
        shotId: 'sh_c3d4',
        duration: { kind: 'seconds', seconds: 8 },
        predecessor: 'sh_a1b2',
        body: '【构图1｜0–4秒｜近景】@char_lin 转身从大衣口袋取出 @prop_ticket 递向镜头左侧。\n【构图2｜4–8秒｜特写】手指松开船票，江面雾气在背景中流动。',
      },
      {
        index: 3,
        shotId: 'sh_e5f6',
        duration: { kind: 'seconds', seconds: 5 },
        predecessor: 'sh_c3d4',
        body: '【构图1｜0–5秒｜中近景】远处汽笛拉响，@char_lin 抬眼看向雾中的渡轮。',
      },
    ])
  })

  it('归一化修饰标题、中文别名头字段、零宽字符和外层围栏后可无损往返', () => {
    const handWritten = [
      '\uFEFF```text',
      '**#shot 1 [SH_A1B2]：开场**',
      '时长：4.5秒',
      '来源：第1集 场次1',
      '首帧：清晨薄雾渡口全景',
      '---',
      '江面薄雾缓缓流动。',
      '',
      '### 镜头 2 [sh_c3d4]：转身',
      '时长：4-8秒',
      '接续：[SH_A1B2]｜保持站位',
      '依据：参考镜头 R1–R2',
      '---',
      '林岚转身迎向来人。',
      '```',
    ].join('\n')

    const normalized = normalizeStoryboardText(handWritten)
    const parsed = parseStoryboardDocument(normalized)
    expect(parsed.ok).toBe(true)
    expect(parsed.shots[0]).toMatchObject({
      index: 1,
      shotId: 'sh_a1b2',
      title: '开场',
      duration: { kind: 'seconds', seconds: 5 },
      source: '第1集 场次1',
      firstFrame: '清晨薄雾渡口全景',
      body: '江面薄雾缓缓流动。',
    })
    expect(parsed.shots[1]).toMatchObject({
      index: 2,
      shotId: 'sh_c3d4',
      title: '转身',
      duration: { kind: 'seconds', seconds: 6 },
      continues: { shotId: 'sh_a1b2', basis: '保持站位' },
      source: '参考镜头 R1–R2',
      body: '林岚转身迎向来人。',
    })

    const canonical = formatStoryboardDocument(parsed.shots)
    expect(formatStoryboardDocument(parseStoryboardDocument(canonical).shots)).toBe(canonical)
    expect(parseShotText(canonical).diagnostics).toEqual([])
  })

  it('正确解析合法时长与接续，并拒绝 0 秒、负数或非法时长与接续', () => {
    expect(readStoryboardDuration('6s')).toEqual({ kind: 'seconds', seconds: 6 })
    expect(readStoryboardDuration('约5秒')).toEqual({ kind: 'seconds', seconds: 5 })
    expect(readStoryboardDuration('4-8秒')).toEqual({ kind: 'seconds', seconds: 6 })
    expect(readStoryboardDuration('default')).toEqual({ kind: 'default' })
    expect(readStoryboardDuration('默认')).toEqual({ kind: 'default' })
    expect(readStoryboardDuration('0s')).toBeUndefined()
    expect(readStoryboardDuration('-5s')).toBeUndefined()
    expect(readStoryboardDuration('0-4s')).toBeUndefined()
    expect(readStoryboardDuration('someday')).toBeUndefined()

    expect(readStoryboardContinuation('[SH_A1B2]｜保持朝向')).toEqual({ shotId: 'sh_a1b2', basis: '保持朝向' })
    expect(readStoryboardContinuation('sh_c3d4')).toEqual({ shotId: 'sh_c3d4' })
    expect(readStoryboardContinuation('s01')).toBeUndefined()
    expect(readStoryboardContinuation('sh_123456789')).toBeUndefined()
  })
})

describe('重复镜号、接续顺序、环与严格链输出校验', () => {
  it('拒绝重复显示镜号与重复稳定镜号，同时保留可读文本供人工定位', () => {
    const duplicateOrdinal = [
      '#shot 1 [sh_a1b2]',
      'duration: 5s',
      '---',
      '第一镜。',
      '',
      '#shot 1 [sh_c3d4]',
      'duration: 6s',
      '---',
      '第二镜序号重复。',
    ].join('\n')
    const ordinalParsed = parseStoryboardDocument(duplicateOrdinal)
    expect(ordinalParsed.ok).toBe(false)
    expect(ordinalParsed.errors).toMatchObject([{ code: 'duplicate_shot_number', shotIndex: 1, value: '1' }])
    expect(ordinalParsed.shots).toHaveLength(2)

    const ordinalOutput = parseStoryboardOutput(duplicateOrdinal)
    expect(ordinalOutput.ok).toBe(false)
    if (!ordinalOutput.ok) {
      expect(ordinalOutput.kind).toBe('semantic')
      expect(ordinalOutput.issues).toMatchObject([{ code: 'DUPLICATE_SHOT_NUMBER', path: 'shots.1.index' }])
    }

    const duplicateId = [
      '#shot 1 [sh_a1b2]',
      'duration: 5s',
      '---',
      '第一镜。',
      '',
      '#shot 2 [sh_a1b2]',
      'duration: 6s',
      '---',
      '第二镜稳定镜号重复。',
    ].join('\n')
    const idParsed = parseStoryboardDocument(duplicateId)
    expect(idParsed.ok).toBe(false)
    expect(idParsed.errors).toMatchObject([{ code: 'duplicate_shot_id', shotIndex: 1, shotId: 'sh_a1b2' }])
    expect(idParsed.shots[1]?.shotId).toBeUndefined()

    const idOutput = parseStoryboardOutput(duplicateId)
    expect(idOutput.ok).toBe(false)
    if (!idOutput.ok) {
      expect(idOutput.kind).toBe('semantic')
      expect(idOutput.issues).toMatchObject([{ code: 'DUPLICATE_SHOT_ID', path: 'shots.1.shotId', shotId: 'sh_a1b2' }])
    }
  })

  it('拒绝缺失前驱、后向接续、自环和多镜循环接续', () => {
    const missing = '#shot 1 [sh_a1b2]\nduration: 5s\ncontinues: sh_zzzz\n---\n正文。'
    const missingParsed = parseStoryboardDocument(missing)
    expect(missingParsed.ok).toBe(false)
    expect(missingParsed.errors).toMatchObject([{ code: 'missing_predecessor', shotIndex: 0, value: 'sh_zzzz' }])
    expect(missingParsed.shots[0]?.unreadContinuation).toEqual({ written: 'sh_zzzz', reason: 'missing' })

    const forward = [
      '#shot 1 [sh_a1b2]',
      'duration: 5s',
      'continues: sh_c3d4 | 错指后镜',
      '---',
      '第一镜。',
      '',
      '#shot 2 [sh_c3d4]',
      'duration: 6s',
      '---',
      '第二镜。',
    ].join('\n')
    const forwardParsed = parseStoryboardDocument(forward)
    expect(forwardParsed.ok).toBe(false)
    expect(forwardParsed.errors).toMatchObject([{ code: 'forward_predecessor', shotIndex: 0, value: 'sh_c3d4' }])
    expect(forwardParsed.shots[0]?.unreadContinuation?.reason).toBe('later')

    const selfLoop = '#shot 1 [sh_a1b2]\nduration: 5s\ncontinues: sh_a1b2\n---\n自环。'
    expect(parseStoryboardDocument(selfLoop).errors).toMatchObject([{ code: 'predecessor_cycle', shotIndex: 0 }])
    expect(parseStoryboardDocument(selfLoop).shots[0]?.unreadContinuation?.reason).toBe('itself')

    const cycle = [
      '#shot 1 [sh_a1b2]\nduration: 5s\ncontinues: sh_e5f6\n---\nA。',
      '#shot 2 [sh_c3d4]\nduration: 5s\ncontinues: sh_a1b2\n---\nB。',
      '#shot 3 [sh_e5f6]\nduration: 5s\ncontinues: sh_c3d4\n---\nC。',
    ].join('\n\n')
    expect(parseStoryboardDocument(cycle).errors.map(error => [error.code, error.shotIndex])).toEqual([
      ['predecessor_cycle', 0],
      ['predecessor_cycle', 1],
      ['predecessor_cycle', 2],
    ])
  })

  it('严格校验空文本、包装、超长、缺失镜号/时长/正文、default 时长与未知 @ref，并保持持久化文案脱敏', () => {
    expect(parseStoryboardOutput('   ')).toMatchObject({ ok: false, kind: 'format', issues: [{ code: 'EMPTY_STORYBOARD' }] })
    expect(parseStoryboardOutput('{"shots":[]}')).toMatchObject({ ok: false, kind: 'format', issues: [{ code: 'UNEXPECTED_WRAPPER' }] })
    expect(parseStoryboardOutput('<hua-storyboard>x</hua-storyboard>')).toMatchObject({ ok: false, kind: 'format', issues: [{ code: 'UNEXPECTED_WRAPPER' }] })
    expect(parseStoryboardOutput('```text\n#shot 1 [sh_a1b2]\n---\n未闭合')).toMatchObject({ ok: false, kind: 'format', issues: [{ code: 'UNEXPECTED_CODE_FENCE' }] })
    expect(parseStoryboardOutput(`#shot 1 [sh_a1b2]\nduration: 5s\n---\n${'a'.repeat(MAX_STORYBOARD_CHARS)}`)).toMatchObject({
      ok: false, kind: 'unrepairable', errorCode: 'HUA_CHAIN_OUTPUT_INVALID', issues: [{ code: 'STORYBOARD_TOO_LARGE' }],
    })

    const missingFields = '#shot 1\nduration: default\n---\n   '
    const missingResult = parseStoryboardOutput(missingFields)
    expect(missingResult.ok).toBe(false)
    if (!missingResult.ok) {
      expect(missingResult.kind).toBe('format')
      expect(missingResult.issues.map(issue => issue.code)).toEqual([
        'MISSING_SHOT_ID',
        'DEFAULT_DURATION_NOT_ALLOWED',
        'EMPTY_SHOT_BODY',
      ])
    }

    const unknownRef = '#shot 1 [sh_a1b2]\nduration: 6s\n---\n@char_lin 遇上 @char_ghost-secret。'
    const refResult = parseStoryboardOutput(unknownRef, { knownRefs: new Set(['char_lin']), maxDurationSeconds: 5 })
    expect(refResult.ok).toBe(false)
    if (!refResult.ok) {
      expect(refResult.kind).toBe('semantic')
      expect(refResult.issues.map(issue => issue.code)).toEqual(['DURATION_EXCEEDS_LIMIT', 'UNKNOWN_ASSET_REF'])
      expect(refResult.issues[1]?.message).not.toContain('char_ghost-secret')
      expect(refResult.issues[1]?.repairMessage).toContain('@char_ghost-secret')
    }

    const okResult = parseStoryboardOutput(canonicalBoard, {
      knownRefs: new Set(['char_lin', 'scene_dock', 'prop_ticket']),
    })
    expect(okResult.ok).toBe(true)
    if (okResult.ok) {
      expect(okResult.value.content).toBe(canonicalBoard)
      expect(okResult.value.shots).toEqual([
        {
          shotId: ShotIdSchema.parse('sh_a1b2'),
          body: '【构图1｜0–6秒｜中景】@char_lin 站在 @scene_dock 木栈道边，迎着江风望向远方。',
          durationSeconds: 6,
        },
        {
          shotId: ShotIdSchema.parse('sh_c3d4'),
          body: '【构图1｜0–4秒｜近景】@char_lin 转身从大衣口袋取出 @prop_ticket 递向镜头左侧。\n【构图2｜4–8秒｜特写】手指松开船票，江面雾气在背景中流动。',
          durationSeconds: 8,
          predecessor: ShotIdSchema.parse('sh_a1b2'),
        },
        {
          shotId: ShotIdSchema.parse('sh_e5f6'),
          body: '【构图1｜0–5秒｜中近景】远处汽笛拉响，@char_lin 抬眼看向雾中的渡轮。',
          durationSeconds: 5,
          predecessor: ShotIdSchema.parse('sh_c3d4'),
        },
      ])
    }
  })
})

describe('手改稿往返、镜号修复、差量合并与原地编辑', () => {
  it('手改删掉镜号、在头部插镜、复制块和末尾加镜都能恢复或分配稳定镜号，未改稿逐字节不变', () => {
    expect(repairStoryboardShotIds(canonicalBoard, canonicalBoard)).toEqual({
      content: canonicalBoard, restored: 0, minted: 0,
    })

    const droppedId = canonicalBoard.replace('#shot 2 [sh_c3d4]', '#shot 2')
    const restored = repairStoryboardShotIds(canonicalBoard, droppedId, () => 'sh_mint1')
    expect(idsOf(restored.content)).toEqual(['sh_a1b2', 'sh_c3d4', 'sh_e5f6'])
    expect(restored).toMatchObject({ restored: 1, minted: 0 })

    const prepended = '#shot 0\nduration: 4s\n---\n新开场。\n\n' + canonicalBoard
    const reserved = repairStoryboardShotIds(canonicalBoard, prepended, () => 'sh_new0')
    expect(idsOf(reserved.content)).toEqual(['sh_new0', 'sh_a1b2', 'sh_c3d4', 'sh_e5f6'])
    expect(ordinalsOf(renumberStoryboardShots(reserved.content))).toEqual([1, 2, 3, 4])

    const copied = `${canonicalBoard}\n\n#shot 4 [sh_a1b2]\nduration: 4s\n---\n复制块。`
    const deduped = repairStoryboardShotIds(canonicalBoard, copied, () => 'sh_copy1')
    expect(idsOf(deduped.content)).toEqual(['sh_a1b2', 'sh_c3d4', 'sh_e5f6', 'sh_copy1'])
    expect(parseStoryboardDocument(deduped.content).ok).toBe(true)
    expect(deduped).toMatchObject({ restored: 0, minted: 1 })

    const appended = `${canonicalBoard}\n\n#shot 4\nduration: 4s\n---\n新尾镜。`
    const minted = repairStoryboardShotIds(canonicalBoard, appended, () => 'sh_tail1')
    expect(idsOf(minted.content)).toEqual(['sh_a1b2', 'sh_c3d4', 'sh_e5f6', 'sh_tail1'])
    expect(minted).toMatchObject({ restored: 0, minted: 1 })
  })

  it('ensureStoryboardShotIds 与 createStoryboardShotId 仅补齐缺失镜号并避开已有镜号', () => {
    expect(createStoryboardShotId()).toMatch(/^sh_[a-z0-9]{6}$/)
    const draft = '#shot 1 [sh_a1b2]\nduration: 5s\n---\nA。\n\n#shot 2\nduration: 6s\n---\nB。'
    let count = 0
    const seq = ['sh_a1b2', 'sh_back1']
    const filled = ensureStoryboardShotIds(draft, () => seq[count++] ?? 'sh_back2')
    expect(idsOf(filled)).toEqual(['sh_a1b2', 'sh_back1'])
    expect(parseStoryboardDocument(filled).ok).toBe(true)
  })

  it('replace/insert/remove 原地编辑保留未触及的接续、来源与首帧，拒绝注入额外镜头，且允许修复损坏稿', () => {
    const replaced = replaceStoryboardShot(canonicalBoard, 'sh_c3d4', {
      title: '交接船票',
      durationSeconds: 9,
      body: '【构图1｜0–9秒｜近景】@char_lin 缓缓递出 @prop_ticket。',
    })
    expect(replaced.ok).toBe(true)
    if (replaced.ok) {
      const shots = parseStoryboardDocument(replaced.content).shots
      expect(shots[1]).toMatchObject({
        shotId: 'sh_c3d4',
        title: '交接船票',
        duration: { kind: 'seconds', seconds: 9 },
        continues: { shotId: 'sh_a1b2', basis: '延续渡口站位与朝向' },
        source: '剧本第1场',
      })
      expect(shots[0]?.firstFrame).toBe('@char_lin 站在清晨薄雾的 @scene_dock 木栈道边，侧身望向江面。')
    }

    const cleared = replaceStoryboardShot(canonicalBoard, 'sh_c3d4', {
      body: '独立切入。',
      durationSeconds: 5,
      continues: null,
      source: null,
    })
    expect(cleared.ok).toBe(true)
    if (cleared.ok) {
      const shot = parseStoryboardDocument(cleared.content).shots[1]
      expect(shot?.continues).toBeUndefined()
      expect(shot?.source).toBeUndefined()
    }

    expect(replaceStoryboardShot(canonicalBoard, 'sh_a1b2', {
      body: 'A。\n\n#shot 2 [sh_evil]\nduration: 5s\n---\nB。',
      durationSeconds: 5,
    }).ok).toBe(false)
    expect(replaceStoryboardShot(canonicalBoard, 'sh_a1b2', {
      body: 'A。',
      title: '首行\n---\n注入',
      durationSeconds: 5,
    }).ok).toBe(false)
    expect(replaceStoryboardShot(canonicalBoard, 'sh_zzzz', { body: 'A。', durationSeconds: 5 }).ok).toBe(false)

    const inserted = insertStoryboardShot(canonicalBoard, {
      afterShotId: 'sh_a1b2',
      createId: () => 'sh_mid1',
      draft: {
        title: '雾中特写',
        durationSeconds: 4,
        continues: { shotId: ShotIdSchema.parse('sh_a1b2'), basis: '切特写' },
        source: '剧本第1场',
        body: '船票边缘被雾气打湿。',
        firstFrame: '船票特写静帧。',
      },
    })
    expect(inserted.ok).toBe(true)
    if (inserted.ok) {
      expect(inserted.shotId).toBe('sh_mid1')
      expect(idsOf(inserted.content)).toEqual(['sh_a1b2', 'sh_mid1', 'sh_c3d4', 'sh_e5f6'])
      expect(ordinalsOf(inserted.content)).toEqual([1, 2, 3, 4])
      expect(parseStoryboardDocument(inserted.content).shots[1]).toMatchObject({
        source: '剧本第1场',
        continues: { shotId: 'sh_a1b2', basis: '切特写' },
        firstFrame: '船票特写静帧。',
      })
    }
    expect(insertStoryboardShot(canonicalBoard, { afterShotId: 'sh_gone' }).ok).toBe(false)

    const broken = '#shot 1 [sh_a1b2]\nduration: bad\n---\n损坏镜。\n\n#shot 2 [sh_c3d4]\nduration: 6s\n---\n正常镜。'
    const fixedByDelete = removeStoryboardShots(broken, ['sh_a1b2'])
    expect(fixedByDelete.ok).toBe(true)
    if (fixedByDelete.ok) {
      expect(parseStoryboardDocument(fixedByDelete.content).ok).toBe(true)
      expect(idsOf(fixedByDelete.content)).toEqual(['sh_c3d4'])
    }
    expect(removeStoryboardShots(canonicalBoard, ['sh_none']).ok).toBe(false)
  })

  it('mergeStoryboardByShotId 支持定向差量修订与目标后拆镜，保护未选镜头不被改写', () => {
    const diff = [
      '#shot 1 [sh_a1b2]',
      'duration: 5s',
      '---',
      '未选中的篡改内容。',
      '',
      '#shot 2 [sh_c3d4] - 递出船票（上）',
      'duration: 5s',
      'continues: sh_a1b2 | 延续站位',
      'source: 剧本第1场',
      '---',
      '@char_lin 取出 @prop_ticket。',
      '',
      '#shot 3 [sh_c3d5] - 递出船票（下）',
      'duration: 4s',
      'continues: sh_c3d4 | 延续动作',
      'source: 剧本第1场',
      '---',
      '手指松开船票。',
    ].join('\n')

    const merged = mergeStoryboardByShotId(canonicalBoard, diff, ['sh_c3d4'], { allowTargetedSplits: true })
    expect(merged.outcome).toBe('merged')
    if (merged.outcome === 'merged') {
      expect(idsOf(merged.content)).toEqual(['sh_a1b2', 'sh_c3d4', 'sh_c3d5', 'sh_e5f6'])
      expect(ordinalsOf(merged.content)).toEqual([1, 2, 3, 4])
      expect(merged.content).not.toContain('未选中的篡改内容')
      expect(merged.content).toContain('@char_lin 站在 @scene_dock 木栈道边')
      expect(merged.changes.map(change => change.shotId)).toEqual(['sh_c3d4', 'sh_c3d5', 'sh_e5f6'])
      expect(parseStoryboardDocument(merged.content).shots[3]?.body).toBe('【构图1｜0–5秒｜中近景】远处汽笛拉响，@char_lin 抬眼看向雾中的渡轮。')
    }

    const illegalSplit = [
      '#shot 1 [sh_a1b2]\nduration: 6s\n---\n保持。',
      '#shot 2 [sh_bad1]\nduration: 4s\n---\n插在保护镜头后的非法续镜。',
      '#shot 3 [sh_c3d4]\nduration: 5s\n---\n改目标。',
    ].join('\n\n')
    expect(mergeStoryboardByShotId(canonicalBoard, illegalSplit, ['sh_c3d4'], { allowTargetedSplits: true }).outcome).toBe('invalid')
  })
})
