import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '../../../../app/i18n-provider'
import { AgentDocumentArtifactCard } from './AgentDocumentArtifactCard'
import { AgentDocumentProgress } from './AgentDocumentProgress'

if (!globalThis.navigator?.languages) Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { language: 'en', languages: ['en'] } })

test('saved document cards show automatic application and read-only comparison/history actions', () => {
  const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}><I18nProvider>
    <AgentDocumentArtifactCard messageId="message_1" partIndex={0} part={{ type: 'document', protocol: 'markdown', text: 'The revised dialogue.', landing: {
      kind: 'committed', documentId: 'document_1', fromVersion: 1, toVersion: 2,
      stats: { addedLines: 1, deletedLines: 1, hunkCount: 1, addedChars: 10, deletedChars: 5 },
    } }} />
  </I18nProvider></QueryClientProvider>)
  expect(html).toContain('Document updated automatically')
  expect(html).toContain('View changes')
  expect(html).toContain('Version history')
  expect(html).not.toContain('Accept all')
  expect(html).not.toContain('Apply to document')
})

test('normalization displays public progress while model previews are private', () => {
  const html = renderToStaticMarkup(<I18nProvider><AgentDocumentProgress
    message={{ accountId: 'account_1', id: 'message_1', threadId: 'thread_1', role: 'assistant', status: 'streaming', orderIndex: 1, parts: [], createdAt: '2026-09-09T00:00:00.000Z', updatedAt: '2026-09-09T00:00:00.000Z' }}
    timeline={{ runId: 'run_1', threadId: 'thread_1', updatedAt: 1, steps: [{ data: { documentOperation: 'normalize', detailsVisible: false }, kind: 'llm', state: 'running', stepId: 'chain.generate', sequence: 1, lastEventSequence: 1, startedAt: Date.now(), preview: 'PRIVATE MODEL JSON' }] }}
  /></I18nProvider>)
  expect(html).toContain('Identify episodes')
  expect(html).toContain('preserving dialogue and story')
  expect(html).not.toContain('PRIVATE MODEL JSON')
})
