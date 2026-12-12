import { describe, expect, test } from 'bun:test'

import {
  assembleScript,
  parseScriptDocument,
  projectBeatsheet,
  projectBible,
  projectEpisodeContinuity,
  projectOutline,
  splitScriptList,
  spliceScriptSection,
  stripScriptMarkers,
} from '../src/script-protocol'

describe('screenwriting document protocol', () => {
  test('sequence annotations do not duplicate the outline; legacy character placement still preserves the cast', () => {
    const source = '## 序列 [sec_sequences]\n#seq 1 [sq_01]\nname: 公审\n---\n公审推进。\n'
      + '## 目标 [sec_goals]\n#seq 1 [sq_01]\nname: 公审\n---\n情绪目标。'
    const parsed = parseScriptDocument(source)
    expect(projectOutline(parsed).sequences).toHaveLength(1)
    expect(parsed.warnings).toEqual([])
    const characters = parseScriptDocument('## 人物 [sec_characters]\n## char 1 ［ch_a］\nname：甲\n人物描述。\n## 伏笔 [sec_threads]\n#char 2 [ch_b]\nname: 乙\n---\n配角。')
    expect(projectBible(characters).characters.map((character) => [character.meta.name, character.body])).toEqual([['甲', '人物描述。'], ['乙', '配角。']])
  })
  test('splits quoted Chinese metadata lists without breaking punctuation inside one phrase', () => {
    expect(splitScriptList('“规在此，不容情。”；“此档不采。”')).toEqual([
      '规在此，不容情。',
      '此档不采。',
    ])
    expect(splitScriptList('断刃 / 铜钱、旧账册')).toEqual(['断刃', '铜钱', '旧账册'])
    expect(splitScriptList(`Don't stop / "Wait, please"`)).toEqual([`Don't stop`, 'Wait, please'])
  })

  test('parses stable sections, records, metadata and invisible markers', () => {
    const parsed = parseScriptDocument(`## \u5341\u5e8f\u5217 [sec_sequences]\n#seq 7 [sq_x7k2]\nname: \u5371\u673a\nR: 0\nE: 0\n---\n\u5e0c\u671b\u7834\u706d\n<!-- phase: pressure -->`)
    expect(parsed.sections[0]?.id).toBe('sec_sequences')
    expect(parsed.records[0]).toMatchObject({ id: 'sq_x7k2', kind: 'seq', no: 7 })
    expect(projectOutline(parsed).sequences[0]).toMatchObject({ E: 0, R: 0, name: '\u5371\u673a' })
    expect(parsed.markers[0]).toMatchObject({ key: 'phase', value: 'pressure' })
  })

  test('warns about unbound records while retaining their content', () => {
    const parsed = parseScriptDocument(`## \u4eba\u7269 [sec_characters]\n#char 1\nname: \u6797\u7384\n---\n\u5c60\u592b`)
    expect(parsed.records[0]?.body).toBe('\u5c60\u592b')
    expect(parsed.warnings).toContain('unbound_record:char:1')
  })

  test('keeps a record whose id is malformed and says so instead of swallowing it', () => {
    // A too-long id used to fail the record line itself, so the record was never
    // recognised and its whole body folded into the record above it.
    const parsed = parseScriptDocument(
      '## \u4eba\u7269 [sec_characters]\n#char 1 [ch_shenzhi]\nname: \u6c88\u82b7\n---\nA\n#char 2 [ch_GU!]\nname: \u987e\u884c\u6d32\n---\nB',
    )
    expect(parsed.records.map((record) => record.id)).toEqual(['ch_shenzhi', 'ch_GU!'])
    expect(parsed.records[0]?.body).toBe('A')
    expect(parsed.records[1]?.body).toBe('B')
    expect(parsed.warnings).toContain('invalid_record_id:ch_GU!')
  })

  test('accepts a readable record slug up to twenty-four characters', () => {
    const parsed = parseScriptDocument('## \u4eba\u7269 [sec_characters]\n#char 2 [ch_guxingzhou]\nname: \u987e\u884c\u6d32\n---\nB')
    expect(parsed.records[0]).toMatchObject({ id: 'ch_guxingzhou', kind: 'char', no: 2 })
    expect(parsed.warnings).toEqual([])
  })

  test('warns when stable record ids are duplicated', () => {
    const parsed = parseScriptDocument('## 人物 [sec_characters]\n#char 1 [ch_same]\n---\nA\n#char 2 [ch_same]\n---\nB')
    expect(parsed.records).toHaveLength(2)
    expect(parsed.warnings).toContain('duplicate_record:ch_same')
  })

  test('projects episode-scoped character state separately from the canonical bible', () => {
    const parsed = parseScriptDocument([
      '## 人物状态 [sec_character_state]',
      '#state 1 [st_shenzhi]',
      'character_id: ch_shenzhi',
      'episode: 6',
      'motive: 找到换卷证据',
      'knowledge: 知道铜锁被调包',
      'ending: 被禁足但保住账册',
      '---',
      '本集只记录变化，不重写人物身份。',
    ].join('\n'))
    expect(projectEpisodeContinuity(parsed).states[0]).toMatchObject({
      characterId: 'ch_shenzhi',
      ending: '被禁足但保住账册',
      episode: 6,
      id: 'st_shenzhi',
      motive: '找到换卷证据',
    })
  })

  test('reads a record field written on either side of its --- separator', () => {
    // The writing agent puts these below the separator often enough that
    // treating them as absent made the card view contradict itself and the
    // lock check compare undefined to undefined.
    const parsed = parseScriptDocument([
      '## \u4eba\u7269 [sec_characters]',
      '#char 1 [ch_shenzhi]',
      'role: \u5973\u4e3b',
      'locked: totems',
      '---',
      'name: \u6c88\u82b7',
      'totems: \u65e7\u8d26\u518c',
      '\u51b7\u9662\u5728\u518c\u5c0f\u5439\u3002',
    ].join('\n'))
    const [character] = projectBible(parsed).characters
    expect(character?.meta).toMatchObject({ name: '\u6c88\u82b7', role: '\u5973\u4e3b', totems: '\u65e7\u8d26\u518c' })
    // Only the known keys move; the prose stays prose.
    expect(character?.body).toBe('\u51b7\u9662\u5728\u518c\u5c0f\u5439\u3002')
    expect(character?.locked).toEqual(['totems'])
  })

  test('a field declared above the separator wins over a stray copy below it', () => {
    const parsed = parseScriptDocument(
      '## \u4eba\u7269 [sec_characters]\n#char 1 [ch_shenzhi]\nname: A\n---\nname: B\nprose',
    )
    const [character] = projectBible(parsed).characters
    expect(character?.meta.name).toBe('A')
    expect(character?.body).toBe('name: B\nprose')
  })

  test('reads thread ledger fields written below the separator too', () => {
    const parsed = parseScriptDocument(
      '## \u4f0f\u7b14 [sec_threads]\n#thread 1 [th_a001]\n---\nraised_at: 2\ndue_by: 6\n\u57cb\u4e0b\u4e00\u53e5\u3002',
    )
    const [thread] = projectBible(parsed).threads
    expect(thread).toMatchObject({ dueBy: 6, id: 'th_a001', raisedAt: 2 })
    expect(thread?.body).toBe('\u57cb\u4e0b\u4e00\u53e5\u3002')
  })

  test('splices only one declared section', () => {
    const source = `## A [sec_one]\nold\n## B [sec_two]\nkeep`
    expect(spliceScriptSection(source, 'sec_one', 'new')).toBe(`## A [sec_one]\nnew\n## B [sec_two]\nkeep`)
    expect(spliceScriptSection(source, 'sec_missing', 'new')).toBeUndefined()
  })

  test('splices a body after a final empty heading without joining the heading line', () => {
    expect(spliceScriptSection('## Script [sec_screenplay]', 'sec_screenplay', 'INT. ROOM\nAction.'))
      .toBe('## Script [sec_screenplay]\nINT. ROOM\nAction.\n')
  })

  test('projects beatsheet metadata without a second fact source', () => {
    const projected = projectBeatsheet(parseScriptDocument(`## Meta [sec_meta]\nqdn: [-Q, +D, +N]\nratio: 30/5/15/50\nhook: reversal\n## Flow [sec_flow]\n\u5267\u60c5`))
    expect(projected.qdn).toBe('-Q,+D,+N')
    expect(projected.ratio).toEqual([30, 5, 15, 50])
  })

  test('strips hidden markers and deterministically renumbers assembled episodes', () => {
    expect(stripScriptMarkers('A\n<!-- totem: \u65ad\u5203 -->\nB')).toBe('A\n\nB')
    const assembled = assembleScript([
      { content: '# \u300aX\u300b\u7b2c 9 \u96c6\nB', number: 9, title: '\u4e8c' },
      { content: '<!-- phase: show -->\nA', number: 2, title: '\u4e00' },
    ], 11)
    expect(assembled).toContain('# \u7b2c11\u96c6 \u00b7 \u4e00')
    expect(assembled).toContain('# \u7b2c12\u96c6 \u00b7 \u4e8c')
    expect(assembled).not.toContain('<!--')
  })
})
