import {
  CarryPreviewRequestSchema, CarryPreviewResponseSchema, CollectFreeChatOutputSchema, CreateFreeChatConversationSchema, CreateFreeChatProjectSchema,
  FreeChatProjectListResponseSchema, FreeChatProjectParamsSchema, FreeChatProjectResponseSchema, UpdateFreeChatProjectSchema,
  CreateFreeChatLaneSchema, CreateFreeChatPackSchema, CreateFreeChatPresetSchema, DuplicateFreeChatPresetSchema,
  EditFreeChatMessageSchema, EditLaneCompactionSchema, FreeChatAccountOutputListResponseSchema, FreeChatAccountOutputParamsSchema,
  FreeChatAccountOutputResponseSchema, FreeChatConversationListResponseSchema, FreeChatConversationParamsSchema,
  FreeChatConversationResponseSchema, FreeChatCreateResponseSchema, FreeChatLaneCarryDetailResponseSchema, FreeChatLaneParamsSchema,
  FreeChatLaneResponseSchema, FreeChatMessageParamsSchema, FreeChatMessageVersionListResponseSchema, FreeChatOutlineQuerySchema,
  FreeChatOutlineSchema, FreeChatOutputListResponseSchema, FreeChatOutputParamsSchema, FreeChatOutputResponseSchema,
  FreeChatOutputRevisionListResponseSchema, FreeChatOutputRevisionParamsSchema, FreeChatOutputRevisionSchema,
  FreeChatPackExportResponseSchema, FreeChatPackImportPreviewResponseSchema, FreeChatPackListResponseSchema,
  FreeChatPackParamsSchema, FreeChatPackResponseSchema, FreeChatPresetParamsSchema, FreeChatPresetResponseSchema,
  FreeChatSendResponseSchema, FreeChatSettingsResponseSchema, ImportFreeChatPackSchema, LaneCompactionListResponseSchema,
  LaneCompactionParamsSchema, LaneCompactionResponseSchema, LaneSummaryEditSchema, LaneSummaryRegenerateSchema,
  ListFreeChatAccountOutputsQuerySchema, ListFreeChatConversationsQuerySchema, RegenerateFreeChatMessageSchema, ReorderSchema, SelectFreeChatVersionSchema,
  SendFreeChatMessageSchema, UpdateFreeChatConversationSchema, UpdateFreeChatLaneSchema, UpdateFreeChatPackSchema,
  UpdateFreeChatOutputSchema, UpdateFreeChatPresetSchema, UpdateFreeChatSettingsSchema,
} from '@mina/contracts/modules/free-chat'
import { ChatMessageListResponseSchema } from '@mina/contracts/modules/chat'
import { getRequestLocale } from '@mina/i18n/server'
import type { Context } from 'hono'
import { Hono } from 'hono'
import { upgradeWebSocket } from 'hono/bun'

import { getRequestClientContext } from '../../lib/http/request-client'
import { apiValidator } from '../../lib/http/validation'
import { requireAllowedWebSocketOrigin } from '../../lib/http/websocket-origin'
import type { AccountsService } from '../accounts/accounts.service'
import { canViewAiProcess, type AuthActor } from '../accounts/auth-context'
import { requireAuthActor, requireBrowserWebSocketAuthActor } from '../accounts/auth-middleware'
import { projectChatMessage } from '../chat/process-visibility'
import type { OperationGuard } from '../security/operation-guard'
import { freeChatEventId, type FreeChatEventBus } from './free-chat-events'
import type { FreeChatConversationsService } from './services/conversations.service'
import type { FreeChatLanesService } from './services/lanes.service'
import type { FreeChatMessagesService } from './services/messages.service'
import type { FreeChatOutputsService } from './services/outputs.service'
import type { FreeChatPresetsService } from './services/presets.service'
import type { FreeChatProjectsService } from './services/projects.service'

export interface FreeChatRouteDeps {
  accounts: AccountsService
  conversations: FreeChatConversationsService
  lanes: FreeChatLanesService
  messages: FreeChatMessagesService
  outputs: FreeChatOutputsService
  presets: FreeChatPresetsService
  projects: FreeChatProjectsService
  events: FreeChatEventBus
  operationGuard?: OperationGuard
}

