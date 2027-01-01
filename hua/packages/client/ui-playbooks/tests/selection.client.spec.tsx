// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { EMPTY_CHAT_SNAPSHOT, type ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import { MarkdownText } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { passageComposer } from './workbench.client.ts'
import * as selection from '../src/client/selection.ts'
import { PassageDock } from '../src/client/conversationDock.tsx'
import { createPlaceStore } from '../src/client/place.ts'
import { SelectionEditor } from '../src/client/SelectionEditor.tsx'
import { markdownRange, selectedPassage } from '../src/client/selection.ts'
import { selectionMessage, selectionRule, suggestedText } from '../src/client/selectionMessage.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(() => { cleanup(); vi.restoreAllMocks() })

const submission = { subscribe: () => () => {}, getSnapshot: () => 'ready' as const }

it.each([true, false])('按文字节点定位第二个加粗段落，保留两侧标记（自由格式 %s）', free => {
  const source = '**雾港**\n\n**雾港**'
  const point = { index: 1, text: '雾港' }
  expect(markdownRange(source, free, { ...point, offset: 0 }, { ...point, offset: 2 })).toEqual({ start: 10, end: 12 })
  expect(markdownRange(source, free, { ...point, offset: 0 }, { ...point, offset: 3 })).toBeUndefined()
  expect(markdownRange('**雾港**', free, { ...point, offset: 0 }, { ...point, offset: 2 })).toBeUndefined()
})

function selectMarkdown(source: string, first: string, last = first, start = 0, end?: number) {
  const labels = { code: { copyLabel: zh.copyText, copiedLabel: zh.copiedText }, footnotes: zh.footnotes }
  const { container } = render(<div data-manuscript-markdown=""><MarkdownText labels={labels} sourcePositions text={source} /></div>)
  const range = document.createRange()
  range.selectNodeContents(container.querySelector(first)!)
  if (start) range.setStart(container.querySelector(first)!.querySelector('span')!.firstChild!, start)
  if (end !== undefined) range.setEnd(container.querySelector(last)!.querySelector('span')!.firstChild!, end)
  else range.setEndAfter(container.querySelector(last)!)
  range.getBoundingClientRect = () => new DOMRect()
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  return selectedPassage(container, source, false)!
}

it.each(['> 林岚出场。\n> 船靠岸。', '- 林岚出场。\n  船靠岸。'])('无关续行不影响同名标题或跨段选区 %s', block => {
  const source = `# 雾港\n\n## 雾港\n\n灯塔\n\n## 夜航\n\n靠岸。\n\n${block}`
  expect(selectMarkdown(source, 'h2')).toMatchObject({ start: 9, end: 11 })
  const selected = selectMarkdown(source, 'h2', 'h2:last-of-type + p', 1, 2)
  expect('visibleText' in selected && selected.visibleText).toMatch(/^港\s*灯塔\s*夜航\s*靠岸$/u)
  expect(source.slice(selected.start, selected.end)).toBe('港\n\n灯塔\n\n## 夜航\n\n靠岸')
})

it('实体解码后仍修改可见标题，无法对应的局部选区和跨隐藏定义的选区只可提问', () => {
  const source = '## A &amp; B\n\n[资料]: /doc "A & B"\n\nA & B'
  const selected = selectMarkdown(source, 'h2')
  expect(selected).toMatchObject({ visibleText: 'A & B' })
  expect(source.slice(0, selected.start) + '海港' + source.slice(selected.end)).toBe('## 海港\n\n[资料]: /doc "A & B"\n\nA & B')
  expect(selectMarkdown(source, 'h2', 'h2', 2, 3)).toMatchObject({ quote: '&' })
  expect(selectMarkdown(source, 'h2', 'p')).toHaveProperty('quote')
  expect(selectMarkdown(source, 'p')).toMatchObject({ start: source.lastIndexOf('A & B'), end: source.length })
})

