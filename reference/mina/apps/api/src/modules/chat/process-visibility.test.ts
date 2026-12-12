import { expect, test } from 'bun:test'
import type { ChatRunStepEvent } from '@mina/contracts/modules/chat'
import { projectChatEvent } from './process-visibility'

test('real generation evidence remains public while prompts, reasoning contents and arbitrary progress fields stay private', () => {
  const event: ChatRunStepEvent = { createdAt: '2026-10-14T00:00:00.000Z', id: 'p', messageId: 'm', runId: 'r', sequence: 1,
    threadId: 't', type: 'chat.run.step', kind: 'llm', status: 'delta', stepId: 'chain.generate',
    data: { modelState: 'reasoning', modelCallStartedAt: 1000, modelObservedAt: 2000, modelLastProgressAt: 1900,
      modelTextCharacters: 0, modelReasoningEvents: 5, modelProgressEvents: 5, modelWaitLimitMs: 300_000,
      modelSecret: 'SECRET', promptSource: 'system', reasoning: 'SECRET' }, preview: 'SECRET' }
  const output = projectChatEvent(event, false)
  expect(output).toMatchObject({ data: { detailsVisible: false, modelState: 'reasoning', modelLastProgressAt: 1900, modelReasoningEvents: 5 } })
  expect(JSON.stringify(output)).not.toContain('SECRET')
})

test('public progress keeps document routing and operation while hiding model and prompt details', () => {
  const event: ChatRunStepEvent = {
    createdAt: '2026-09-09T00:00:00.000Z', id: 'event_1', messageId: 'message_1', runId: 'run_1', sequence: 1,
    threadId: 'thread_1', type: 'chat.run.step', kind: 'llm', status: 'delta', stepId: 'chain.generate', preview: 'private output',
    data: { batchId: 'batch_2', chainKey: 'writing.screenplay', docType: 'script_batch', documentOperation: 'normalize', promptSource: 'system', systemPrompt: 'private prompt', modelId: 'private model' },
  }
  const projected = projectChatEvent(event, false)
  expect(projected).not.toHaveProperty('preview')
  if (projected.type !== 'chat.run.step') throw new Error('Missing public run step')
  expect(projected.data).toEqual({ batchId: 'batch_2', chainKey: 'writing.screenplay', docType: 'script_batch', documentOperation: 'normalize', detailsVisible: false })
})

test('a user prompt never unlocks private augmented steps in realtime or mixed history', async () => {
  const { projectChatMessage } = await import('./process-visibility')
  const privateStep: ChatRunStepEvent = { createdAt: '2026-09-29T00:00:00.000Z', id: 'e', messageId: 'm', runId: 'r', sequence: 1, threadId: 't', type: 'chat.run.step', kind: 'llm', status: 'complete', stepId: 'repair', preview: 'PRIVATE_KNOWLEDGE', data: { promptSource: 'user', visibility: 'platform_restricted', knowledgeContextSnapshotId: 'private-id', systemPrompt: 'PRIVATE_KNOWLEDGE' } }
  expect(JSON.stringify(projectChatEvent(privateStep, false))).not.toContain('PRIVATE_KNOWLEDGE'); expect(JSON.stringify(projectChatEvent(privateStep, false))).not.toContain('private-id')
  expect(JSON.stringify(projectChatEvent(privateStep, true))).toContain('PRIVATE_KNOWLEDGE')
  const message = { accountId: 'a', id: 'm', threadId: 't', createdAt: privateStep.createdAt, updatedAt: privateStep.createdAt, orderIndex: 1, role: 'assistant', status: 'sent', promptSource: 'user', parts: [{ type: 'text', text: 'Public artifact.' }], runTimeline: { steps: [{ ...privateStep, data: { ...privateStep.data, visibility: 'user' } }, privateStep] } } as unknown as import('@mina/contracts/modules/chat').ChatMessage
  const projected = projectChatMessage(message, false); expect(JSON.stringify(projected)).not.toContain('PRIVATE_KNOWLEDGE'); expect(JSON.stringify(projected)).toContain('Public artifact.')
})

test('what a turn cost stays visible when its prompts and model are hidden', () => {
  const event: ChatRunStepEvent = { createdAt: '2026-10-08T00:00:00.000Z', id: 'usage', messageId: 'm', runId: 'r', sequence: 2, threadId: 't', type: 'chat.run.step',
    kind: 'llm', status: 'complete', stepId: 'chain.generate', data: { promptSource: 'system', modelId: 'private model', systemPrompt: 'private prompt',
      totalTokens: 1530, inputTokens: 1200, outputTokens: 330 } }
  const projected = projectChatEvent(event, false)
  if (projected.type !== 'chat.run.step') throw new Error('Missing public run step')
  expect(projected.data).toEqual({ detailsVisible: false, totalTokens: 1530, inputTokens: 1200, outputTokens: 330 })
  expect(JSON.stringify(projected)).not.toContain('private')
})

test('a tool step keeps which tool ran and how the call ended; what the tool reported stays hidden', () => {
  const event: ChatRunStepEvent = { createdAt: '2026-11-17T00:00:00.000Z', id: 'tool', messageId: 'm', runId: 'r', sequence: 3, threadId: 't', type: 'chat.run.step',
    kind: 'tool', status: 'complete', stepId: 'agent.tool.1.1', preview: 'private report for the model',
    data: { promptSource: 'system', tool: 'write_script', status: 'started', callId: 'call_1' } }
  const projected = projectChatEvent(event, false)
  if (projected.type !== 'chat.run.step') throw new Error('Missing public run step')
  expect(projected.data).toEqual({ detailsVisible: false, tool: 'write_script', status: 'started' })
  expect(JSON.stringify(projected)).not.toContain('private')
  // A step of another kind cannot smuggle the field through.
  const llm = projectChatEvent({ ...event, kind: 'llm', id: 'llm' }, false)
  expect(llm.type === 'chat.run.step' && llm.data).toEqual({ detailsVisible: false })
})
