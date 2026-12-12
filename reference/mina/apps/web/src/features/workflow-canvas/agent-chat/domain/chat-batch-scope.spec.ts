import { describe, expect, test } from 'bun:test'
import type { ChatMessage } from '@mina/contracts/modules/chat'

import { messagesForDocumentBatch } from './chat-batch-scope'

const message = (
  id: string,
  role: 'user' | 'assistant',
  orderIndex: number,
  batchId?: string,
): ChatMessage => ({
  accountId: 'account_1',
  createdAt: '2026-08-31T00:00:00.000Z',
  id,
  orderIndex,
  parts: batchId
    ? [{ batch: { id: batchId, index: 1, label: batchId }, protocol: 'markdown', text: id, type: 'document' }]
    : [{ text: id, type: 'text' }],
  role,
  status: 'sent',
  threadId: 'thread_1',
  updatedAt: '2026-08-31T00:00:00.000Z',
})

describe('messagesForDocumentBatch', () => {
  test('shows only the selected batch turns plus the pending user turn', () => {
    const messages = [
      message('u1', 'user', 0),
      message('a1', 'assistant', 1, 'batch_1'),
      message('u2', 'user', 2),
      message('a2', 'assistant', 3, 'batch_2'),
      message('u3', 'user', 4),
    ]
    expect(messagesForDocumentBatch(messages, 'batch_2').map((item) => item.id))
      .toEqual(['u2', 'a2', 'u3'])
  })
})

test('keeps the streaming, retrying and failed current turn visible before an artifact exists', () => {
  for (const status of ['streaming', 'retrying', 'failed'] as const) {
    const messages = [message('u1', 'user', 0), { ...message('a1', 'assistant', 1), status }]
    expect(messagesForDocumentBatch(messages, 'batch_1').map(item => item.id)).toEqual(['u1', 'a1'])
  }
})

test('uses live and persisted batch routing, including failed runs, without leaking to another batch', () => {
  const assistant = { ...message('a1', 'assistant', 1), status: 'failed' as const,
    runTimeline: { messageId: 'a1', runId: 'run_1', threadId: 'thread_1', updatedAt: '2026-09-09T00:00:00.000Z', steps: [{
      data: { batchId: 'batch_1', detailsVisible: false }, eventSequence: 1, kind: 'chain' as const, sequence: 1,
      startedAt: '2026-09-09T00:00:00.000Z', state: 'complete' as const, stepId: 'document.prepare',
    }] },
  }
  const messages = [message('u1', 'user', 0), assistant]
  expect(messagesForDocumentBatch(messages, 'batch_1').map(item => item.id)).toEqual(['u1', 'a1'])
  expect(messagesForDocumentBatch(messages, 'batch_2')).toEqual([])
  const { runTimeline: _persisted, ...liveMessage } = assistant
  const timeline = { messageId: 'a1', runId: 'run_1', threadId: 'thread_1', updatedAt: 1, steps: [{
    data: { batchId: 'batch_1' }, kind: 'chain' as const, lastEventSequence: 1, sequence: 1,
    startedAt: 1, state: 'running' as const, stepId: 'document.prepare',
  }] }
  expect(messagesForDocumentBatch([messages[0]!, liveMessage], 'batch_2', { a1: timeline })).toEqual([])
})

test('routes a later revision using its durable landing even without import metadata', () => {
  const assistant = message('a1', 'assistant', 1)
  assistant.parts = [{ type: 'document', protocol: 'markdown', text: 'revised', landing: { kind: 'committed', batchId: 'batch_2', documentId: 'doc_2', fromVersion: 2, toVersion: 3 } }]
  expect(messagesForDocumentBatch([message('u1', 'user', 0), assistant], 'batch_2').map(item => item.id)).toEqual(['u1', 'a1'])
})