it.each(['Esc', '移除', '稿内收起', '编辑器无法定位'])('重选只可提问的文字后%s不恢复旧引用', how => {
  const place = createPlaceStore()
  const text = '## A &amp; B'
  const other = { key: 'other', source: '旧稿', start: 0, end: 2, instruction: '', versions: [], index: 0 }
  place.write({ reviews: { other } })
  const labels = { code: { copyLabel: zh.copyText, copiedLabel: zh.copiedText }, footnotes: zh.footnotes }
  const { container } = render(<SelectionEditor identity="work" title="稿件" source={text} free disabled={false}
    conversation={undefined} place={place} t={key => zh[key]}>
    <div data-manuscript-markdown=""><MarkdownText labels={labels} sourcePositions text={text} /></div>
    <span data-slate-string="">无法定位</span>
  </SelectionEditor>)
  const select = (selector: string, start: number, end: number) => {
    const element = container.querySelector(selector)!
    const node = element.firstChild!
    window.getSelection()!.setBaseAndExtent(node, start, node, end)
    fireEvent.mouseUp(element)
  }
  select('h2 span', 0, 5)
  expect(place.read().reviews?.work?.visibleText).toBe('A & B')
  if (how === '编辑器无法定位') select('[data-slate-string]', 0, 2)
  else select('h2 span', 2, 3)
  expect(screen.getByText(zh.selectionUnmapped)).toBeTruthy()
  expect(place.read().reviews).toEqual({ other })
  const remove = screen.getByRole('button', { name: zh.selectionRemove })
  if (how === 'Esc') fireEvent.keyDown(remove, { key: 'Escape' })
  else if (how === '稿内收起') select('h2 span', 2, 2)
  else fireEvent.click(remove)
  expect(screen.queryByRole('group', { name: zh.selectionTitle })).toBeNull()
})

it.each([zh, en])('选区跨过加粗文字，重启后仍预览可见文字并用原文发送（$selectionTitle）', locale => {
  const text = '看见**灯塔**了'
  const send = vi.fn(async (_prompt: string) => {})
  const conversation = { submission, chat: { subscribe: () => () => {}, getSnapshot: () => EMPTY_CHAT_SNAPSHOT }, ...passageComposer(send) }
  let saved: string | null = null
  const storage = { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value } }
  const open = () => render(
    <SelectionEditor identity="work" title="稿件" source={text} free disabled={false}
      conversation={conversation} apply={vi.fn()} place={createPlaceStore(storage)} t={key => locale[key]}>
      <p><span data-slate-string="">看见</span><strong data-slate-string="">灯塔</strong><span data-slate-string="">了</span></p>
    </SelectionEditor>,
  )
  const { container, unmount } = open()
  const spans = container.querySelectorAll('[data-slate-string]')
  const range = document.createRange()
  range.setStart(spans[0]!.firstChild!, 1)
  range.setEnd(spans[2]!.firstChild!, 1)
  range.getBoundingClientRect = () => new DOMRect()
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  fireEvent.mouseUp(spans[2]!)
  expect(screen.getByText('见灯塔了')).toBeTruthy()
  unmount()
  open()
  expect(screen.getByText('见灯塔了')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: locale.polish }))
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('> 见**灯塔**了'))
})

it.each([zh, en])('稿件锁定且会话未就绪时仍显示引用和限制（$selectionTitle）', locale => {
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
  expect(screen.queryByRole('button', { name: locale.polish })).toBeNull()
  expect(screen.getByRole('button', { name: locale.selectionRemove }).textContent).toContain('雾港')
})

it('浏览器折叠选区后仍引用原文，在稿件内移动光标才清除', () => {
  render(<SelectionEditor identity="draft" title="稿件" source="海港和灯塔" free={false} disabled={false}
    conversation={undefined} apply={vi.fn()} place={createPlaceStore()} t={key => zh[key]}>
    <textarea defaultValue="海港和灯塔" />
  </SelectionEditor>)
  const editor = screen.getByRole<HTMLTextAreaElement>('textbox')
  editor.focus()
  editor.setSelectionRange(0, 2)
  fireEvent.select(editor)
  expect(screen.getByText('海港')).toBeTruthy()
  editor.setSelectionRange(3, 5)
  fireEvent.select(editor)
  editor.setSelectionRange(5, 5)
  fireEvent.select(editor)
  expect(screen.getByText('灯塔')).toBeTruthy()
  fireEvent.keyUp(editor, { key: 'ArrowLeft' })
  expect(screen.queryByRole('group', { name: zh.selectionTitle })).toBeNull()
})

