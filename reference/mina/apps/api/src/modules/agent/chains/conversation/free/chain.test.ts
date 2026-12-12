import { describe, expect, test } from 'bun:test'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import { CHAT_MESSAGE_TEXT_MAX_CHARS } from '@mina/contracts/modules/chat'

import type { AssembledConversationReply } from '../../../../chat/conversation-context'
import type { GenerateAssistantMessageInput } from '../../../../chat/assistant-responder'
import { ChatAttachmentReader } from '../../../../chat/chat-attachment-reader'
import { MediaObjectService } from '../../../../media/media-object.service'
import { FakeMediaObjectRepository, FakeObjectStorage } from '../../../../../test/doubles'
import type { ChainRuntimeDeps } from '../../../core/chain-module'
import { freeConversationChain } from './chain'
import { mergeAdjacentRoles } from './messages'

const at = new Date().toISOString()
const message = (id: string, role: ChatMessage['role'], text: string): ChatMessage =>
  ({ id, role, parts: [{ type: 'text', text }], accountId: 'a', threadId: 't', orderIndex: 0, status: 'sent', createdAt: at, updatedAt: at })

/** A model that answers every call with `reply` and records what it was asked. */
const model = (reply: (call: number) => string | Error) => {
  let calls = 0
  return new MockLanguageModelV3({ doStream: async () => {
    const answer = reply(calls++)
    if (answer instanceof Error) throw answer
    return { stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: '1' }, { type: 'text-delta', id: '1', delta: answer },
      { type: 'text-end', id: '1' }, { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } }] as never, initialDelayInMs: null, chunkDelayInMs: null }) }
  } })
}

const run = async (conversation: AssembledConversationReply, mock: MockLanguageModelV3) => {
  const deps = {
    attachmentReader: new ChatAttachmentReader(new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('unused') } })),
    llmTrace: { record: async () => {} },
    modelFactory: { isConfigured: () => true, providerName: () => 'test', createModel: () => mock },
    timeoutMs: 5_000,
  } as unknown as ChainRuntimeDeps
  const steps: Array<{ stepId: string; status: string }> = []
  const input: GenerateAssistantMessageInput = { accountId: 'a', userId: 'u', history: conversation.history, conversation, locale: 'en',
    run: { id: 'run', assistantMessageId: 'm', attempt: 1, chainKey: 'conversation.free' }, publishStep: step => steps.push(step) }
  const result = await freeConversationChain.createExecutor(deps)(input, () => {})
  return { result, steps }
}

const base = (extra: Partial<AssembledConversationReply> = {}): AssembledConversationReply => ({
  kind: 'reply', system: 'You criticize.', references: [], history: [message('u1', 'user', 'question')], report: {}, ...extra,
})

describe('free chat chain', () => {
  test('sends the lane prompt as the system prompt, without the platform language protocol', async () => {
    const mock = model(() => 'answer')
    const { result } = await run(base(), mock)
    expect(result.parts).toEqual([{ type: 'text', text: 'answer' }])
    const prompt = mock.doStreamCalls[0]!.prompt
    expect(prompt[0]).toEqual({ role: 'system', content: 'You criticize.' })
    expect(JSON.stringify(prompt)).not.toContain('output language')
  })

  test('reference blocks travel as one user turn ahead of the conversation', async () => {
    const mock = model(() => 'ok')
    await run(base({ references: ['<reference_transcript>…</reference_transcript>'] }), mock)
    const prompt = mock.doStreamCalls[0]!.prompt
    expect(prompt.map(item => item.role)).toEqual(['system', 'user'])
    expect(JSON.stringify(prompt[1])).toContain('<reference_transcript>')
  })

  test('accepts a free chat reply up to one million characters', async () => {
    const reply = '字'.repeat(CHAT_MESSAGE_TEXT_MAX_CHARS)
    const mock = model(() => reply)
    const { result } = await run(base(), mock)
    expect(result.parts).toEqual([{ type: 'text', text: reply }])
  })

  test('rejects a free chat reply beyond one million characters', async () => {
    const mock = model(() => '字'.repeat(CHAT_MESSAGE_TEXT_MAX_CHARS + 1))
    await expect(run(base(), mock)).rejects.toMatchObject({ classification: { code: 'AI_OUTPUT_LIMIT' } })
  })

  test('folds older turns first and saves the summary; a failed fold falls back without failing the reply', async () => {
    const saved: string[] = []
    const pending = { chunks: ['[User] old\n[AI] older'], foldedTurns: 3, detail: 'brief' as const, fallbackHistory: [message('u0', 'user', 'old'), message('u1', 'user', 'question')],
      fallbackOmittedTurns: 2, save: async (summary: string) => { saved.push(summary) } }
    const folding = model(call => call === 0 ? 'SUMMARY' : 'reply')
    const ok = await run(base({ compaction: pending }), folding)
    expect(saved).toEqual(['SUMMARY'])
    expect(JSON.stringify(folding.doStreamCalls[1]!.prompt)).toContain('SUMMARY')
    expect(ok.steps.some(step => step.stepId === 'context.compact' && step.status === 'complete')).toBe(true)

    const failing = model(call => call === 0 ? new Error('boom') : 'reply anyway')
    const fallback = await run(base({ compaction: { ...pending, save: async () => {} } }), failing)
    expect(fallback.result.parts).toEqual([{ type: 'text', text: 'reply anyway' }])
    expect(fallback.steps.some(step => step.stepId === 'context.compact' && step.status === 'failed')).toBe(true)
    expect(JSON.stringify(failing.doStreamCalls.at(-1)!.prompt)).toContain('old')
  })

  test('merges neighbouring turns of the same role', () => {
    expect(mergeAdjacentRoles([{ role: 'user', content: 'a' }, { role: 'user', content: [{ type: 'text', text: 'b' }] }, { role: 'assistant', content: 'c' }, { role: 'assistant', content: 'd' }]))
      .toEqual([{ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }, { role: 'assistant', content: 'c\n\nd' }])
  })
})
