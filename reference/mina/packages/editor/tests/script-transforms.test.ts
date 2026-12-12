import { expect, test } from 'bun:test'
import { createPlateEditor } from 'platejs/react'
import { parseScriptDocument } from '../src/script-protocol'
import { ScriptEditorKit } from '../src/kits'
import { insertScriptRecord, scriptCommandRange } from '../src/script-transforms'
import { plateToScriptMarkdown, scriptMarkdownToPlate } from '../src/script-value'

const source = '## 人物 [sec_cast]\n\n#char 1 [ch_first]\nname: 林夏\n---\n正文'
const create = (content = source) => createPlateEditor({ plugins: ScriptEditorKit, value: scriptMarkdownToPlate(content) })
const output = (editor: ReturnType<typeof create>) => parseScriptDocument(plateToScriptMarkdown(editor.children))

test('heading-only skeletons have editable bodies without changing untouched markdown', () => {
  const skeleton = '## 一、商业定位与受众画像 [sec_audience]\n\n## 二、主角4维人设卡 [sec_protagonist]\n\n## 三、宏观戏剧张力设计 [sec_tension]\n\n## 四、脱水版故事梗概正文 [sec_synopsis]'
  const editor = create(skeleton)
  expect(editor.children.map((node) => node.type)).toEqual(['script-section', 'p', 'script-section', 'p', 'script-section', 'p', 'script-section', 'p'])
  expect(plateToScriptMarkdown(editor.children)).toBe(skeleton)
  editor.tf.select({ path: [1, 0], offset: 0 })
  editor.tf.insertText('手工填写受众')
  expect(output(editor).sections.map(({ id, body }) => ({ id, body }))).toEqual([
    { id: 'sec_audience', body: '手工填写受众' }, { id: 'sec_protagonist', body: '' },
    { id: 'sec_tension', body: '' }, { id: 'sec_synopsis', body: '' },
  ])
  editor.tf.undo()
  expect(plateToScriptMarkdown(editor.children)).toBe(skeleton)
  editor.tf.select({ path: [7, 0], offset: 0 })
  editor.tf.insertText('梗概正文')
  expect(output(editor).sections.at(-1)?.body).toBe('梗概正文')
  expect(output(editor).sections.map((section) => section.id)).toEqual(['sec_audience', 'sec_protagonist', 'sec_tension', 'sec_synopsis'])
})

test('enter splits a section into one heading and a paragraph without duplicating the anchor', () => {
  const editor = create()
  editor.tf.select({ path: [0, 0], offset: 1 })
  editor.tf.insertBreak()
  expect(output(editor).sections.map((section) => section.id)).toEqual(['sec_cast'])
  expect(editor.children[1]!.type).toBe('p')
  expect(output(editor).records[0]?.id).toBe('ch_first')
})

test('enter and pasted multiline text in a field never duplicate the key', () => {
  const editor = create()
  editor.tf.select({ path: [1, 0, 0, 0], offset: 2 })
  editor.tf.insertText('\n甲\n乙')
  editor.tf.insertBreak()
  expect(output(editor).records[0]?.meta.name).toBe('林夏 甲 乙')
  expect(editor.selection?.anchor.path).toEqual([1, 1, 0])
  expect(plateToScriptMarkdown(editor.children).match(/name:/g)).toHaveLength(1)
})

test('inserting a record inside a card produces a top-level sibling with its identity intact', () => {
  const editor = create()
  editor.tf.select({ path: [1, 1, 0], offset: 1 })
  insertScriptRecord(editor, 'char')
  editor.tf.insertText('新人物')
  const parsed = output(editor)
  expect(parsed.records).toHaveLength(2)
  expect(parsed.records[1]).toMatchObject({ kind: 'char', no: 2, meta: { name: '新人物' } })
  expect(parsed.records[1]?.id).toMatch(/^ch_[a-z0-9_]+$/)
  expect(parsed.warnings).toEqual([])
  expect(editor.children[2]!.type).toBe('script-record')
})

test('backspace at a record body or section boundary does not erase protocol structure', () => {
  const editor = create()
  const before = plateToScriptMarkdown(editor.children)
  editor.tf.select({ path: [1, 1, 0], offset: 0 })
  editor.tf.deleteBackward('character')
  expect(plateToScriptMarkdown(editor.children)).toBe(before)
  editor.tf.select({ path: [0, 0], offset: 0 })
  editor.tf.deleteBackward('character')
  expect(plateToScriptMarkdown(editor.children)).toBe(before)
})

test('command range includes exactly the slash query and excludes prose slashes', () => {
  const editor = create('/人物')
  editor.tf.select({ path: [0, 0], offset: 3 })
  expect(scriptCommandRange(editor)?.query).toBe('人物')
  editor.tf.setValue(scriptMarkdownToPlate('台词/人物'))
  editor.tf.select({ path: [0, 0], offset: 5 })
  expect(scriptCommandRange(editor)).toBeUndefined()
})


test('text inserted before the first section does not concatenate with its heading', () => {
  const editor = create()
  editor.tf.select({ path: [0, 0], offset: 0 })
  editor.tf.insertBreak()
  editor.tf.insertText('前言')
  const parsed = output(editor)
  expect(parsed.sections[0]).toMatchObject({ id: 'sec_cast', title: '人物' })
  expect(plateToScriptMarkdown(editor.children)).toStartWith('前言\n\n## 人物')
})

test('undo restores the original protocol after a heading split', () => {
  const editor = create()
  editor.tf.select({ path: [0, 0], offset: 1 })
  editor.tf.insertBreak()
  editor.tf.undo()
  expect(plateToScriptMarkdown(editor.children)).toBe(source)
})
