import { expect, test } from 'bun:test'
import { freeMarkdownToPlate, plateToScriptMarkdown } from '../src/script-value'
import { resolveScriptSelection } from '../src/script-offsets'

test('free Markdown renders headings and emphasis without assigning protocol identities', () => {
  const source = '## 标题 [sec_body]\n\n**重点**与*旁白*。\n\n#ep 1 [ep_0001]\nname: 这是对白\n<!-- qdn: 作者自己的注释 -->'
  const value = freeMarkdownToPlate(source)
  expect(value[0]?.type).toBe('h2')
  expect(value[1]?.children[0]).toMatchObject({ bold: true, text: '重点' })
  expect(JSON.stringify(value)).not.toMatch(/script-(?:section|record|meta|marker)/)
  expect(plateToScriptMarkdown(value)).toBe(source)
  const range = resolveScriptSelection(value, { anchor: { path: [1, 0], offset: 0 }, focus: { path: [1, 0], offset: 2 } }, source, 'document')
  expect(range).toMatchObject({ body: source, text: '重点' })
  expect(range?.sectionId).toBeUndefined()
  expect(source.slice(range!.start, range!.end)).toBe('重点')
})

test('unfamiliar syntax, separated lists and whitespace survive an edit elsewhere', () => {
  const samples = [
    '  【我的分集】\n@阿雨：$schema\n#ep 99 只是戏中信件\n\n尾声  ',
    '>没有空格\n\n末段',
    '```未闭合\n正文',
    '- 第一项\n\n- 第二项\n\n末段',
    '| 人物 | 意图 |\n|---|---|\n| 阿雨 | 回家 |\n\n末段',
    '#   标题\n\n***交错强调***\n\n末段',
    '   \n\n',
  ]
  for (const source of samples) {
    const value = freeMarkdownToPlate(source)
    expect(plateToScriptMarkdown(value)).toBe(source)
    value.push({ type: 'p', children: [{ text: '新增内容' }] })
    expect(plateToScriptMarkdown(value)).toBe(source + '\n\n新增内容')
  }
})
