import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PromptPreset, PromptPresetId } from '@hua/prompt-presets/types'
import { expect, it, vi } from 'vitest'
import { fillTemplate, templateSource } from '../src/client/domain.ts'

it('同名模板按选中行和会话填写，普通模板直接插入，支持分类和正文搜索', async () => {
  const plain: PromptPreset = {
    id: brandString<PromptPresetId>('a'), category: '故事', name: '夜景', template: '月光', variables: [], builtin: false,
  }
  const fill = { ...plain, id: brandString<PromptPresetId>('b'), template: '{{主题}}', variables: ['主题'] }
  const start = vi.fn(() => true)
  const source = templateSource(async () => [plain, fill], () => '模板', new Map([['chat', start]]))
  const session = { sessionId: brandString<SessionId>('chat') }
  const controller = new AbortController()
  const find = (query: string) => source.candidates(session, { signal: controller.signal, query, position: 'leading', drilled: false })
  const items = await find('夜景')
  expect(items.map(item => item.section)).toEqual(['模板', '模板'])
  expect(await find('故事')).toEqual(items)
  expect(await find('月光')).toEqual([items[0]])
  const span = { start: 0, end: 3, draftRev: 1 }
  const pick = (index: number) => source.onPick({ session, candidate: items[index]!, span, position: 'leading', via: 'menu', action: 'pick' })
  expect(pick(0)).toEqual({ text: '月光' })
  expect(pick(1)).toBe('handled')
  expect(start).toHaveBeenCalledWith(fill, span)
  controller.abort()
  expect(await find('')).toEqual([])
})

it('保留旧模板的空格、重复变量和特殊名称，超长展开不能发送', () => {
  const values = new Map([['__proto__', '$&{{主角}}'], ['主角', '云']])
  expect(fillTemplate('{{ __proto__ }} · {{ 主角 }}{{主角}}', values)).toBe('$&{{主角}} · 云云')
  expect(fillTemplate('{{主角}}'.repeat(22000), values)).toBeUndefined()
})
