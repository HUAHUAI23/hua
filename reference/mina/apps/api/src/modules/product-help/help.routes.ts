/** Mounted at `/help` (signed-in people) and `/admin/help` (operators and administrators). */
import {
  AdminHelpArticleParamsSchema, AdminHelpArticleListResponseSchema, AdminHelpArticleSchema, AdminHelpFeedbackQuerySchema,
  AdminHelpFeedbackViewSchema, AdminHelpReleaseParamsSchema, AdminHelpReleasesViewSchema, AdminHelpSettingsSchema,
  AdminHelpVectorViewSchema, CreateHelpArticleSchema, HelpArticleKeyParamsSchema, HelpArticleQuerySchema, HelpArticleViewSchema,
  HelpBootstrapQuerySchema, HelpBootstrapSchema, HelpConversationDetailSchema, HelpConversationListResponseSchema,
  HelpConversationParamsSchema, HelpConversationSchema, HelpFeedbackSchema, HelpMessageParamsSchema, HelpTrialSchema,
  PublishHelpReleaseSchema, SaveHelpArticleRevisionSchema, SaveHelpSettingsSchema, SaveHelpVectorSettingsSchema,
  SendHelpMessageSchema, UpdateHelpConversationSchema, type HelpStreamEvent,
} from '@mina/contracts/modules/product-help'
import { Hono, type Context } from 'hono'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'

import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor } from '../accounts/auth-middleware'
import type { HelpContentService } from './content/content.service'
import type { HelpService } from './help.service'
import type { HelpIndexService } from './retrieval/index.service'

/** Streams events as they come; a reader that leaves does not stop the turn, which saves itself. */
export const streamHelpEventsResponse = (c: Context, events: AsyncIterable<HelpStreamEvent>, heartbeatMs = 15_000) => {
  // Keep intermediary proxies/CDNs from buffering the first progress and delta events.
  const response = streamSSE(c, async sse => {
    let open = true
    let writes = Promise.resolve()
    const enqueueWrite = (write: () => Promise<void>) => {
      writes = writes.then(() => open ? write() : undefined).catch(() => { open = false })
      return writes
    }
    const heartbeat = setInterval(() => {
      void enqueueWrite(async () => { await sse.write(': keep-alive\n\n') })
    }, heartbeatMs)
    sse.onAbort(() => { open = false })
    try {
      for await (const event of events) {
        if (!open) continue
        await enqueueWrite(() => sse.writeSSE({ event: event.type, data: JSON.stringify(event) }))
      }
    } finally {
      clearInterval(heartbeat)
      await writes
    }
  })
  // streamSSE sets Cache-Control itself, so apply no-transform after it builds the Response.
  response.headers.set('Cache-Control', 'no-cache, no-transform')
  response.headers.set('X-Accel-Buffering', 'no')
  return response
}

export const createHelpRoutes = (service: HelpService, accounts: AccountsService): Hono => new Hono()
  .get('/bootstrap', apiValidator('query', HelpBootstrapQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const { area, locale } = c.req.valid('query')
    return c.json(HelpBootstrapSchema.parse(await service.bootstrap(actor, area, locale)))
  })
  .get('/conversations', async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(HelpConversationListResponseSchema.parse({ items: await service.conversations(actor) }))
  })
  .get('/conversations/:conversationId', apiValidator('param', HelpConversationParamsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(HelpConversationDetailSchema.parse(await service.conversation(actor, c.req.valid('param').conversationId)))
  })
  .patch('/conversations/:conversationId', apiValidator('param', HelpConversationParamsSchema), apiValidator('json', UpdateHelpConversationSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json({ item: HelpConversationSchema.parse(await service.updateConversation(actor, c.req.valid('param').conversationId, c.req.valid('json'))) })
  })
  .delete('/conversations/:conversationId', apiValidator('param', HelpConversationParamsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    await service.deleteConversation(actor, c.req.valid('param').conversationId)
    return c.json({ success: true as const })
  })
  .post('/messages', apiValidator('json', SendHelpMessageSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return streamHelpEventsResponse(c, await service.send(actor, c.req.valid('json')))
  })
  .post('/messages/:messageId/cancel', apiValidator('param', HelpMessageParamsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    await service.cancel(actor, c.req.valid('param').messageId)
    return c.json({ success: true as const })
  })
  .put('/messages/:messageId/feedback', apiValidator('param', HelpMessageParamsSchema), apiValidator('json', HelpFeedbackSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const { rating, note } = c.req.valid('json')
    await service.feedback(actor, c.req.valid('param').messageId, rating, note)
    return c.json({ success: true as const })
  })
  .get('/articles/:key', apiValidator('param', HelpArticleKeyParamsSchema), apiValidator('query', HelpArticleQuerySchema), async c => {
    await requireAuthActor(c, accounts)
    const article = await service.article(c.req.valid('param').key, c.req.valid('query').locale)
    return c.json({ item: HelpArticleViewSchema.parse(article) })
  })

