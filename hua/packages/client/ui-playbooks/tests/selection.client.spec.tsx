// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createPlaceStore } from '../src/client/place.ts'
import { SelectionEditor } from '../src/client/SelectionEditor.tsx'
import { markdownRange } from '../src/client/selection.ts'
import { zh } from '../src/client/locales.ts'

afterEach(cleanup)

it.each([true, false])('按文字节点定位第二个加粗段落，保留两侧标记（自由格式 %s）', free => {
  const source = '**雾港**\n\n**雾港**'
  const point = { index: 1, text: '雾港' }
  expect(markdownRange(source, free, { ...point, offset: 0 }, { ...point, offset: 2 })).toEqual({ start: 10, end: 12 })
  expect(markdownRange(source, free, { ...point, offset: 0 }, { ...point, offset: 3 })).toBeUndefined()
  expect(markdownRange('**雾港**', free, { ...point, offset: 0 }, { ...point, offset: 2 })).toBeUndefined()
})

const source = '正文：夜晚，灯塔的光落在海上。尾声'
const original = '夜晚，灯塔的光落在海上。'
function preview() {
  HTMLElement.prototype.scrollIntoView = vi.fn()
  const apply = vi.fn()
  const store = new Map<string, string>()
  const storage = { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, text: string) => { store.set(key, text) } }
  createPlaceStore(storage).write({ review: {
    key: 'work', source, start: 3, end: 3 + original.length,
    instruction: '改时间和地点', versions: ['清晨，灯塔的光落在岸边。'], index: 0,
  } })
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
  expect(place.read().review).toBeUndefined()
})

it('全部接受与快捷键放弃分别写入一次和零次', () => {
  const { apply } = preview()
  fireEvent.click(screen.getByRole('button', { name: zh.acceptAll }))
  expect(apply).toHaveBeenCalledExactlyOnceWith('正文：清晨，灯塔的光落在岸边。尾声')
  cleanup()
  const second = preview()
  fireEvent.keyDown(screen.getByRole('textbox', { name: zh.editHint }), { ctrlKey: true, key: 'Backspace' })
  expect(second.apply).not.toHaveBeenCalled()
  expect(second.place.read().review).toBeUndefined()
})

it('同名稿件和收到别人修改的稿件都不显示过期建议', () => {
  const { switchTo, apply } = preview()
  act(() => { switchTo('other', source) })
  expect(screen.queryByText(zh.acceptAll)).toBeNull()
  act(() => { switchTo('work', source + '另一句') })
  expect(screen.queryByText(zh.acceptAll)).toBeNull()
  expect(apply).not.toHaveBeenCalled()
})
