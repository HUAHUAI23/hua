import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { HelpMessage } from '@mina/contracts/modules/product-help'

import { I18nProvider } from '../../../app/i18n-provider'
import { HelpConversationMessages } from './HelpMessageView'

test('renders live SSE text over the matching persisted streaming placeholder', () => {
  const placeholder: HelpMessage = {
    id: 'answer-1', conversationId: 'conversation-1', role: 'assistant', parts: [], status: 'streaming',
    createdAt: '2026-12-07T00:00:00.000Z',
  }
  const html = renderToStaticMarkup(<I18nProvider><HelpConversationMessages
    messages={[placeholder]}
    live={{ messageId: placeholder.id, question: [{ type: 'text', text: 'Why?' }], text: 'Incremental answer', activities: [], phase: 'generating' }}
    onRated={() => {}}
  /></I18nProvider>)

  expect(html).toContain('Incremental answer')
  expect(html).toContain('Writing the answer…')
})
