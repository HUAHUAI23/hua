import { expect, test } from 'bun:test'

import { agentChainPickerClassNames, agentChainSearchKeywords } from './AgentChainPicker'

test('agent chain picker uses a lined command-menu surface instead of stacked cards', () => {
  expect(agentChainPickerClassNames.command).toContain('rounded-md!')
  expect(agentChainPickerClassNames.command).toContain('border border-border')
  expect(agentChainPickerClassNames.command).toContain('shadow-floating')
  expect(agentChainPickerClassNames.command).toContain('[&_[data-slot=command-input-wrapper]]:border-b')

  expect(agentChainPickerClassNames.item).toContain('rounded-none')
  expect(agentChainPickerClassNames.item).toContain('bg-popover')
  expect(agentChainPickerClassNames.item).toContain('data-selected:!bg-transparent')
  expect(agentChainPickerClassNames.item).toContain('hover:!bg-surface-container-low')
  expect(agentChainPickerClassNames.item).not.toContain('data-[checked=true]:bg')

  expect(agentChainPickerClassNames.itemBorder).toContain('border-t border-border')
  expect(agentChainPickerClassNames.statusDot).toContain('group-data-[checked=true]/chain:bg-primary')
})

test('agent chain search keywords include localized copy, stable key tokens, and bilingual aliases', () => {
  const keywords = agentChainSearchKeywords(
    {
      family: 'conversation',
      key: 'conversation.general',
      resultKind: 'text',
    },
    '通用对话',
    '围绕创意、工作流、文件和画布上下文进行讨论。',
  )

  expect(keywords).toContain('通用对话')
  expect(keywords).toContain('围绕创意、工作流、文件和画布上下文进行讨论。')
  expect(keywords).toContain('conversation.general')
  expect(keywords).toContain('conversation general')
  expect(keywords).toContain('general chat')
  expect(keywords).toContain('聊天')
})

test('agent chain search keywords de-duplicate repeated aliases case-insensitively', () => {
  const keywords = agentChainSearchKeywords(
    {
      family: 'writing',
      key: 'writing.novel',
      resultKind: 'text',
    },
    'Novel writing',
    'Draft fiction.',
  )

  expect(keywords.filter((keyword) => keyword.toLocaleLowerCase() === 'novel writing')).toHaveLength(1)
})