export const createAdminHelpRoutes = (deps: { content: HelpContentService; index: HelpIndexService; help: HelpService }, accounts: AccountsService): Hono => new Hono()
  .get('/articles', async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminHelpArticleListResponseSchema.parse({ items: await deps.content.listArticles(actor) }))
  })
  .post('/articles', apiValidator('json', CreateHelpArticleSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json({ item: AdminHelpArticleSchema.parse(await deps.content.createArticle(actor, c.req.valid('json').key)) }, 201)
  })
  .put('/articles/:articleId/revisions', apiValidator('param', AdminHelpArticleParamsSchema), apiValidator('json', SaveHelpArticleRevisionSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json({ item: AdminHelpArticleSchema.parse(await deps.content.saveRevision(actor, c.req.valid('param').articleId, c.req.valid('json'))) })
  })
  .put('/articles/:articleId/archived', apiValidator('param', AdminHelpArticleParamsSchema), apiValidator('json', z.object({ archived: z.boolean() })), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json({ item: AdminHelpArticleSchema.parse(await deps.content.setArchived(actor, c.req.valid('param').articleId, c.req.valid('json').archived)) })
  })
  .get('/releases', async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminHelpReleasesViewSchema.parse(await deps.content.releases(actor)))
  })
  .post('/releases', apiValidator('json', PublishHelpReleaseSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminHelpReleasesViewSchema.parse(await deps.content.publish(actor, c.req.valid('json').expectedActiveRevision)))
  })
  .post('/releases/:releaseId/activate', apiValidator('param', AdminHelpReleaseParamsSchema), apiValidator('json', PublishHelpReleaseSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminHelpReleasesViewSchema.parse(await deps.content.activate(actor, c.req.valid('param').releaseId, c.req.valid('json').expectedActiveRevision)))
  })
  .get('/index', async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminHelpVectorViewSchema.parse(await deps.index.view(actor)))
  })
  .post('/index/retry', apiValidator('json', z.object({ releaseId: z.string().min(1), spaceId: z.string().min(1) })), async c => {
    const actor = await requireAuthActor(c, accounts)
    const { releaseId, spaceId } = c.req.valid('json')
    return c.json(AdminHelpVectorViewSchema.parse(await deps.index.retry(actor, releaseId, spaceId)))
  })
  .get('/feedback', apiValidator('query', AdminHelpFeedbackQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminHelpFeedbackViewSchema.parse(await deps.content.feedback(actor, c.req.valid('query').rating)))
  })
  .get('/settings', async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminHelpSettingsSchema.parse(await deps.content.settings(actor)))
  })
  .put('/settings', apiValidator('json', SaveHelpSettingsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminHelpSettingsSchema.parse(await deps.content.saveSettings(actor, c.req.valid('json'))))
  })
  .get('/vector/models', async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json({ items: await deps.index.embeddingModels(actor) })
  })
  .put('/vector', apiValidator('json', SaveHelpVectorSettingsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AdminHelpVectorViewSchema.parse(await deps.index.save(actor, c.req.valid('json'))))
  })
  .post('/trial', apiValidator('json', HelpTrialSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return streamHelpEventsResponse(c, await deps.help.trial(actor, c.req.valid('json'), c.req.raw.signal))
  })
