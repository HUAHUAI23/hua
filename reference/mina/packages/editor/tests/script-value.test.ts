/** 文档 → plate value → 文档：换内核之后，编辑一轮不会动到协议。 */
import { describe, expect, test } from 'bun:test'

import { parseScriptDocument } from '../src/script-protocol'

import {
  SCRIPT_MARKER,
  SCRIPT_META,
  SCRIPT_RECORD,
  SCRIPT_SECTION,
  fromPlateValue,
  plateToScriptMarkdown,
  scriptMarkdownToPlate,
  toPlateValue,
} from '../src/script-value'

const roundTrip = (markdown: string) => plateToScriptMarkdown(scriptMarkdownToPlate(markdown))

const documents: Record<string, string> = {
  设定集: '## Cast [sec_characters]\n\n#char 1 [ch_a001]\nname: Lin\ntotems: 断刃 / 铜钱\n---\nButcher\n\n#char 2 [ch_a002]\nname: Mo\n---\nB',
  正文含内联标记: '## Script [sec_screenplay]\n\n<!-- phase: pressure -->压压\n<!-- totem: 断刃 -->\nLin: 切了。',
  小节元数据: '## Meta [sec_meta]\n\nqdn: [+Q,+D,+N]\nhook: reversal',
  作者编号: '## 节拍 [sec_beats]\n\n3. 劫狱\n4. 渡口\n  1. 夜渡\n  2. 追兵\n5. 回城\n\n7. 尾声',
  大纲: '## 大纲 [sec_outline]\n\n第一段，带 **重点** 和 `符号`。\n第二行仍在同一段。\n\n- 第一拍\n- 第二拍\n\n1. 起\n2. 承\n\n> 引用\n\n### 子标题\n\n```json\n{"a":1}\n```\n\n收尾。',
}

describe('文档往返 plate value', () => {
  for (const [label, markdown] of Object.entries(documents)) {
    test(`${label}：逐字节还原`, () => {
      expect(roundTrip(markdown)).toBe(markdown)
    })

    test(`${label}：协议读数一致`, () => {
      const before = parseScriptDocument(markdown)
      const after = parseScriptDocument(roundTrip(markdown))
      expect(after.sections).toEqual(before.sections)
      expect(after.records).toEqual(before.records)
      expect(after.markers).toEqual(before.markers)
    })
  }
})

describe('协议节点是 element，不是正文字符', () => {
  test('锚点与记录号是节点属性，编剧看不到它们', () => {
    const value = scriptMarkdownToPlate(documents.设定集!)
    expect(value[0]).toMatchObject({ level: 2, sectionId: 'sec_characters', type: SCRIPT_SECTION })
    expect(value[1]).toMatchObject({ kind: 'char', no: 1, recordId: 'ch_a001', type: SCRIPT_RECORD })
    // 正文里不该再出现协议字符串。
    expect(JSON.stringify(value)).not.toContain('[sec_characters]')
    expect(JSON.stringify(value)).not.toContain('#char 1')
  })

  test('元数据是可编辑的字段，键在属性上、值在文本里', () => {
    const record = scriptMarkdownToPlate(documents.设定集!)[1] as { children: { type: string; children: unknown[] }[] }
    expect(record.children[0]).toMatchObject({ type: SCRIPT_META })
    expect((record.children[0] as { children: unknown[] }).children[0])
      .toMatchObject({ children: [{ text: 'Lin' }], metaKey: 'name' })
  })

  test('内联标记是 void 节点，后面补了可落光标的空文本', () => {
    const paragraph = scriptMarkdownToPlate(documents.正文含内联标记!)[1] as { children: Record<string, unknown>[] }
    expect(paragraph.children[0]).toMatchObject({ markerKey: 'phase', markerValue: 'pressure', type: SCRIPT_MARKER })
    expect(paragraph.children[1]).toEqual({ text: '压压\n' })
    expect(paragraph.children[2]).toMatchObject({ markerKey: 'totem', type: SCRIPT_MARKER })
    expect(paragraph.children.at(-1)).toEqual({ text: '\nLin: 切了。' })
  })

  test('列表走 plate 的缩进模型，读回来重新聚成一个列表', () => {
    const value = scriptMarkdownToPlate('- 甲\n- 乙') as Record<string, unknown>[]
    expect(value).toHaveLength(2)
    expect(value[0]).toMatchObject({ indent: 1, listStyleType: 'disc', type: 'p' })
    expect(fromPlateValue(value)).toEqual([{
      children: [
        { bullet: '-', children: [{ text: '甲' }], indent: 0, type: 'list-item' },
        { bullet: '-', children: [{ text: '乙' }], indent: 0, type: 'list-item' },
      ],
      ordered: false,
      sourceBefore: '',
      sourceAfter: '',
      tight: true,
      type: 'list',
    }])
  })
})

describe('编辑器边界', () => {
  test('空文档给出一个可落光标的段落，写回仍是空文档', () => {
    expect(toPlateValue([])).toEqual([{ children: [{ text: '' }], type: 'p' }])
    expect(plateToScriptMarkdown(toPlateValue([]))).toBe('')
  })

  test('编辑正文不影响协议：改一句台词，小节与记录读数不变', () => {
    const value = scriptMarkdownToPlate(documents.设定集!) as { children: { text?: string }[] }[]
    const record = value[1] as unknown as { children: { children: { text?: string }[]; type: string }[] }
    const body = record.children.at(-1)!
    body.children = [{ text: '改写后的正文' }]
    const markdown = plateToScriptMarkdown(value)
    const parsed = parseScriptDocument(markdown)
    expect(parsed.sections[0]?.id).toBe('sec_characters')
    expect(parsed.records[0]).toMatchObject({ id: 'ch_a001', kind: 'char', no: 1 })
    expect(parsed.records[0]?.body).toBe('改写后的正文')
    expect(parsed.records[0]?.meta).toEqual({ name: 'Lin', totems: '断刃 / 铜钱' })
  })
})


test('editing one passage preserves spacing, numbering and marker spelling elsewhere', () => {
  const source = '\n## 大纲 [sec_outline]\n\n原文\n\n\n* 甲\n+ 乙\n\n3. 起\n4. 承\n\n<!-- PHASE:pressure-->台词\n'
  const value = scriptMarkdownToPlate(source)
  expect(plateToScriptMarkdown(value)).toBe(source)
  value[1]!.children = [{ text: '改文' }]
  expect(plateToScriptMarkdown(value)).toBe(source.replace('原文', '改文'))
})
