import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'

import { HttpError } from '../../lib/http/http-error'
import { FakeBillingRepository, FakeChatRepository, FakeMediaObjectRepository, FakeObjectStorage, FakeSecurityRepository } from '../../test/doubles'
import type { AuthActor } from '../accounts/auth-context'
import type { AiCredentialResolver } from '../ai-credentials/credential-resolver'
import { BillingService } from '../billing/billing.service'
import { MediaObjectService } from '../media/media-object.service'
import { OperationGuard } from '../security/operation-guard'
import { InMemoryChatEventBus } from './chat-event-bus'
import { createChatRoutes } from './chat.routes'
import { ChatService } from './chat.service'

const timestamp = '2026-10-27T06:00:00.000Z'
const parts = [{ type: 'text' as const, text: 'Hello' }]
type Source = 'user' | 'system'

const subject = async (source: Source, balance: number) => {
  const repository = new FakeChatRepository()
  const billingRepository = new FakeBillingRepository({ account_1: balance })
  const billing = new BillingService(billingRepository, {
    getStorageOverview: async () => ({ planName: 'Test', quotaBytes: 100, usedBytes: 0 }),
  })
  const guard = new OperationGuard(new FakeSecurityRepository(), billing, {
    getStorageOverviewForAccount: async () => ({ planName: 'Test', quotaBytes: 100, usedBytes: 0 }),
  })
  let activeSource = source
  const credentialResolver = { resolveActive: async () => activeSource === 'user'
    ? { source: 'user', billingMode: 'byok', members: [] }
    : { source: 'system', billingMode: 'platform_credit' } } as unknown as AiCredentialResolver
  const bus = new InMemoryChatEventBus()
  const chat = new ChatService(repository,
    new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('unused') } }),
    bus, { isEnabled: () => true, streamAssistantMessage: async () => ({ status: 'sent', parts }) },
    { operationGuard: guard, credentialResolver })
  // These tests inspect admission and durable queue state without executing model calls.
  chat.stop()
  await repository.createThread({ id: 'thread', accountId: 'account_1', purpose: 'free_chat', timestamp })
  const seed = async (status: 'sent' | 'failed', savedSource = source) => {
    await repository.createMessageWithAssistantRun({ accountId: 'account_1', userId: 'user_1', threadId: 'thread',
      userMessageId: 'user_message', assistantMessageId: 'assistant_message', assistantRunId: 'run',
      credentialSource: savedSource, chainKey: 'conversation.free', laneId: 'lane', maxAttempts: 1, parts, timestamp })
    await repository.claimNextAssistantRun({ threadId: 'thread', timestamp })
    await repository.completeAssistantMessage({ id: 'assistant_message', assistantRunId: 'run', threadId: 'thread', status,
      parts: status === 'sent' ? parts : [{ type: 'error', code: 'AI_PROVIDER_NETWORK', message: 'Network failure', retryable: true }], timestamp })
  }
  const app = new Hono<{ Variables: { 'mina.auth.actor': AuthActor } }>()
  app.use('*', async (c, next) => { c.set('mina.auth.actor', { accountId: 'account_1', userId: 'user_1', role: 'user' }); await next() })
  app.onError((error, c) => {
    if (!(error instanceof HttpError)) throw error
    return c.json({ code: error.code }, error.status)
  })
  type RouteArgs = Parameters<typeof createChatRoutes>
  app.route('/', createChatRoutes(chat, bus, {} as RouteArgs[2], {} as RouteArgs[3], {} as RouteArgs[4], {} as RouteArgs[5], guard))
  return { chat, repository, app, seed, setSource: (next: Source) => { activeSource = next } }
}

const cases = [
  { source: 'user' as const, balance: 0, allowed: true },
  { source: 'user' as const, balance: -1, allowed: true },
  { source: 'system' as const, balance: 0, allowed: false },
  { source: 'system' as const, balance: 1, allowed: true },
]

describe('chat credential-aware billing', () => {
  for (const operation of ['send', 'regenerate', 'edit', 'summary'] as const) {
    test.each(cases)(`${operation} with $source credentials and balance $balance`, async ({ source, balance, allowed }) => {
      const { chat, repository, seed } = await subject(source, balance)
      if (operation === 'regenerate' || operation === 'edit') await seed('sent')
      const action = operation === 'send'
        ? chat.createMessage('account_1', 'user_1', 'thread', { parts }, { placement: { chainKey: 'conversation.free', laneId: 'lane' } })
        : operation === 'summary'
          ? chat.startConversationRun('account_1', 'user_1', 'thread', { laneId: 'lane', chainKey: 'conversation.compact', userParts: parts, assistantParts: parts })
          : chat.requeueAssistantVersion('account_1', 'user_1', 'thread', { assistantMessageId: 'assistant_message',
            ...(operation === 'edit' ? { editUser: { messageId: 'user_message', parts } } : {}) })
      if (allowed) await expect(action).resolves.toBeDefined()
      else {
        await expect(action).rejects.toMatchObject({ status: 402, code: 'INSUFFICIENT_CREDITS' })
        const messages = await repository.listMessages({ threadId: 'thread', limit: 10 })
        expect(messages.items).toHaveLength(operation === 'send' || operation === 'summary' ? 0 : 2)
        if (operation === 'regenerate' || operation === 'edit') expect(messages.items[1]!.status).toBe('sent')
      }
    })
  }

  test.each(cases)('retry with saved $source credentials and balance $balance', async ({ source, balance, allowed }) => {
    const { app, seed, repository, setSource } = await subject(source, balance)
    await seed('failed')
    // Changing the account's selection must neither charge a BYOK retry nor waive a platform retry.
    setSource(source === 'user' ? 'system' : 'user')
    const response = await app.request('/threads/thread/messages/assistant_message/retry', { method: 'POST' })
    expect(response.status).toBe(allowed ? 200 : 402)
    if (!allowed) expect(await response.json()).toEqual({ code: 'INSUFFICIENT_CREDITS' })
    expect(await repository.findAssistantRun({ accountId: 'account_1', runId: 'run' }))
      .toMatchObject({ status: allowed ? 'queued' : 'failed', credentialSource: source })
  })

  test('retry finds the latest failed version of an assistant message', async () => {
    const { app, repository, seed } = await subject('user', 0)
    await seed('sent')
    const later = '2026-10-27T06:01:00.000Z'
    await repository.requeueAssistantVersion({ accountId: 'account_1', userId: 'user_1', threadId: 'thread',
      assistantMessageId: 'assistant_message', runId: 'version_run', maxAttempts: 1, keepVersions: 3, timestamp: later })
    await repository.claimNextAssistantRun({ threadId: 'thread', timestamp: later })
    await repository.completeAssistantMessage({ id: 'assistant_message', assistantRunId: 'version_run', threadId: 'thread', status: 'failed',
      parts: [{ type: 'error', code: 'AI_PROVIDER_NETWORK', message: 'Network failure', retryable: true }], timestamp: later })
    expect(await repository.findAssistantRun({ accountId: 'account_1', messageId: 'assistant_message' })).toMatchObject({ id: 'version_run' })
    expect((await app.request('/threads/thread/messages/assistant_message/retry', { method: 'POST' })).status).toBe(200)
    expect(await repository.findAssistantRun({ accountId: 'account_1', runId: 'version_run' })).toMatchObject({ status: 'queued' })
    expect(await repository.findAssistantRun({ accountId: 'account_1', runId: 'run' })).toMatchObject({ status: 'succeeded' })
  })
})
