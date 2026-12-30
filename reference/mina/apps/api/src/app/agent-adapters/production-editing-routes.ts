import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { EditHistoryQuerySchema, EditHistorySchema, EditResponseSchema, FinalizeEditSchema, SaveEditResponseSchema, SaveEditSchema, TakePageSchema, TakeQuerySchema } from '@mina/contracts/modules/production/edit-protocol'
import type { AgentSession } from '@mina/contracts/modules/agent-kernel'
import { getRequestLocale } from '@mina/i18n/server'
import { HttpError } from '../../lib/http/http-error'
import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../../modules/accounts/accounts.service'
import { requireAuthActor } from '../../modules/accounts/auth-middleware'
import type { ProductionEditingPort, ProductionWorkspace } from '../../modules/agent-capabilities/video-studio/ports'

const params = z.object({ sessionId: z.string().min(1).max(200) })
const versionParams = params.extend({ version: z.coerce.number().int().positive() })
const workspaceSchema = z.object({ projectId: z.string(), episodeId: z.string(), workflowId: z.string() })

/** The pack owns its resources; session authorization is supplied by the composition root. */
export function createEditingRoutes(deps: {
  accounts: AccountsService
  session(accountId: string, id: string, includeReviews: boolean): Promise<Pick<AgentSession, 'workspaces' | 'gates' | 'autonomy' | 'settings'>>
  editing: ProductionEditingPort
  withdraw?: (accountId: string, sessionId: string, gateId: string) => Promise<void>
  accept?: (accountId: string, userId: string, sessionId: string, gateId: string) => Promise<void>
}) {
  const scope = async (c: Context, id: string) => {
    const actor = await requireAuthActor(c, deps.accounts)
    const session = await deps.session(actor.accountId, id, c.req.method !== 'GET')
    const production = session.workspaces.production as { ref?: unknown } | undefined
    const workspace = production && typeof production === 'object' && 'ref' in production
      ? (production as { ref?: unknown }).ref
      : production
    const parsed = workspaceSchema.safeParse(workspace)
    if (!parsed.success) throw new HttpError(404, 'PRODUCTION_WORKSPACE_NOT_FOUND', { fallbackMessage: 'This session has no production workspace yet.' })
    const review = session.gates?.find(gate => gate.status === 'open' && gate.kind === 'review' && gate.payload.artifact?.pack === 'production' && gate.payload.artifact.kind === 'edit')
    return { review, session: { sessionId: id, ...actor, locale: getRequestLocale(c), autonomy: session.autonomy, settings: session.settings ?? {} }, workspace: parsed.data as ProductionWorkspace }
  }
  return new Hono()
    .get('/sessions/:sessionId/production/edit', apiValidator('param', params), async c => {
      const { session, workspace } = await scope(c, c.req.valid('param').sessionId)
      return c.json(EditResponseSchema.parse(await deps.editing.get(session, workspace)))
    })
    .put('/sessions/:sessionId/production/edit', apiValidator('param', params), apiValidator('json', SaveEditSchema), async c => {
      const { session, workspace, review } = await scope(c, c.req.valid('param').sessionId)
      const result = SaveEditResponseSchema.parse(await deps.editing.save(session, workspace, c.req.valid('json'), 'person'))
      if (review && !('conflict' in result) && result.current.version !== review.payload.artifact?.version) {
        await deps.withdraw?.(session.accountId, session.sessionId, review.id)
      }
      return c.json(result, 'conflict' in result ? 409 : 200)
    })
    .post('/sessions/:sessionId/production/edit/finalize', apiValidator('param', params), apiValidator('json', FinalizeEditSchema), async c => {
      const { session, workspace, review } = await scope(c, c.req.valid('param').sessionId)
      const input = c.req.valid('json')
      if (input.gateId && input.gateId !== review?.id) {
        throw new HttpError(409, 'AGENT_REVIEW_CHANGED', { fallbackMessage: 'This review is no longer open.', messageKey: 'api_error_agent_review_changed' })
      }
      if (review) {
        const shown = review.payload.artifact
        if (!deps.accept || shown?.version !== input.version || !input.expectedHash || shown.hash !== input.expectedHash) {
          throw new HttpError(409, 'AGENT_REVIEW_CHANGED', { fallbackMessage: 'The edit changed. Check the current version before finalizing.', messageKey: 'api_error_agent_review_changed' })
        }
        await deps.accept(session.accountId, session.userId, session.sessionId, review.id)
        return c.json(EditResponseSchema.parse(await deps.editing.get(session, workspace)))
      }
      return c.json(EditResponseSchema.parse(await deps.editing.finalize(session, workspace, input.version, 'person', input.expectedHash)))
    })
    .get('/sessions/:sessionId/production/edit/history', apiValidator('param', params), apiValidator('query', EditHistoryQuerySchema), async c => {
      const { session, workspace } = await scope(c, c.req.valid('param').sessionId)
      const { before, limit } = c.req.valid('query')
      return c.json(EditHistorySchema.parse(await deps.editing.history(session, workspace, before, limit)))
    })
    .get('/sessions/:sessionId/production/edit/versions/:version', apiValidator('param', versionParams), async c => {
      const { session, workspace } = await scope(c, c.req.valid('param').sessionId)
      return c.json(EditResponseSchema.parse(await deps.editing.version(session, workspace, c.req.valid('param').version)))
    })
    .get('/sessions/:sessionId/production/takes', apiValidator('param', params), apiValidator('query', TakeQuerySchema), async c => {
      const { session, workspace } = await scope(c, c.req.valid('param').sessionId)
      return c.json(TakePageSchema.parse(await deps.editing.takes(session, workspace, c.req.valid('query'))))
    })
}
