import { AgentMessageTraceResponseSchema } from '@mina/contracts/modules/agent/llm-trace'
import { ExtractedDocumentSchema } from '@mina/contracts/modules/media/document-text'
import { z } from 'zod'
import {
  PrepareChatAttachmentSchema,
  ChatFilePartSchema,
  ChatMessageListResponseSchema,
  ChatMessageParamsSchema,
  ChatMessageResponseSchema,
  ChatThreadListResponseSchema,
  ChatThreadParamsSchema,
  ChatThreadResponseSchema,
  CreateChatMessageSchema,
  CreateChatThreadSchema,
  ListChatMessagesQuerySchema,
  ListChatThreadsQuerySchema,
  UpdateChatThreadSchema,
} from '@mina/contracts/modules/chat'
import { getRequestLocale } from '@mina/i18n/server'
import type { Context } from 'hono'
import { upgradeWebSocket } from 'hono/bun'
import { Hono } from 'hono'

import { HttpError } from '../../lib/http/http-error'
import { getRequestClientContext } from '../../lib/http/request-client'
import { requireAllowedWebSocketOrigin } from '../../lib/http/websocket-origin'
import { apiValidator } from '../../lib/http/validation'
import { requireAuthActor, requireBrowserWebSocketAuthActor } from '../accounts/auth-middleware'
import type { AccountsService } from '../accounts/accounts.service'
import type { AgentPlansService } from '../agent/services/agent-plans.service'
import type { LlmTraceService } from '../agent/services/llm-trace.service'
import type { AccessAuthorizer } from '../collaboration/access-authorizer'
import type { OperationGuard } from '../security/operation-guard'
import type { AuthActor } from '../accounts/auth-context'
import { createChatEventId, type ChatEventBus } from './chat-event-bus'
import type { ChatService } from './chat.service'
import { canViewChatProcess, projectChatEvent, projectChatMessage } from './process-visibility'
import { canViewAiProcess } from '../accounts/auth-context'

const threadNotFound = (): HttpError =>
  new HttpError(404, 'CHAT_THREAD_NOT_FOUND', {
    fallbackMessage: 'Chat thread not found.',
    messageKey: 'api_error_chat_thread_not_found',
  })