it.each([zh, en])('按发送时的语言还原多行选段，区分原文、上版和要求（$selectionTitle）', locale => {
  expect(suggestedText('### ' + locale.suggestionLabel + '\r\n雾港\n\n## 灯塔')).toBe('雾港\n\n## 灯塔')
  expect(suggestedText('答案\n### ' + locale.suggestionLabel + '\n雾港')).toBeUndefined()
  const title = '雾港《灯塔》'
  const original = ['灯塔', '', locale.previousSuggestion, '> 夜色', locale.selectionRequest + '原句'].join('\n')
  const instruction = '保留“灯塔”与 {title}'
  const proposal = '另一版\n' + locale.selectionQuestion + '嵌在正文里'
  for (const intent of ['auto', 'ask', 'rewrite'] as const) {
    const prompt = selectionMessage(key => locale[key], { title, original, proposal, instruction, intent })
    expect(prompt).toContain(title)
    expect(prompt).toContain(locale.previousSuggestion + '\n> 另一版')
    expect(selectionRule.match(prompt, 0)?.data).toEqual({ title, original, proposal, instruction, intent })
    expect(selectionRule.match(prompt, 1)).toBeUndefined()
    expect(selectionRule.match('转述：' + prompt, 0)).toBeUndefined()
    expect(selectionRule.match(prompt.replace(instruction, ''), 0)).toBeUndefined()
    expect(selectionRule.match(prompt.replace('> 灯塔', '灯塔'), 0)).toBeUndefined()
    expect(selectionRule.match(prompt.replace('> 另一版', '另一版'), 0)).toBeUndefined()
  }
})

const source = '正文：夜晚，灯塔的光落在海上。尾声'
const original = '夜晚，灯塔的光落在海上。'
function preview(content = source, { start, end } = { start: 3, end: 3 + original.length }, proposal = '清晨，灯塔的光落在岸边。') {
  HTMLElement.prototype.scrollIntoView = vi.fn()
  const apply = vi.fn()
  const store = new Map<string, string>()
  const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, text: string) => { store.set(key, text) } }
  createPlaceStore(storage).write({ reviews: { work: {
    key: 'work', source: content, start, end,
    instruction: '改时间和地点', versions: [proposal], index: 0,
  } } })
  const place = createPlaceStore(storage)
  const element = (identity: string, content: string) =>
    <SelectionEditor identity={identity} title="雾港" source={content} conversation={undefined} apply={apply}
      free={false} disabled={false} t={key => zh[key]} place={place}><textarea defaultValue={content} /></SelectionEditor>
  const { rerender } = render(element('work', content))
  return { apply, place, switchTo: (identity: string, content: string) => { rerender(element(identity, content)) } }
}

for (const prefix of ['', '\uFEFF']) {
  it.each([
    ['## 雾港\n\n林岚出场。', 'h2', '雾港', '## 晴天\n\n林岚出场。'],
    ['## 雾港\n\n林岚出场。', 'p', '林岚出场。', '## 雾港\n\n晴天'],
    ['海上**起雾**了。', 'strong', '起雾', '海上**晴天**了。'],
  ])(`接受修改时保留选区外的原文（${prefix ? '有' : '无'} BOM）%s %s`, (markdown, selector, selected, expected) => {
    const text = prefix + markdown
    const range = selectMarkdown(text, selector)
    expect(text.slice(range.start, range.end)).toBe(selected)
    const { apply } = preview(text, range, '晴天')
    fireEvent.click(screen.getByRole('button', { name: zh.acceptPassage }))
    expect(apply).toHaveBeenCalledExactlyOnceWith(prefix + expected)
  })
}

it.each(['普通回答', '原文', '相同建议', '失败', '新建议'])('逐处放弃后提问，等待和重启后处理%s', async outcome => {
  HTMLElement.prototype.scrollIntoView = vi.fn()
  const proposal = '清晨，灯塔的光落在岸边。'
  let saved: string | null = null
  const storage = { getItem: () => saved, setItem: (_key: string, value: string) => { saved = value } }
  createPlaceStore(storage).write({ reviews: { work: {
    key: 'work', source, start: 3, end: 3 + original.length, instruction: '调整', versions: [proposal], index: 0,
  } } })
  const apply = vi.fn()
  const send = vi.fn(async () => { if (outcome === '失败') throw new Error('offline') })
  const chat = { subscribe: () => () => {}, getSnapshot: () => EMPTY_CHAT_SNAPSHOT }
  const reply = vi.spyOn(selection, 'selectionReply').mockReturnValue(undefined)
  const element = document.createElement('div')
  const target = { element, append: () => false }
  const composer = passageComposer(send)
  const open = () => render(<PassageDock.Provider value={{ target, setHint: vi.fn(), fallback: null }}>
    <SelectionEditor identity="work" title="稿件" source={source} free={false} disabled={false}
      conversation={{ submission, chat, ...composer }} place={createPlaceStore(storage)} t={key => zh[key]} apply={apply}>
      <textarea defaultValue={source} />
    </SelectionEditor>
  </PassageDock.Provider>)
  const view = open()
  fireEvent.click(screen.getAllByRole('button', { name: zh.dropPassage })[0]!)
  act(() => { composer.submit('为什么？') })
  expect(send).toHaveBeenCalledOnce()
  const remaining = () => screen.getAllByRole('button', { name: zh.acceptPassage })
  expect(remaining()).toHaveLength(1)
  if (outcome === '失败') {
    await vi.waitFor(() => { expect(element.textContent).toContain(zh.selectionFailed) })
  } else {
    expect(element.textContent).toContain(zh.waitingSelection)
    expect(remaining()[0]).toHaveProperty('disabled', true)
    view.unmount()
    const answers: Record<string, string> = {
      普通回答: '为了衬托气氛', 原文: '### 修改建议\n' + original, 相同建议: '### 修改建议\n' + proposal,
      新建议: '### 修改建议\n中午，灯塔的光落在岸边。',
    }
    reply.mockReturnValue(answers[outcome])
    open()
  }
  expect(remaining()).toHaveLength(outcome === '新建议' ? 2 : 1)
  fireEvent.click(screen.getByRole('button', { name: zh.acceptAll }))
  const time = outcome === '新建议' ? '中午' : '夜晚'
  expect(apply).toHaveBeenCalledExactlyOnceWith('正文：' + time + '，灯塔的光落在岸边。尾声')
  expect(send).toHaveBeenCalledOnce()
})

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
  fireEvent.keyDown(screen.getByRole('button', { name: zh.acceptAll }), { ctrlKey: true, key: 'Backspace' })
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

