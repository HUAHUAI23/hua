// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { EMPTY_CHAT_SNAPSHOT, type ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import { createPlaceStore } from '../src/client/place.ts'
import { SelectionEditor } from '../src/client/SelectionEditor.tsx'
import { markdownRange, selectedPassage } from '../src/client/selection.ts'
import { selectionMessage, selectionRule } from '../src/client/selectionMessage.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)

it.each([true, false])('按文字节点定位第二个加粗段落，保留两侧标记（自由格式 %s）', free => {
  const source = '**雾港**\n\n**雾港**'
  const point = { index: 1, text: '雾港' }
  expect(markdownRange(source, free, { ...point, offset: 0 }, { ...point, offset: 2 })).toEqual({ start: 10, end: 12 })
  expect(markdownRange(source, free, { ...point, offset: 0 }, { ...point, offset: 3 })).toBeUndefined()
  expect(markdownRange('**雾港**', free, { ...point, offset: 0 }, { ...point, offset: 2 })).toBeUndefined()
})

it('只读正文从第二个同名标题跨段落定位，保留段落间的标题符号', () => {
  const source = '# 雾港\n\n## 雾港\n\n灯塔\n\n## 夜航\n\n靠岸。'
  const { container } = render(<div data-manuscript-markdown=""><h1>雾港</h1><h2>雾港</h2><p>灯塔</p><h2>夜航</h2><p>靠岸。</p></div>)
  const range = document.createRange()
  range.setStart(container.querySelector('h2')!.firstChild!, 0)
  range.setEnd(container.querySelector('p:last-child')!.firstChild!, 2)
  range.getBoundingClientRect = () => new DOMRect()
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  const selected = selectedPassage(container, source, false)!
  expect(source.slice(selected.start, selected.end)).toBe('雾港\n\n灯塔\n\n## 夜航\n\n靠岸')
})

it.each([zh, en])('稿件锁定且会话未就绪时仍提供选段工具条（$selectionTitle）', locale => {
  render(<SelectionEditor identity="locked" title="稿件" source="雾港" free={false} disabled
    conversation={undefined} apply={vi.fn()} place={createPlaceStore()} t={key => locale[key]}>
    <textarea readOnly value="雾港" />
  </SelectionEditor>)
  const editor = screen.getByRole<HTMLTextAreaElement>('textbox')
  editor.focus()
  editor.setSelectionRange(0, 2)
  fireEvent.select(editor)
  expect(screen.getByText(locale.selectionLocked)).toBeTruthy()
  expect(screen.getByText(locale.selectionLoading)).toBeTruthy()
  expect(screen.getByRole('radio', { name: locale.rewriteSelection })).toHaveProperty('disabled', true)
  expect(screen.getByRole('button', { name: locale.sendSelection })).toHaveProperty('disabled', true)
})

it.each([zh, en])('按发送时的语言还原多行选段，区分原文、上版和要求（$selectionTitle）', locale => {
  const title = '雾港《灯塔》'
  const original = ['灯塔', '', locale.previousSuggestion, '> 夜色', locale.selectionRequest + '原句'].join('\n')
  const instruction = '保留“灯塔”与 {title}'
  const proposal = '另一版\n' + locale.selectionQuestion + '嵌在正文里'
  for (const ask of [true, false]) {
    const prompt = selectionMessage(key => locale[key], { title, original, proposal, instruction, ask })
    expect(prompt).toContain(title)
    expect(prompt).toContain(locale.previousSuggestion + '\n> 另一版')
    expect(selectionRule.match(prompt, 0)?.data).toEqual({ original, instruction, ask })
    expect(selectionRule.match(prompt, 1)).toBeUndefined()
    expect(selectionRule.match('转述：' + prompt, 0)).toBeUndefined()
    expect(selectionRule.match(prompt.replace(instruction, ''), 0)).toBeUndefined()
    expect(selectionRule.match(prompt.replace('> 灯塔', '灯塔'), 0)).toBeUndefined()
    expect(selectionRule.match(prompt.replace('> 另一版', '另一版'), 0)).toBeUndefined()
  }
})

