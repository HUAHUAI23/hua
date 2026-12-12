import { EpisodeReferenceSchema, UpdateReferenceBreakdownSchema } from '@mina/contracts/modules/reference-video'
import { Hono } from 'hono'
import { z } from 'zod'

import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../accounts/accounts.service'
import { requireAuthActor } from '../accounts/auth-middleware'
import { publicReference } from './reference.repository'
import type { ReferenceVideoService } from './reference-video.service'

const ReferenceParamsSchema = z.object({ referenceId: z.string().trim().min(1).max(200) })
const ReferenceResponseSchema = z.object({ item: EpisodeReferenceSchema })

/**
 * Reference videos of the actor's own account. How the new video follows a reference (its layers,
 * cast, clips) is changed through the agent's tools, so the session hears of it; what a person
 * corrects in the breakdown itself is saved here as a new version.
 */
export const createReferenceVideoRoutes = (references: ReferenceVideoService, accounts: AccountsService): Hono => new Hono()
  .get('/episodes/:episodeId', apiValidator('param', z.object({ episodeId: z.string().trim().min(1).max(200) })), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json({ items: await references.list(actor.accountId, c.req.valid('param').episodeId) })
  })
  .get('/:referenceId', apiValidator('param', ReferenceParamsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ReferenceResponseSchema.parse({ item: await references.view(actor.accountId, c.req.valid('param').referenceId) }))
  })
  .put('/:referenceId/breakdown', apiValidator('param', ReferenceParamsSchema), apiValidator('json', UpdateReferenceBreakdownSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const input = c.req.valid('json')
    const saved = await references.saveBreakdown(actor.accountId, c.req.valid('param').referenceId, input.breakdown, input.expectedVersion)
    return c.json(ReferenceResponseSchema.parse({ item: publicReference(saved) }))
  })
