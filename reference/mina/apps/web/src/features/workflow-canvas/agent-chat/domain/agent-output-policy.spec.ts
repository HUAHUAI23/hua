import { describe, expect, test } from 'bun:test'
import type { ChatMessage } from '@mina/contracts/modules/chat'

import {
  agentChainKeyForMessage,
  filterAgentMessagesByChain,
  shouldShowDocumentOutputActions,
  shouldShowTextOutputActions,
} from './agent-output-policy'

const assistantMessage = (patch: Partial<ChatMessage>): ChatMessage => ({
  accountId: 'account_1',
  createdAt: '2026-01-01T00:00:00.000Z',
  id: 'message_1',
  orderIndex: 1,
  parts: [{ type: 'text', text: 'Draft' }],
  role: 'assistant',
  status: 'sent',
  threadId: 'thread_1',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...patch,
})

describe('agent output policy', () => {
  test('recovers the chain key from live timeline before persisted message data', () => {
    const message = assistantMessage({
      runTimeline: {
        messageId: 'message_1',
        runId: 'run_old',
        steps: [{
          data: { chainKey: 'writing.novel' },
          eventSequence: 1,
          kind: 'llm',
          sequence: 1,
          startedAt: '2026-01-01T00:00:00.000Z',
          state: 'complete',
          stepId: 'chain.generate',
        }],
        threadId: 'thread_1',
        updatedAt: '2026-01-01T00:00:01.000Z',
      },
    })

    expect(agentChainKeyForMessage(message, {
      messageId: 'message_1',
      runId: 'run_live',
      steps: [{
        data: { chainKey: 'writing.screenplay' },
        kind: 'llm',
        lastEventSequence: 1,
        sequence: 1,
        startedAt: 0,
        state: 'running',
        stepId: 'chain.generate',
      }],
      threadId: 'thread_1',
      updatedAt: 0,
    })).toBe('writing.screenplay')
  })

  test('only text-writing chains expose text output actions', () => {
    expect(shouldShowTextOutputActions({ chainKey: 'writing.novel', text: 'Chapter 1' })).toBe(true)
    expect(shouldShowTextOutputActions({ chainKey: 'writing.screenplay', text: 'INT. ROOM' })).toBe(true)
    expect(shouldShowTextOutputActions({ chainKey: 'writing.storyboard', text: 'Storyboard document generated.' })).toBe(false)
    expect(shouldShowTextOutputActions({ chainKey: 'conversation.general', text: 'Hello' })).toBe(false)
    expect(shouldShowTextOutputActions({ chainKey: 'writing.novel', text: '   ' })).toBe(false)
  })

  test('document output actions require document text', () => {
    expect(shouldShowDocumentOutputActions('#shot 1')).toBe(true)
    expect(shouldShowDocumentOutputActions('   ')).toBe(false)
  })

  test('filters complete turns by assistant chain and keeps a pending user turn', () => {
    const userMessage = (id: string, orderIndex: number): ChatMessage => assistantMessage({
      id,
      orderIndex,
      parts: [{ type: 'text', text: id }],
      role: 'user',
    })
    const messages = [
      userMessage('user_assets', 0),
      assistantMessage({
        id: 'assistant_assets',
        orderIndex: 1,
        parts: [{
          blockedCount: 0,
          chainKey: 'assets.extract',
          failedCount: 0,
          itemCount: 1,
          planId: 'plan_assets',
          status: 'planned',
          type: 'plan',
        }],
      }),
      userMessage('user_shots', 2),
      assistantMessage({
        id: 'assistant_shots',
        orderIndex: 3,
        parts: [{
          blockedCount: 0,
          chainKey: 'production.storyboard_to_video',
          failedCount: 0,
          itemCount: 1,
          planId: 'plan_shots',
          status: 'planned',
          type: 'plan',
        }],
      }),
      userMessage('user_pending', 4),
      assistantMessage({
        id: 'assistant_pending',
        orderIndex: 5,
        status: 'streaming',
      }),
    ]

    expect(filterAgentMessagesByChain(messages, 'assets.extract').map((message) => message.id)).toEqual([
      'user_assets',
      'assistant_assets',
      'user_pending',
      'assistant_pending',
    ])
    expect(filterAgentMessagesByChain(messages, ['production.storyboard_to_video', 'writing.storyboard']).map((message) => message.id)).toEqual([
      'user_shots', 'assistant_shots', 'user_pending', 'assistant_pending',
    ])
    messages[1] = assistantMessage({ id: 'assistant_writing', orderIndex: 1, status: 'streaming', runTimeline: {
      ...messages[1]!.runTimeline!, messageId: 'assistant_writing', threadId: 'thread_1', runId: 'run_writing', updatedAt: '2026-09-20T00:00:00.000Z',
      steps: [{ kind: 'chain', state: 'running', stepId: 'chain', eventSequence: 1, sequence: 1, startedAt: '2026-09-20T00:00:00.000Z', data: { chainKey: 'writing.storyboard' } }],
    } })
    expect(filterAgentMessagesByChain(messages, ['production.storyboard_to_video', 'writing.storyboard']).map((message) => message.id)).toContain('assistant_writing')
  })
})