it('插话只匹配当前轮新增的选段消息，也能匹配转为排队的下一轮', () => {
  const prompt = '选段问题'
  const question = { content: [{ type: 'text', text: prompt }] }
  const steering = [question]
  const turns = [{ turn: 7, anchorKey: '7', prompt: '', response: '' }]
  const turnDataSource = (turn: number, kind: string) => {
    const messages = turn === 7 ? steering : [question]
    const tail = { closing: { status: 'settled', blocks: [{ kind: 'text', text: '回复' + String(turn) }] } }
    const rows = { 'turn-tail': [tail], [turn === 7 ? 'steering' : 'user']: messages }
    return { getSnapshot: () => rows[kind] ?? [], subscribe: () => () => {} }
  }
  const snapshot = {
    ...EMPTY_CHAT_SNAPSHOT, navigation: { items: () => turns },
    nodes: { ...EMPTY_CHAT_SNAPSHOT.nodes, turnDataSource: turnDataSource as ChatSnapshot['nodes']['turnDataSource'] },
  }
  expect(selection.selectionReply(snapshot, prompt, 7, 1)).toBeUndefined()
  steering.push(question)
  expect(selection.selectionReply(snapshot, prompt, 7, 1)).toBe('回复7')
  turns.push({ turn: 8, anchorKey: '8', prompt: '', response: '' })
  expect(selection.selectionReply(snapshot, prompt, 7, 2)).toBe('回复8')
  expect(selection.selectionReply(snapshot, prompt, 7)).toBe('回复8')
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
  const getSubmission = vi.fn<() => 'ready' | 'locked'>(() => 'locked')
  const submission = { subscribe: (listener: () => void) => chat.subscribe(listener), getSnapshot: getSubmission }
  const composer = passageComposer(send)
  const element = (identity: string, content = source) =>
    <SelectionEditor key={identity} identity={identity} title="雾港" source={content} conversation={{ chat, submission, ...composer }} apply={vi.fn()}
      free={false} disabled={false} t={key => zh[key]} place={place}><textarea defaultValue={content} /></SelectionEditor>
  const select = () => {
    const editor = screen.getByRole<HTMLTextAreaElement>('textbox', { name: '' })
    editor.focus()
    editor.setSelectionRange(3, 5)
    fireEvent.select(editor)
  }
  const { rerender } = render(element('first'))
  const again = screen.getByRole('button', { name: zh.anotherSuggestion })
  fireEvent.click(again)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: zh.anotherSuggestion }).disabled).toBe(true)
  expect(send).not.toHaveBeenCalled()
  getSnapshot.mockReturnValue({ ...EMPTY_CHAT_SNAPSHOT, navigation: { items: () => [{ turn: 7, anchorKey: '7', prompt: '', response: '' }] } })
  act(() => { for (const listener of [...listeners]) listener() })
  expect(again).toHaveProperty('disabled', true)
  fireEvent.click(again)
  expect(send).not.toHaveBeenCalled()
  getSubmission.mockReturnValue('ready')
  act(() => { for (const listener of [...listeners]) listener() })
  fireEvent.click(again)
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
