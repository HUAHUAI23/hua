/** 剧本协议文档与编辑器 AST 的双向转换：换富文本内核的前提是这条往返无损。 */
import { describe, expect, test } from 'bun:test'

import { fromScriptEditorValue, toScriptEditorValue } from '../src/script-editor-ast'
import { parseScriptDocument } from '../src/script-protocol'

const roundTrip = (text: string) => fromScriptEditorValue(toScriptEditorValue(text))

/** 协议读数——换内核后必须逐项相同的东西。 */
const protocolOf = (text: string) => {
  const parsed = parseScriptDocument(text)
  return {
    markers: parsed.markers.map((marker) => `${marker.key}=${marker.value}`),
    records: parsed.records.map((record) => `${record.kind}#${record.no}:${record.id ?? ''}:${JSON.stringify(record.meta)}:${record.body}`),
    sections: parsed.sections.map((section) => `${section.level}:${section.id}:${section.title}:${section.body}`),
    warnings: parsed.warnings,
  }
}

const documents: Record<string, string> = {
  设定集: '## Cast [sec_characters]\n\n#char 1 [ch_a001]\nname: Lin\ncatchphrases: “规在此，不容情。”；“切了。”\ntotems: 断刃 / 铜钱\n---\nButcher\n\n#char 2 [ch_a002]\nname: Mo\n---\nB',
  正文含内联标记: '## Script [sec_screenplay]\n\n<!-- phase: pressure -->压压\n<!-- totem: 断刃 -->\nLin: 切了。',
  小节元数据: '## Meta [sec_meta]\n\nqdn: [+Q,+D,+N]\nhook: reversal',
  大纲: '## 大纲 [sec_outline]\n\n第一段正文，带 **重点** 和 `符号`。\n第二行仍在同一段。\n\n- 第一拍\n- 第二拍\n\n1. 起\n2. 承\n\n> 引用一行\n\n### 子标题\n\n收尾。',
}

describe('剧本文档与编辑器 AST 的往返', () => {
  for (const [label, text] of Object.entries(documents)) {
    test(`${label}：协议读数完全一致`, () => {
      expect(protocolOf(roundTrip(text))).toEqual(protocolOf(text))
    })

    test(`${label}：规范书写的文档逐字节还原`, () => {
      expect(roundTrip(text)).toBe(text)
    })

    test(`${label}：再走一遍仍是同一份文档`, () => {
      expect(roundTrip(roundTrip(text))).toBe(roundTrip(text))
    })
  }
})

describe('协议行不会被当成 markdown 处理', () => {
  test('锚点、记录行、内联标记都以结构呈现，而不是可被转义的正文', () => {
    const value = toScriptEditorValue(documents.设定集!)
    expect(value[0]).toMatchObject({ id: 'sec_characters', level: 2, type: 'section' })
    expect(value[1]).toMatchObject({ id: 'ch_a001', kind: 'char', no: 1, type: 'record' })
    const record = value[1] as { children: { type: string }[] }
    expect(record.children[0]).toMatchObject({ type: 'meta' })
    expect(record.children.at(-1)).toMatchObject({ type: 'paragraph' })
  })

  test('内联标记是节点，正文跟在它后面', () => {
    const value = toScriptEditorValue(documents.正文含内联标记!)
    const paragraph = value[1] as { children: { key?: string; text?: string }[] }
    expect(paragraph.children[0]).toMatchObject({ key: 'phase', type: 'marker', value: 'pressure' })
    expect(paragraph.children[1]).toMatchObject({ text: '压压\n' })
  })

  test('写不回原样的 key: value 留作正文，往返因此不会漂移', () => {
    const text = '## 大纲 [sec_outline]\n\n注意:   多余空格不是元数据'
    expect(roundTrip(text)).toBe(text)
    const value = toScriptEditorValue(text)
    expect(value[1]).toMatchObject({ type: 'paragraph' })
  })
})

describe('行内标记', () => {
  test('成对的星号和反引号成为标记，落单的仍是正文', () => {
    const value = toScriptEditorValue('a **粗** b *斜* c `码` d * e') as { children: unknown[] }[]
    expect(value[0]!.children).toEqual([
      { text: 'a ' },
      { bold: true, text: '粗' },
      { text: ' b ' },
      { italic: true, text: '斜' },
      { text: ' c ' },
      { code: true, text: '码' },
      { text: ' d * e' },
    ])
    expect(roundTrip('a **粗** b *斜* c `码` d * e')).toBe('a **粗** b *斜* c `码` d * e')
  })
})

describe('源码格式保留', () => {
  for (const text of [
    '## Cast [sec_characters]\n\n\n\n#char 1 [ch_a001]\nname: Lin\nButcher',
    '## 大纲 [sec_outline]\n\n* 甲\n+ 乙\n\n3. 起\n4. 承\n',
    '## 正文 [sec_script]\n\n<!-- PHASE:pressure-->台词',
  ]) test(`保留源码及协议读数 ${JSON.stringify(text)}`, () => {
    expect(roundTrip(text)).toBe(text)
    expect(protocolOf(roundTrip(text))).toEqual(protocolOf(text))
  })
})

describe('文档边界', () => {
  test('首尾空行保留' , () => {
    expect(roundTrip('\n\n## 梗概 [sec_synopsis]\n\n正文\n')).toBe('\n\n## 梗概 [sec_synopsis]\n\n正文\n')
  })

  test('空文档往返成空字符串', () => {
    expect(roundTrip('')).toBe('')
    expect(toScriptEditorValue('')).toEqual([])
  })

  test('没有小节的自由文本照样往返', () => {
    expect(roundTrip('第一段\n\n第二段')).toBe('第一段\n\n第二段')
  })
})