const source = '正文：夜晚，灯塔的光落在海上。尾声'
const original = '夜晚，灯塔的光落在海上。'
function preview() {
  HTMLElement.prototype.scrollIntoView = vi.fn()
  const apply = vi.fn()
  const store = new Map<string, string>()
  const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, text: string) => { store.set(key, text) } }
  createPlaceStore(storage).write({ reviews: { work: {
    key: 'work', source, start: 3, end: 3 + original.length,
    instruction: '改时间和地点', versions: ['清晨，灯塔的光落在岸边。'], index: 0,
  } } })
  const place = createPlaceStore(storage)
  const element = (identity: string, content: string) =>
    <SelectionEditor identity={identity} title="雾港" source={content} conversation={undefined} apply={apply}
      free={false} disabled={false} t={key => zh[key]} place={place}><textarea defaultValue={content} /></SelectionEditor>
  const { rerender } = render(element('work', source))
  return { apply, place, switchTo: (identity: string, content: string) => { rerender(element(identity, content)) } }
}

it('重启恢复后逐处接受、放弃，一次写入且不触及两端文字', () => {
  const { apply, place } = preview()
  fireEvent.click(screen.getAllByRole('button', { name: zh.acceptPassage })[0]!)
  expect(apply).not.toHaveBeenCalled()
  fireEvent.click(screen.getAllByRole('button', { name: zh.dropPassage })[0]!)
  expect(apply).toHaveBeenCalledExactlyOnceWith('正文：清晨，灯塔的光落在海上。尾声')
  expect(place.read().reviews?.work).toBeUndefined()
})

it('全部接受与快捷键放弃分别写入一次和零次', () => {
  const { apply } = preview()
  fireEvent.click(screen.getByRole('button', { name: zh.acceptAll }))
  expect(apply).toHaveBeenCalledExactlyOnceWith('正文：清晨，灯塔的光落在岸边。尾声')
  cleanup()
  const second = preview()
  fireEvent.keyDown(screen.getByRole('textbox', { name: zh.editHint }), { ctrlKey: true, key: 'Backspace' })
  expect(second.apply).not.toHaveBeenCalled()
  expect(second.place.read().reviews?.work).toBeUndefined()
})

it('同名稿件和收到别人修改的稿件都不显示过期建议', () => {
  const { switchTo, apply } = preview()
  act(() => { switchTo('other', source) })
  expect(screen.queryByText(zh.acceptAll)).toBeNull()
  act(() => { switchTo('work', source + '另一句') })
  expect(screen.queryByText(zh.acceptAll)).toBeNull()
  expect(apply).not.toHaveBeenCalled()
})

it('快照就绪后才可发送，跳过旧轮次，切稿再选段不覆盖等待中的请求和已有版本', () => {
  HTMLElement.prototype.scrollIntoView = vi.fn()
  const place = createPlaceStore()
  place.write({ reviews: { first: { key: 'first', source, start: 3, end: 5, instruction: '换个时间', versions: ['黎明'], index: 0 } } })
  const send = vi.fn(async () => {})
  const getSnapshot = vi.fn<() => ChatSnapshot | undefined>()
  const listeners = new Set<() => void>()
  const chat = {
    getSnapshot,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  const element = (identity: string, content = source) =>
    <SelectionEditor key={identity} identity={identity} title="雾港" source={content} conversation={{ chat, send }} apply={vi.fn()}
      free={false} disabled={false} t={key => zh[key]} place={place}><textarea defaultValue={content} /></SelectionEditor>
  const select = () => {
    const editor = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '' })
    editor.focus()
    editor.setSelectionRange(3, 5)
    fireEvent.select(editor)
  }
  const { rerender } = render(element('first'))
  const input = screen.getByRole('textbox', { name: zh.editHint })
  fireEvent.change(input, { target: { value: '换个时间' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(screen.getByRole<HTMLButtonElement>('button', { name: zh.anotherSuggestion }).disabled).toBe(true)
  expect(send).not.toHaveBeenCalled()
  getSnapshot.mockReturnValue({ ...EMPTY_CHAT_SNAPSHOT, navigation: { items: () => [{ turn: 7, anchorKey: '7', prompt: '', response: '' }] } })
  act(() => { for (const listener of [...listeners]) listener() })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(send).toHaveBeenCalledOnce()
  const first = place.read().reviews!.first!
  expect(first.pending?.after).toBe(7)
  rerender(element('second'))
  select()
  expect(place.read().reviews?.first).toBe(first)
  rerender(element('first'))
  expect(screen.getByText(zh.waitingSelection)).toBeTruthy()
  expect(screen.getByText('黎明')).toBeTruthy()
  rerender(element('first', source + '手改'))
  expect(screen.queryByRole('group', { name: zh.selectionTitle })).toBeNull()
  expect(send).toHaveBeenCalledOnce()
})