/**
 * Free chat HTTP surface (docs/design/free-chat/02 §4). Everything is the actor's own account:
 * conversations are never shared, so no collaboration grant is consulted. Message reads, the
 * thread socket, cancel and trace stay on `/api/chat/threads/:id`.
 */
export const createFreeChatRoutes = (deps: FreeChatRouteDeps): Hono => {
  const actorOf = (c: Context): Promise<AuthActor> => requireAuthActor(c, deps.accounts)
  const sourceClient = (c: Context) => c.req.header('X-Mina-Client-Id')?.trim() || undefined
  // ChatService checks billing after resolving the paying pool. A route cannot assume
  // platform credits: a free-chat turn may use the account's own connection at zero balance.
  const assertModelAllowed = async (c: Context, actor: AuthActor) => deps.operationGuard?.assertActorAllowed({
    action: 'chat_assistant', actorAccountId: actor.accountId, billableAccountId: actor.accountId, client: getRequestClientContext(c),
  })
  const visible = (actor: AuthActor) => <T extends Parameters<typeof projectChatMessage>[0]>(message: T) => projectChatMessage(message, canViewAiProcess(actor))

  return new Hono()
    // ── Conversations ──
    .get('/conversations', apiValidator('query', ListFreeChatConversationsQuerySchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatConversationListResponseSchema.parse(await deps.conversations.list(actor.accountId, c.req.valid('query'))))
    })
    .post('/conversations', apiValidator('json', CreateFreeChatConversationSchema), async c => {
      const actor = await actorOf(c)
      const input = c.req.valid('json')
      if (input.message) await assertModelAllowed(c, actor)
      const created = await deps.conversations.create(actor.accountId, actor.userId, input, getRequestLocale(c), sourceClient(c))
      return c.json(FreeChatCreateResponseSchema.parse({ item: created.item, ...(created.message ? { message: visible(actor)(created.message) } : {}) }), 201)
    })
    .get('/conversations/:conversationId', apiValidator('param', FreeChatConversationParamsSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatConversationResponseSchema.parse({ item: await deps.conversations.get(actor.accountId, c.req.valid('param').conversationId) }))
    })
    .patch('/conversations/:conversationId', apiValidator('param', FreeChatConversationParamsSchema), apiValidator('json', UpdateFreeChatConversationSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatConversationResponseSchema.parse({ item: await deps.conversations.update(actor.accountId, c.req.valid('param').conversationId, c.req.valid('json')) }))
    })
    .delete('/conversations/:conversationId', apiValidator('param', FreeChatConversationParamsSchema), async c => {
      const actor = await actorOf(c)
      await deps.conversations.remove(actor.accountId, c.req.valid('param').conversationId)
      return c.json({ ok: true })
    })
    .post('/conversations/:conversationId/restore', apiValidator('param', FreeChatConversationParamsSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatConversationResponseSchema.parse({ item: await deps.conversations.restore(actor.accountId, c.req.valid('param').conversationId) }))
    })
    .get('/conversations/:conversationId/outline', apiValidator('param', FreeChatConversationParamsSchema), apiValidator('query', FreeChatOutlineQuerySchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatOutlineSchema.parse(await deps.conversations.outline(actor.accountId, c.req.valid('param').conversationId, c.req.valid('query').laneId)))
    })
    // ── Projects ──
    .get('/projects', async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatProjectListResponseSchema.parse({ items: await deps.projects.list(actor.accountId) }))
    })
    .post('/projects', apiValidator('json', CreateFreeChatProjectSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatProjectResponseSchema.parse({ item: await deps.projects.create(actor.accountId, c.req.valid('json').name) }), 201)
    })
    .get('/projects/:projectId', apiValidator('param', FreeChatProjectParamsSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatProjectResponseSchema.parse({ item: await deps.projects.get(actor.accountId, c.req.valid('param').projectId) }))
    })
    .patch('/projects/:projectId', apiValidator('param', FreeChatProjectParamsSchema), apiValidator('json', UpdateFreeChatProjectSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatProjectResponseSchema.parse({ item: await deps.projects.rename(actor.accountId, c.req.valid('param').projectId, c.req.valid('json').name) }))
    })
    .delete('/projects/:projectId', apiValidator('param', FreeChatProjectParamsSchema), async c => {
      const actor = await actorOf(c)
      await deps.projects.remove(actor.accountId, c.req.valid('param').projectId)
      return c.json({ ok: true })
    })
    // ── Messages ──
    .post('/conversations/:conversationId/messages', apiValidator('param', FreeChatConversationParamsSchema), apiValidator('json', SendFreeChatMessageSchema), async c => {
      const actor = await actorOf(c)
      await assertModelAllowed(c, actor)
      const message = await deps.messages.send(actor.accountId, actor.userId, c.req.valid('param').conversationId, c.req.valid('json'), getRequestLocale(c), sourceClient(c))
      return c.json(FreeChatSendResponseSchema.parse({ item: visible(actor)(message) }), 201)
    })
    .post('/conversations/:conversationId/messages/:messageId/regenerate', apiValidator('param', FreeChatMessageParamsSchema), apiValidator('json', RegenerateFreeChatMessageSchema), async c => {
      const actor = await actorOf(c)
      await assertModelAllowed(c, actor)
      const { conversationId, messageId } = c.req.valid('param')
      const result = await deps.messages.regenerate(actor.accountId, actor.userId, conversationId, messageId, c.req.valid('json').model, getRequestLocale(c))
      return c.json(FreeChatSendResponseSchema.parse({ item: visible(actor)(result.message) }))
    })
    .post('/conversations/:conversationId/messages/:messageId/edit', apiValidator('param', FreeChatMessageParamsSchema), apiValidator('json', EditFreeChatMessageSchema), async c => {
      const actor = await actorOf(c)
      await assertModelAllowed(c, actor)
      const { conversationId, messageId } = c.req.valid('param')
      const result = await deps.messages.edit(actor.accountId, actor.userId, conversationId, messageId, c.req.valid('json').parts, getRequestLocale(c))
      return c.json(FreeChatSendResponseSchema.parse({ item: visible(actor)(result.message) }))
    })
    .put('/conversations/:conversationId/messages/:messageId/version', apiValidator('param', FreeChatMessageParamsSchema), apiValidator('json', SelectFreeChatVersionSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId, messageId } = c.req.valid('param')
      const changed = await deps.messages.selectVersion(actor.accountId, conversationId, messageId, c.req.valid('json').version)
      return c.json(ChatMessageListResponseSchema.parse({ items: changed.map(visible(actor)) }))
    })
    .get('/conversations/:conversationId/messages/:messageId/versions', apiValidator('param', FreeChatMessageParamsSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId, messageId } = c.req.valid('param')
      return c.json(FreeChatMessageVersionListResponseSchema.parse({ items: await deps.messages.versions(actor.accountId, conversationId, messageId) }))
    })
    // ── Lanes ──
    .post('/conversations/:conversationId/lanes', apiValidator('param', FreeChatConversationParamsSchema), apiValidator('json', CreateFreeChatLaneSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId } = c.req.valid('param')
      const { message, ...request } = c.req.valid('json')
      if (request.compress || message) await assertModelAllowed(c, actor)
      const lane = await deps.lanes.create(actor.accountId, actor.userId, conversationId, request, getRequestLocale(c))
      if (message) await deps.messages.send(actor.accountId, actor.userId, conversationId, { ...message, laneId: lane.id }, getRequestLocale(c), sourceClient(c))
      return c.json(FreeChatLaneResponseSchema.parse({ item: lane }), 201)
    })
    .post('/conversations/:conversationId/lanes/carry-preview', apiValidator('param', FreeChatConversationParamsSchema), apiValidator('json', CarryPreviewRequestSchema), async c => {
      const actor = await actorOf(c)
      return c.json(CarryPreviewResponseSchema.parse({ item: await deps.lanes.preview(actor.accountId, c.req.valid('param').conversationId, c.req.valid('json')) }))
    })
    .patch('/conversations/:conversationId/lanes/:laneId', apiValidator('param', FreeChatLaneParamsSchema), apiValidator('json', UpdateFreeChatLaneSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId, laneId } = c.req.valid('param')
      return c.json(FreeChatLaneResponseSchema.parse({ item: await deps.lanes.update(actor.accountId, conversationId, laneId, c.req.valid('json')) }))
    })
    .post('/conversations/:conversationId/lanes/:laneId/activate', apiValidator('param', FreeChatLaneParamsSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId, laneId } = c.req.valid('param')
      await deps.lanes.activate(actor.accountId, conversationId, laneId)
      return c.json({ ok: true })
    })
    .get('/conversations/:conversationId/lanes/:laneId/carry', apiValidator('param', FreeChatLaneParamsSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId, laneId } = c.req.valid('param')
      return c.json(FreeChatLaneCarryDetailResponseSchema.parse({ item: await deps.lanes.carryDetail(actor.accountId, conversationId, laneId) }))
    })
    .post('/conversations/:conversationId/lanes/:laneId/summary/regenerate', apiValidator('param', FreeChatLaneParamsSchema), apiValidator('json', LaneSummaryRegenerateSchema), async c => {
      const actor = await actorOf(c)
      await assertModelAllowed(c, actor)
      const { conversationId, laneId } = c.req.valid('param')
      await deps.lanes.regenerateSummary(actor.accountId, actor.userId, conversationId, laneId, c.req.valid('json'), getRequestLocale(c))
      return c.json({ ok: true })
    })
    .put('/conversations/:conversationId/lanes/:laneId/summary', apiValidator('param', FreeChatLaneParamsSchema), apiValidator('json', LaneSummaryEditSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId, laneId } = c.req.valid('param')
      return c.json(FreeChatLaneResponseSchema.parse({ item: await deps.lanes.editSummary(actor.accountId, conversationId, laneId, c.req.valid('json').text, getRequestLocale(c)) }))
    })
    .post('/conversations/:conversationId/lanes/:laneId/summary/skip', apiValidator('param', FreeChatLaneParamsSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId, laneId } = c.req.valid('param')
      return c.json(FreeChatLaneResponseSchema.parse({ item: await deps.lanes.skipSummary(actor.accountId, conversationId, laneId, getRequestLocale(c)) }))
    })
    .get('/conversations/:conversationId/lanes/:laneId/compactions', apiValidator('param', FreeChatLaneParamsSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId, laneId } = c.req.valid('param')
      return c.json(LaneCompactionListResponseSchema.parse({ items: await deps.lanes.listCompactions(actor.accountId, conversationId, laneId) }))
    })
    .get('/conversations/:conversationId/lanes/:laneId/compactions/:seq', apiValidator('param', LaneCompactionParamsSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId, laneId, seq } = c.req.valid('param')
      return c.json(LaneCompactionResponseSchema.parse({ item: await deps.lanes.getCompaction(actor.accountId, conversationId, laneId, seq) }))
    })
    .put('/conversations/:conversationId/lanes/:laneId/compactions/latest', apiValidator('param', FreeChatLaneParamsSchema), apiValidator('json', EditLaneCompactionSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId, laneId } = c.req.valid('param')
      return c.json(LaneCompactionResponseSchema.parse({ item: await deps.lanes.editLatestCompaction(actor.accountId, actor.userId, conversationId, laneId, c.req.valid('json').summary) }))
    })
    .post('/conversations/:conversationId/lanes/:laneId/compactions/latest/revert', apiValidator('param', FreeChatLaneParamsSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId, laneId } = c.req.valid('param')
      await deps.lanes.revertLatestCompaction(actor.accountId, conversationId, laneId)
      return c.json({ ok: true })
    })
    .post('/conversations/:conversationId/lanes/:laneId/compact', apiValidator('param', FreeChatLaneParamsSchema), async c => {
      const actor = await actorOf(c)
      await assertModelAllowed(c, actor)
      const { conversationId, laneId } = c.req.valid('param')
      await deps.lanes.compactNow(actor.accountId, actor.userId, conversationId, laneId, getRequestLocale(c))
      return c.json({ ok: true }, 202)
    })
    // ── Outputs ──
    .get('/conversations/:conversationId/outputs', apiValidator('param', FreeChatConversationParamsSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatOutputListResponseSchema.parse({ items: await deps.outputs.list(actor.accountId, c.req.valid('param').conversationId) }))
    })
    .post('/conversations/:conversationId/outputs', apiValidator('param', FreeChatConversationParamsSchema), apiValidator('json', CollectFreeChatOutputSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatOutputResponseSchema.parse({ item: await deps.outputs.collect(actor.accountId, actor.userId, c.req.valid('param').conversationId, c.req.valid('json')) }), 201)
    })
    .get('/conversations/:conversationId/outputs/:outputId', apiValidator('param', FreeChatOutputParamsSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId, outputId } = c.req.valid('param')
      return c.json(FreeChatOutputResponseSchema.parse({ item: await deps.outputs.get(actor.accountId, conversationId, outputId) }))
    })
    .patch('/conversations/:conversationId/outputs/:outputId', apiValidator('param', FreeChatOutputParamsSchema), apiValidator('json', UpdateFreeChatOutputSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId, outputId } = c.req.valid('param')
      return c.json(FreeChatOutputResponseSchema.parse({ item: await deps.outputs.update(actor.accountId, conversationId, outputId, c.req.valid('json')) }))
    })
    .delete('/conversations/:conversationId/outputs/:outputId', apiValidator('param', FreeChatOutputParamsSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId, outputId } = c.req.valid('param')
      await deps.outputs.remove(actor.accountId, conversationId, outputId)
      return c.json({ ok: true })
    })
    .get('/conversations/:conversationId/outputs/:outputId/revisions', apiValidator('param', FreeChatOutputParamsSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId, outputId } = c.req.valid('param')
      return c.json(FreeChatOutputRevisionListResponseSchema.parse({ items: await deps.outputs.revisions(actor.accountId, conversationId, outputId) }))
    })
    .get('/conversations/:conversationId/outputs/:outputId/revisions/:revision', apiValidator('param', FreeChatOutputRevisionParamsSchema), async c => {
      const actor = await actorOf(c)
      const { conversationId, outputId, revision } = c.req.valid('param')
      return c.json({ item: FreeChatOutputRevisionSchema.parse(await deps.outputs.revision(actor.accountId, conversationId, outputId, revision)) })
    })
    // Outputs across the account's conversations, for referencing one from another conversation.
    .get('/outputs', apiValidator('query', ListFreeChatAccountOutputsQuerySchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatAccountOutputListResponseSchema.parse({ items: await deps.outputs.listAccount(actor.accountId, c.req.valid('query')) }))
    })
    .get('/outputs/:outputId', apiValidator('param', FreeChatAccountOutputParamsSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatAccountOutputResponseSchema.parse({ item: await deps.outputs.getAccount(actor.accountId, c.req.valid('param').outputId) }))
    })
    // ── Packs and presets ──
    .get('/packs', async c => {
      c.header('Cache-Control', 'no-store')
      const actor = await actorOf(c)
      return c.json(FreeChatPackListResponseSchema.parse({ items: await deps.presets.listPacks(actor.accountId, canViewAiProcess(actor)) }))
    })
    .post('/packs', apiValidator('json', CreateFreeChatPackSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatPackResponseSchema.parse({ item: await deps.presets.createPack(actor.accountId, c.req.valid('json')) }), 201)
    })
    .put('/packs/order', apiValidator('json', ReorderSchema), async c => {
      const actor = await actorOf(c)
      await deps.presets.reorderPacks(actor.accountId, c.req.valid('json').ids)
      return c.json({ ok: true })
    })
    .post('/packs/import/preview', apiValidator('json', ImportFreeChatPackSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatPackImportPreviewResponseSchema.parse({ item: await deps.presets.previewImport(actor.accountId, c.req.valid('json').data) }))
    })
    .post('/packs/import', apiValidator('json', ImportFreeChatPackSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatPackResponseSchema.parse({ item: await deps.presets.importPack(actor.accountId, c.req.valid('json').data) }), 201)
    })
    .patch('/packs/:packId', apiValidator('param', FreeChatPackParamsSchema), apiValidator('json', UpdateFreeChatPackSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatPackResponseSchema.parse({ item: await deps.presets.updatePack(actor.accountId, c.req.valid('param').packId, c.req.valid('json')) }))
    })
    .delete('/packs/:packId', apiValidator('param', FreeChatPackParamsSchema), async c => {
      const actor = await actorOf(c)
      await deps.presets.deletePack(actor.accountId, c.req.valid('param').packId)
      return c.json({ ok: true })
    })
    .get('/packs/:packId/export', apiValidator('param', FreeChatPackParamsSchema), async c => {
      c.header('Cache-Control', 'no-store')
      const actor = await actorOf(c)
      return c.json(FreeChatPackExportResponseSchema.parse({ data: await deps.presets.exportPack(actor.accountId, c.req.valid('param').packId, canViewAiProcess(actor)) }))
    })
    .put('/packs/:packId/presets/order', apiValidator('param', FreeChatPackParamsSchema), apiValidator('json', ReorderSchema), async c => {
      const actor = await actorOf(c)
      await deps.presets.reorderPresets(actor.accountId, c.req.valid('param').packId, c.req.valid('json').ids)
      return c.json({ ok: true })
    })
    .post('/packs/:packId/presets', apiValidator('param', FreeChatPackParamsSchema), apiValidator('json', CreateFreeChatPresetSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatPresetResponseSchema.parse({ item: await deps.presets.createPreset(actor.accountId, c.req.valid('param').packId, c.req.valid('json')) }), 201)
    })
    .get('/presets/:presetId', apiValidator('param', FreeChatPresetParamsSchema), async c => {
      c.header('Cache-Control', 'no-store')
      const actor = await actorOf(c)
      return c.json(FreeChatPresetResponseSchema.parse({ item: await deps.presets.getPreset(actor.accountId, c.req.valid('param').presetId, canViewAiProcess(actor)) }))
    })
    .patch('/presets/:presetId', apiValidator('param', FreeChatPresetParamsSchema), apiValidator('json', UpdateFreeChatPresetSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatPresetResponseSchema.parse({ item: await deps.presets.updatePreset(actor.accountId, c.req.valid('param').presetId, c.req.valid('json')) }))
    })
    .post('/presets/:presetId/duplicate', apiValidator('param', FreeChatPresetParamsSchema), apiValidator('json', DuplicateFreeChatPresetSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatPresetResponseSchema.parse({ item: await deps.presets.duplicatePreset(actor.accountId, c.req.valid('param').presetId, c.req.valid('json').packId, canViewAiProcess(actor)) }), 201)
    })
    .delete('/presets/:presetId', apiValidator('param', FreeChatPresetParamsSchema), async c => {
      const actor = await actorOf(c)
      await deps.presets.deletePreset(actor.accountId, c.req.valid('param').presetId)
      return c.json({ ok: true })
    })
    // ── Settings ──
    .get('/settings', async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatSettingsResponseSchema.parse({ item: await deps.conversations.settings(actor.accountId) }))
    })
    .put('/settings', apiValidator('json', UpdateFreeChatSettingsSchema), async c => {
      const actor = await actorOf(c)
      return c.json(FreeChatSettingsResponseSchema.parse({ item: await deps.conversations.saveSettings(actor.accountId, c.req.valid('json').autoCompaction) }))
    })
    // ── Account-level live events ──
    .get('/events', async (c, next) => {
      requireAllowedWebSocketOrigin(c)
      const actor = await requireBrowserWebSocketAuthActor(c, deps.accounts)
      c.set('freeChatAccountId', actor.accountId)
      await next()
    }, upgradeWebSocket(c => {
      const accountId = c.get('freeChatAccountId')
      let unsubscribe: (() => void) | undefined
      return {
        onClose: () => unsubscribe?.(),
        onOpen: (_event, ws) => {
          unsubscribe = deps.events.subscribe(accountId, envelope => {
            try {
              if (ws.readyState === 1) ws.send(JSON.stringify(envelope.event))
            } catch {
              unsubscribe?.()
              ws.close(1011, 'Free chat delivery failed.')
            }
          })
          ws.send(JSON.stringify({ type: 'free_chat.connected', id: freeChatEventId(), createdAt: new Date().toISOString() }))
        },
      }
    }))
}