export const createChatRoutes = (
  chatService: ChatService,
  chatEventBus: ChatEventBus,
  accountsService: AccountsService,
  accessAuthorizer: AccessAuthorizer,
  llmTraceService: LlmTraceService,
  agentPlansService: AgentPlansService,
  operationGuard?: OperationGuard,
): Hono => {
  /**
   * Resolve the owner account that holds a thread after authorizing the actor
   * against the thread's workflow. Reads need any role; writes need `editor`.
   * Threads with no workflow stay strictly account-scoped to their creator.
   */
  const resolveThreadContext = async (
    actor: AuthActor,
    threadId: string,
    mode: 'read' | 'write',
  ): Promise<{ accountId: string }> => {
    const meta = await chatService.getThreadMeta(threadId)
    if (!meta || meta.purpose === 'production_watch') {
      throw threadNotFound()
    }
    if (meta.workflowId) {
      const grant =
        mode === 'write'
          ? await accessAuthorizer.requireWorkflowRole(actor.userId, meta.workflowId, 'editor')
          : await accessAuthorizer.resolveWorkflowAccess(actor.userId, meta.workflowId)
      return { accountId: grant.ownerAccountId }
    }
    if (meta.projectId) {
      const grant =
        mode === 'write'
          ? await accessAuthorizer.requireProjectRole(actor.userId, meta.projectId, 'editor')
          : await accessAuthorizer.resolveProjectAccess(actor.userId, meta.projectId)
      return { accountId: grant.ownerAccountId }
    }
    if (meta.accountId !== actor.accountId) {
      throw threadNotFound()
    }
    return { accountId: meta.accountId }
  }

  /** Owner account for a not-yet-created or list-scope resource query. */
  const resolveScopeAccountId = async (
    actor: AuthActor,
    scope: { projectId?: string | undefined; workflowId?: string | undefined },
    mode: 'read' | 'write',
  ): Promise<string> => {
    if (scope.workflowId) {
      const grant =
        mode === 'write'
          ? await accessAuthorizer.requireWorkflowRole(actor.userId, scope.workflowId, 'editor')
          : await accessAuthorizer.resolveWorkflowAccess(actor.userId, scope.workflowId)
      return grant.ownerAccountId
    }
    if (scope.projectId) {
      const grant =
        mode === 'write'
          ? await accessAuthorizer.requireProjectRole(actor.userId, scope.projectId, 'editor')
          : await accessAuthorizer.resolveProjectAccess(actor.userId, scope.projectId)
      return grant.ownerAccountId
    }
    return actor.accountId
  }

  const actorFrom = (c: Context): Promise<AuthActor> => requireAuthActor(c, accountsService)

  return new Hono()
    .post('/threads/:threadId/attachments/prepare', apiValidator('param', ChatThreadParamsSchema), apiValidator('json', PrepareChatAttachmentSchema), async c => {
      const actor = await actorFrom(c)
      const { accountId } = await resolveThreadContext(actor, c.req.valid('param').threadId, 'write')
      return c.json(ChatFilePartSchema.parse(await chatService.prepareAttachment(accountId, c.req.valid('json'))))
    })
    .post('/threads/:threadId/messages/:messageId/cancel', apiValidator('param', ChatMessageParamsSchema), async (c) => {
      const actor = await actorFrom(c)
      const { messageId, threadId } = c.req.valid('param')
      const { accountId } = await resolveThreadContext(actor, threadId, 'write')
      const message = await chatService.cancelAssistantMessage(accountId, threadId, messageId)
      return c.json(ChatMessageResponseSchema.parse({ item: projectChatMessage(message, canViewAiProcess(actor)) }))
    })
    .get('/threads', apiValidator('query', ListChatThreadsQuerySchema), async (c) => {
      const actor = await actorFrom(c)
      const query = c.req.valid('query')
      if (query.purpose === 'production_watch') throw threadNotFound()
      const accountId = await resolveScopeAccountId(actor, query, 'read')
      return c.json(ChatThreadListResponseSchema.parse(await chatService.listThreads(accountId, query)))
    })
    .post('/threads', apiValidator('json', CreateChatThreadSchema), async (c) => {
      const actor = await actorFrom(c)
      const payload = c.req.valid('json')
      if (payload.purpose === 'production_watch') throw threadNotFound()
      const accountId = await resolveScopeAccountId(actor, payload, 'write')
      return c.json(ChatThreadResponseSchema.parse({
        item: await chatService.createThread(accountId, payload, actor.userId),
      }), 201)
    })
    .patch(
      '/threads/:threadId',
      apiValidator('param', ChatThreadParamsSchema),
      apiValidator('json', UpdateChatThreadSchema),
      async (c) => {
        const actor = await actorFrom(c)
        const { threadId } = c.req.valid('param')
        const { title, model } = c.req.valid('json')
        const { accountId } = await resolveThreadContext(actor, threadId, 'write')
        let item = title !== undefined ? await chatService.renameThread(accountId, threadId, title) : undefined
        if (model !== undefined) item = await chatService.chooseThreadModel(accountId, threadId, model)
        return c.json(ChatThreadResponseSchema.parse({ item }))
      },
    )
    .get(
      '/threads/:threadId/messages',
      apiValidator('param', ChatThreadParamsSchema),
      apiValidator('query', ListChatMessagesQuerySchema),
      async (c) => {
        const actor = await actorFrom(c)
        const { threadId } = c.req.valid('param')
        const query = c.req.valid('query')
        const { accountId } = await resolveThreadContext(actor, threadId, 'read')
        return c.json(ChatMessageListResponseSchema.parse(
          await chatService.listMessages(accountId, threadId, query).then(page => ({ ...page, items: page.items.map(message => projectChatMessage(message, canViewAiProcess(actor))) })),
        ))
      },
    )
    .post(
      '/threads/:threadId/messages',
      apiValidator('param', ChatThreadParamsSchema),
      apiValidator('json', CreateChatMessageSchema),
      async (c) => {
        const actor = await actorFrom(c)
        const { threadId } = c.req.valid('param')
        const payload = c.req.valid('json')
        const sourceClientId = c.req.header('X-Mina-Client-Id')?.trim() || undefined
        const { accountId } = await resolveThreadContext(actor, threadId, 'write')
        if (payload.assistantResponse !== false) {
          await operationGuard?.assertActorAllowed({
            action: 'chat_assistant',
            actorAccountId: actor.accountId,
            billableAccountId: accountId,
            client: getRequestClientContext(c),
          })
        }
        return c.json(ChatMessageResponseSchema.parse({
          item: await chatService.createMessage(accountId, actor.userId, threadId, payload, {
            locale: getRequestLocale(c),
            ...(sourceClientId ? { sourceClientId } : {}),
          }).then(message => projectChatMessage(message, canViewAiProcess(actor))),
        }), 201)
      },
    )
    .get(
      '/threads/:threadId/messages/:messageId',
      apiValidator('param', ChatMessageParamsSchema),
      async c => {
        const actor = await actorFrom(c)
        const { messageId, threadId } = c.req.valid('param')
        const { accountId } = await resolveThreadContext(actor, threadId, 'read')
        c.header('Cache-Control', 'no-store')
        return c.json(ChatMessageResponseSchema.parse({
          item: projectChatMessage(await chatService.getMessage(accountId, threadId, messageId), canViewAiProcess(actor)),
        }))
      },
    )
    .get(
      '/threads/:threadId/messages/:messageId/attachments/:partIndex/text',
      apiValidator('param', ChatMessageParamsSchema.extend({ partIndex: z.coerce.number().int().nonnegative() })),
      async c => {
        const actor = await actorFrom(c)
        const { messageId, threadId, partIndex } = c.req.valid('param')
        const { accountId } = await resolveThreadContext(actor, threadId, 'read')
        c.header('Cache-Control', 'no-store')
        return c.json(ExtractedDocumentSchema.parse(await chatService.getAttachmentText(accountId, threadId, messageId, partIndex)))
      },
    )
    .get(
      '/threads/:threadId/messages/:messageId/trace',
      apiValidator('param', ChatMessageParamsSchema),
      async (c) => {
        const actor = await actorFrom(c)
        const { messageId, threadId } = c.req.valid('param')
        const { accountId } = await resolveThreadContext(actor, threadId, 'read')
        const message = await chatService.getMessage(accountId, threadId, messageId)
        if (!canViewChatProcess(message, canViewAiProcess(actor))) return c.json({ items: [] })
        const planPartIds = message.parts
          .filter((part) => part.type === 'plan')
          .map((part) => part.planId)
        const plans = await agentPlansService.listPlanDebugByAssistantMessage({
          accountId,
          assistantMessageId: messageId,
          planIds: planPartIds,
          threadId,
        })
        const persistedPlanIds = plans.map((plan) => plan.id)
        const persistedPlanIdSet = new Set(persistedPlanIds)
        const assetChanges = message.parts
          .filter((part) => part.type === 'asset_changes')
        return c.json(AgentMessageTraceResponseSchema.parse({
          debug: {
            diagnostics: {
              assetChangesApplied: assetChanges.reduce((count, part) => count + part.applied.length, 0),
              assetChangesRejected: assetChanges.reduce((count, part) => count + part.rejected.length, 0),
              hasPlanPart: planPartIds.length > 0,
              missingPlanIds: planPartIds.filter((planId) => !persistedPlanIdSet.has(planId)),
              persistedPlanCount: plans.length,
              persistedPlanIds,
              planPartIds,
            },
            message: {
              id: message.id,
              parts: message.parts,
              role: message.role,
              status: message.status,
              threadId: message.threadId,
              updatedAt: message.updatedAt,
            },
            plans,
          },
          items: await llmTraceService.listMessageTrace({
            accountId,
            messageId,
            threadId,
          }, canViewAiProcess(actor)),
        }))
      },
    )
    .post(
      '/threads/:threadId/messages/:messageId/retry',
      apiValidator('param', ChatMessageParamsSchema),
      async (c) => {
        const actor = await actorFrom(c)
        const { messageId, threadId } = c.req.valid('param')
        const { accountId } = await resolveThreadContext(actor, threadId, 'write')
        await operationGuard?.assertActorAllowed({
          action: 'chat_assistant',
          actorAccountId: actor.accountId,
          billableAccountId: accountId,
          client: getRequestClientContext(c),
        })
        return c.json(ChatMessageResponseSchema.parse({
          item: await chatService.retryAssistantMessage(accountId, threadId, messageId, {
            locale: getRequestLocale(c),
          }).then(message => projectChatMessage(message, canViewAiProcess(actor))),
        }))
      },
    )
    .get(
      '/threads/:threadId/events',
      apiValidator('param', ChatThreadParamsSchema),
      async (c, next) => {
        requireAllowedWebSocketOrigin(c)
        const actor = await requireBrowserWebSocketAuthActor(c, accountsService)
        const { threadId } = c.req.valid('param')
        const { accountId } = await resolveThreadContext(actor, threadId, 'read')
        c.set('chatStreamAccountId', accountId)
        c.set('chatProcessAdmin', canViewAiProcess(actor))
        await next()
      },
      upgradeWebSocket((c) => {
        const threadId = c.req.param('threadId') ?? ''
        let unsubscribe: (() => void) | undefined

        return {
          onClose: () => {
            unsubscribe?.()
          },
          onOpen: (_event, ws) => {
            unsubscribe = chatEventBus.subscribe(threadId, (event) => {
              try {
                if (ws.readyState === 1) ws.send(JSON.stringify(projectChatEvent(event, c.get('chatProcessAdmin') === true)))
              } catch {
                unsubscribe?.()
                ws.close(1011, 'Chat delivery failed.')
              }
            })
            ws.send(JSON.stringify({
              protocol: 2,
              createdAt: new Date().toISOString(),
              id: createChatEventId(),
              threadId,
              type: 'chat.connected',
            }))
            void chatService.getLiveSnapshot(c.get('chatStreamAccountId'), threadId).then((snapshot) => {
              if (snapshot && ws.readyState === 1) ws.send(JSON.stringify(snapshot))
            })
          },
        }
      }),
    )
}
