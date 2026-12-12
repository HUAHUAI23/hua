import { Hono } from 'hono'
import {
  ApplyStyleLibraryRequestSchema,
  StyleLibraryAdminInputSchema,
  StyleLibraryAdminListResponseSchema,
  StyleLibraryDeleteResponseSchema,
  StyleLibraryListQuerySchema,
  StyleLibraryListResponseSchema,
  StyleLibraryResponseSchema,
  StyleLibraryTagAdminInputSchema,
  StyleLibraryTagResponseSchema,
  StyleLibraryTagsResponseSchema,
} from '@mina/contracts/modules/style-library'
import { apiValidator } from '../../lib/http/validation'
import { requireAuthActor, requireBrowserContentAuthActor } from '../accounts/auth-middleware'
import { setPrivateContentRedirectHeaders } from '../../lib/http/private-content-redirect'
import type { AccountsService } from '../accounts/accounts.service'
import type { AccessAuthorizer } from '../collaboration/access-authorizer'
import type { StyleLibraryService } from './style-library.service'
import { z } from 'zod'

const templateParams = z.object({ templateId: z.string().min(1) })
const mediaParams = templateParams.extend({ mediaId: z.string().min(1) })
const applyParams = templateParams.extend({ projectId: z.string().min(1) })
const tagParams = z.object({ tagId: z.string().min(1) })

export const createStyleLibraryRoutes = (service: StyleLibraryService, accounts: AccountsService, _access: AccessAuthorizer): Hono => new Hono()
  .get('/', apiValidator('query', StyleLibraryListQuerySchema), async c => { await requireAuthActor(c, accounts); return c.json(StyleLibraryListResponseSchema.parse({ items: await service.list(c.req.valid('query')) })) })
  .get('/:templateId/media/:mediaId', apiValidator('param', mediaParams), async c => {
    const actor = await requireBrowserContentAuthActor(c, accounts)
    const url = await service.mediaUrl(actor, c.req.valid('param').templateId, c.req.valid('param').mediaId)
    setPrivateContentRedirectHeaders(c)
    return c.redirect(url, 302)
  })
  .post('/:templateId/apply/:projectId', apiValidator('param', applyParams), apiValidator('json', ApplyStyleLibraryRequestSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const params = c.req.valid('param')
    const item = await service.apply(actor, params.templateId, params.projectId, c.req.valid('json'))
    return c.json({ item })
  })
  .get('/tags', async c => { await requireAuthActor(c, accounts); return c.json(StyleLibraryTagsResponseSchema.parse({ items: await service.listPublicTags() })) })
  .get('/admin/list', async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(StyleLibraryAdminListResponseSchema.parse({ items: await service.listAdmin(actor) }))
  })
  .get('/admin/tags', async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(StyleLibraryTagsResponseSchema.parse({ items: await service.listTags(actor) }))
  })
  .post('/admin/tags', apiValidator('json', StyleLibraryTagAdminInputSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(StyleLibraryTagResponseSchema.parse({ item: await service.createTag(actor, c.req.valid('json')) }), 201)
  })
  .put('/admin/tags/:tagId', apiValidator('param', tagParams), apiValidator('json', StyleLibraryTagAdminInputSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(StyleLibraryTagResponseSchema.parse({ item: await service.updateTag(actor, c.req.valid('param').tagId, c.req.valid('json')) }))
  })
  .delete('/admin/tags/:tagId', apiValidator('param', tagParams), async c => {
    const actor = await requireAuthActor(c, accounts)
    await service.removeTag(actor, c.req.valid('param').tagId)
    return c.json(StyleLibraryDeleteResponseSchema.parse({ success: true }))
  })
  .get('/admin/:templateId/media/:mediaId', apiValidator('param', mediaParams), async c => {
    const actor = await requireBrowserContentAuthActor(c, accounts)
    const params = c.req.valid('param')
    const url = await service.adminMediaUrl(actor, params.templateId, params.mediaId)
    setPrivateContentRedirectHeaders(c)
    return c.redirect(url, 302)
  })
  .get('/:templateId', apiValidator('param', templateParams), async c => { await requireAuthActor(c, accounts); return c.json(StyleLibraryResponseSchema.parse({ item: await service.find(c.req.valid('param').templateId) })) })
  .post('/admin', apiValidator('json', StyleLibraryAdminInputSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(StyleLibraryResponseSchema.parse({ item: await service.create(actor, c.req.valid('json')) }), 201)
  })
  .put('/admin/:templateId', apiValidator('param', templateParams), apiValidator('json', StyleLibraryAdminInputSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(StyleLibraryResponseSchema.parse({ item: await service.update(actor, c.req.valid('param').templateId, c.req.valid('json')) }))
  })
  .delete('/admin/:templateId', apiValidator('param', templateParams), async c => {
    const actor = await requireAuthActor(c, accounts)
    await service.remove(actor, c.req.valid('param').templateId)
    return c.json(StyleLibraryDeleteResponseSchema.parse({ success: true }))
  })
  .delete('/admin/:templateId/permanent', apiValidator('param', templateParams), async c => {
    const actor = await requireAuthActor(c, accounts)
    await service.permanentlyRemove(actor, c.req.valid('param').templateId)
    return c.json(StyleLibraryDeleteResponseSchema.parse({ success: true }))
  })
