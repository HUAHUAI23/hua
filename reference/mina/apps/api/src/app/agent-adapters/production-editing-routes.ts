import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { EditHistoryQuerySchema, EditHistorySchema, EditResponseSchema, FinalizeEditSchema, SaveEditResponseSchema, SaveEditSchema, TakePageSchema, TakeQuerySchema } from '@mina/contracts/modules/production/edit-protocol'
import type { AgentSession } from '@mina/contracts/modules/agent-kernel'
import { getRequestLocale } from '@mina/i18n/server'
import { HttpError } from '../../lib/http/http-error'
import { apiValidator } from '../../lib/http/validation'
import type { AccountsService } from '../../modules/accounts/accounts.service'
import { requireAuthActor } from '../../modules/accounts/auth-middleware'
import type { ProductionEditingPort, ProductionWorkspace } from '../../modules/agent-capabilities/production/ports'

const params = z.object({ sessionId: z.string().min(1).max(200) })
const versionParams = params.extend({ version: z.coerce.number().int().positive() })
const workspaceSchema = z.object({ projectId: z.string(), episodeId: z.string(), workflowId: z.string() })

/** The pack owns its resources; session authorization is supplied by the composition root. */
export function createEditingRoutes(deps: {
  accounts: AccountsService
  session(accountId: string, id: string): Promise<AgentSession>
  editing: ProductionEditingPort
}) {
  const scope = async (c: Context, id: string) => {
    const actor = await requireAuthActor(c, deps.accounts)
    const session = await deps.session(actor.accountId, id)
    const production = session.workspaces.production as { ref?: unknown } | undefined
    const workspace = production && typeof production === 'object' && 'ref' in production
      ? (production as { ref?: unknown }).ref
      : production
    const parsed = workspaceSchema.safeParse(workspace)
    if (!parsed.success) throw new HttpError(404, 'PRODUCTION_WORKSPACE_NOT_FOUND', { fallbackMessage: 'This session has no production workspace yet.' })
    return { session: { sessionId: id, ...actor, locale: getRequestLocale(c), autonomy: session.autonomy, settings: session.settings ?? {} }, workspace: parsed.data as ProductionWorkspace }
  }
  return new Hono()
    .get('/sessions/:sessionId/production/edit', apiValidator('param', params), async c => {
      const { session, workspace } = await scope(c, c.req.valid('param').sessionId)
      return c.json(EditResponseSchema.parse(await deps.editing.get(session, workspace)))
    })
    .put('/sessions/:sessionId/production/edit', apiValidator('param', params), apiValidator('json', SaveEditSchema), async c => {
      const { session, workspace } = await scope(c, c.req.valid('param').sessionId)
      const result = SaveEditResponseSchema.parse(await deps.editing.save(session, workspace, c.req.valid('json'), 'person'))
      return c.json(result, 'conflict' in result ? 409 : 200)
    })
    .post('/sessions/:sessionId/production/edit/finalize', apiValidator('param', params), apiValidator('json', FinalizeEditSchema), async c => {
      const { session, workspace } = await scope(c, c.req.valid('param').sessionId)
      const input = c.req.valid('json')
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
