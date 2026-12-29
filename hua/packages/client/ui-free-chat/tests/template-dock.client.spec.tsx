// @vitest-environment jsdom
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PromptPresetId } from '@hua/prompt-presets/types'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TemplateDock } from '../src/client/TemplateDock.tsx'
import { zh } from '../src/client/locales.ts'
import type { StartTemplate } from '../src/client/domain.ts'

afterEach(cleanup)

it('填空可返回修改、取消，插入失败保留输入，且不会发送或替换原选区', async () => {
  const editors = new Map<string, StartTemplate>()
  const insertText = vi.fn(() => true)
  const span = { start: 0, end: 1, draftRev: 1 }
  const submit = vi.fn()
  const inputActions = { insertText, submit, captureInsertion: () => ({ start: 2, end: 4, draftRev: 3 }) }
  render(<TemplateDock id={brandString<SessionId>('chat')} inputActions={inputActions} disabled={false} editors={editors} t={key => zh[key]} focus={vi.fn()} binding={async () => '长期文本'} clear={async () => {}} />)
  fireEvent.click(await screen.findByText('清除'))
  const item = { id: brandString<PromptPresetId>('a'), name: '概要', category: '故事', template: '{{角色}}与{{地点}}', variables: ['角色', '地点'], builtin: false }
  const start = () => { act(() => { editors.get('chat')!(item, span) }) }
  start()
  fireEvent.click(screen.getByText('取消'))
  start()
  const next = () => { fireEvent.click(screen.getByText('下一项')) }
  fireEvent.change(screen.getByLabelText('角色'), { target: { value: '青鸟' } })
  next()
  fireEvent.change(screen.getByLabelText('地点'), { target: { value: '森林' } })
  fireEvent.click(screen.getByText('上一项'))
  expect(screen.getByDisplayValue('青鸟')).toBeDefined()
  next()
  insertText.mockReturnValueOnce(false)
  fireEvent.click(screen.getByText('填入输入框'))
  expect(screen.getByRole('alert').textContent).toBe(zh.retry)
  expect(screen.getByDisplayValue('森林')).toBeDefined()
  fireEvent.click(screen.getByText('填入输入框'))
  expect(insertText).toHaveBeenLastCalledWith('青鸟与森林', { start: 4, end: 4, draftRev: 3 })
  expect(submit).not.toHaveBeenCalled()
})
