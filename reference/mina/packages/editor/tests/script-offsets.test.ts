/** 选区换算：AI 选区改写要用的坐标必须和服务端的解析结果对得上。 */
import { describe, expect, test } from 'bun:test'

import { parseScriptDocument } from '../src/script-protocol'

import { resolveScriptSelection, scriptNodeOffsets } from '../src/script-offsets'
import { scriptMarkdownToPlate } from '../src/script-value'

const document = '## 大纲 [sec_outline]\n\n第一段正文。\n\n第二段正文。\n\n## 设定 [sec_bible]\n\n人物设定。'

describe('选区落在小节坐标系里', () => {
  test('选中第二段的一部分，偏移与服务端解析出的小节正文一致', () => {
    const value = scriptMarkdownToPlate(document)
    // value: [section, p(第一段), p(第二段), section, p(人物设定)]
    const selection = {
      anchor: { offset: 1, path: [2, 0] },
      focus: { offset: 4, path: [2, 0] },
    }
    const resolved = resolveScriptSelection(value, selection)
    expect(resolved).toBeDefined()
    expect(resolved!.sectionId).toBe('sec_outline')
    expect(resolved!.text).toBe('二段正')

    const body = parseScriptDocument(document).sections[0]!.body
    expect(resolved!.body).toBe(body)
    expect(body.slice(resolved!.start, resolved!.end)).toBe('二段正')
  })

  test('第二个小节里的选区落在它自己的正文坐标系', () => {
    const value = scriptMarkdownToPlate(document)
    const resolved = resolveScriptSelection(value, {
      anchor: { offset: 0, path: [4, 0] },
      focus: { offset: 2, path: [4, 0] },
    })
    expect(resolved!.sectionId).toBe('sec_bible')
    expect(resolved!.body).toBe('人物设定。')
    expect(resolved!.body.slice(resolved!.start, resolved!.end)).toBe('人物')
  })

  test('反向拖选与正向选出同一段文字', () => {
    const value = scriptMarkdownToPlate(document)
    const forward = resolveScriptSelection(value, {
      anchor: { offset: 1, path: [2, 0] },
      focus: { offset: 4, path: [2, 0] },
    })
    const backward = resolveScriptSelection(value, {
      anchor: { offset: 4, path: [2, 0] },
      focus: { offset: 1, path: [2, 0] },
    })
    expect(backward).toEqual(forward!)
  })

  test('跨段落选区仍然落在同一小节里', () => {
    const value = scriptMarkdownToPlate(document)
    const resolved = resolveScriptSelection(value, {
      anchor: { offset: 3, path: [1, 0] },
      focus: { offset: 3, path: [2, 0] },
    })
    expect(resolved!.sectionId).toBe('sec_outline')
    expect(resolved!.text).toBe('正文。\n\n第二段')
    expect(resolved!.body.slice(resolved!.start, resolved!.end)).toBe('正文。\n\n第二段')
  })

  test('折叠光标没有选区', () => {
    const value = scriptMarkdownToPlate(document)
    expect(resolveScriptSelection(value, {
      anchor: { offset: 2, path: [2, 0] },
      focus: { offset: 2, path: [2, 0] },
    })).toBeUndefined()
    expect(resolveScriptSelection(value, undefined)).toBeUndefined()
  })

  test('没有小节的文档退回整篇坐标', () => {
    const value = scriptMarkdownToPlate('第一段\n\n第二段')
    const resolved = resolveScriptSelection(value, {
      anchor: { offset: 0, path: [1, 0] },
      focus: { offset: 2, path: [1, 0] },
    })
    expect(resolved!.sectionId).toBeUndefined()
    expect(resolved!.body).toBe('第一段\n\n第二段')
    expect(resolved!.start).toBe(5)
    expect(resolved!.documentStart).toBe(5)
    expect(resolved!.body.slice(resolved!.start, resolved!.end)).toBe('第二')
  })
})

describe('节点在文档里的区间', () => {
  test('每个顶层节点都能换算回一段字符区间', () => {
    const value = scriptMarkdownToPlate(document)
    const offsets = scriptNodeOffsets(value)
    expect(offsets).toHaveLength(value.length)
    expect(document.slice(offsets[0]!.start, offsets[0]!.end)).toBe('## 大纲 [sec_outline]')
    const bible = offsets[3]!
    expect(document.slice(bible.start, bible.end).trim()).toBe('## 设定 [sec_bible]')
  })
})


test('headings and cross-section ranges never claim a section body', () => {
  const value = scriptMarkdownToPlate(document)
  for (const range of [
    { anchor: { path: [0, 0], offset: 0 }, focus: { path: [0, 0], offset: 2 } },
    { anchor: { path: [1, 0], offset: 0 }, focus: { path: [4, 0], offset: 2 } },
  ]) {
    const selection = resolveScriptSelection(value, range)!
    expect(selection.sectionId).toBeUndefined()
    expect(selection.body).toBe(document)
    expect(document.slice(selection.documentStart, selection.documentEnd)).toBe(selection.text)
  }
})

test('original whitespace and list start use the same coordinates as the server', () => {
  const source = '## 正文 [sec_script]\n\n\n3. 第一\n4. 第二\n'
  const selection = resolveScriptSelection(scriptMarkdownToPlate(source), {
    anchor: { path: [2, 0], offset: 0 }, focus: { path: [2, 0], offset: 2 },
  }, source)!
  expect(selection.body).toBe(parseScriptDocument(source).sections[0]!.body)
  expect(selection.body.slice(selection.start, selection.end)).toBe('第二')
  expect(source.slice(selection.documentStart, selection.documentEnd)).toBe('第二')
})

test('leading empty editor blocks are trimmed in section coordinates', () => {
  const value = [
    { type: 'script-section', sectionId: 'sec_script', level: 2, children: [{ text: '正文' }] },
    { type: 'p', children: [{ text: '' }] },
    { type: 'p', children: [{ text: '甲乙' }] },
  ]
  const selection = resolveScriptSelection(value, { anchor: { path: [2, 0], offset: 0 }, focus: { path: [2, 0], offset: 1 } })!
  expect(selection).toMatchObject({ body: '甲乙', start: 0, end: 1 })
})

test('source mismatches and literal sentinel characters cannot produce false coordinates', () => {
  const value = scriptMarkdownToPlate('甲\uE000乙\uE001丙')
  const range = { anchor: { path: [0, 0], offset: 2 }, focus: { path: [0, 0], offset: 3 } }
  expect(resolveScriptSelection(value, range)?.text).toBe('乙')
  expect(resolveScriptSelection(value, range, '另一个版本')).toBeUndefined()
})
