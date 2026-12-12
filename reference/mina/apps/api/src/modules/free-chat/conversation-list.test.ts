import { describe, expect, mock, test } from 'bun:test'
import { Hono } from 'hono'
import { FreeChatConversationListResponseSchema, ListFreeChatConversationsQuerySchema } from '@mina/contracts/modules/free-chat'

import type { AuthActor } from '../accounts/auth-context'
import type { ConversationRecord, FreeChatRepository } from './free-chat.repository'
import { createFreeChatRoutes, type FreeChatRouteDeps } from './free-chat.routes'
import { FreeChatConversationsService } from './services/conversations.service'

const at = '2026-10-23T10:00:00.000Z'
const record = (threadId: string, projectId?: string): ConversationRecord => ({ threadId, accountId: 'acct', activeLaneId: 'lane', laneCount: 1, outputCount: 0,
  title: threadId, running: false, createdAt: at, updatedAt: at, ...(projectId ? { projectId } : {}) })

describe('sidebar conversation scope', () => {
  test('the query parses true and false explicitly', () => {
    expect(ListFreeChatConversationsQuerySchema.parse({ unfiled: 'true' }).unfiled).toBe(true)
    expect(ListFreeChatConversationsQuerySchema.parse({ unfiled: 'false' }).unfiled).toBe(false)
    expect(ListFreeChatConversationsQuerySchema.parse({}).unfiled).toBe(false)
    expect(ListFreeChatConversationsQuerySchema.safeParse({ unfiled: 'yes' }).success).toBe(false)
  })

  test('the authenticated list route forwards unfiled pagination and excludes filed pins', async () => {
    const list = mock(async () => [record('one'), record('two')])
    const pins = mock(async () => [{ ...record('pin'), pinnedAt: at }, { ...record('filed pin', 'project'), pinnedAt: at }])
    const repository = { listConversations: list, listPinnedConversations: pins } as unknown as FreeChatRepository
    type Args = ConstructorParameters<typeof FreeChatConversationsService>
    const service = new FreeChatConversationsService(repository, {} as Args[1], {} as Args[2], {} as Args[3], {} as Args[4], {} as Args[5])
    const app = new Hono<{ Variables: { 'mina.auth.actor': AuthActor } }>()
    app.use('*', async (c, next) => { c.set('mina.auth.actor', { accountId: 'acct', userId: 'user', role: 'user' }); await next() })
    app.route('/', createFreeChatRoutes({ conversations: service } as FreeChatRouteDeps))
    const response = await app.request('/conversations?unfiled=true&limit=1')
    expect(response.status).toBe(200)
    const body = FreeChatConversationListResponseSchema.parse(await response.json())
    expect(list).toHaveBeenCalledWith({ accountId: 'acct', limit: 2, unfiled: true })
    expect(body.items.map((item: { id: string }) => item.id)).toEqual(['one'])
    expect(body.pinned.map((item: { id: string }) => item.id)).toEqual(['pin'])
    expect(body.nextCursor).toBeString()
  })
})
