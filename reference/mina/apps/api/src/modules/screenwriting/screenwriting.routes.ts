import { ScriptEventStream } from './script-event-stream'
import { ExtractedDocumentSchema } from '@mina/contracts/modules/media/document-text'
import { z } from 'zod'
import { waitForRealtimeDrain } from '../../lib/http/realtime-socket-budget'
import {
PrepareScriptAttachmentsSchema,ScriptAttachmentsResponseSchema,
ScriptStageChecksResponseSchema,ScriptStageChecksQuerySchema,ScriptRevalidateRequestSchema,AdvanceScriptStageSchema,
ScriptCheckpointPageSchema,ScriptCheckpointPageQuerySchema,ScriptCheckpointDetailSchema,ScriptCheckpointParamsSchema,
ReverseScriptChangeSchema,ReverseScriptChangeResponseSchema,
ScriptRollbackPreviewRequestSchema,ScriptRollbackPreviewSchema,ScriptRollbackRequestSchema,ScriptRollbackResponseSchema,ApplyScriptDocumentProposalResponseSchema,ScriptDocumentProposalHistoryResponseSchema,
ApplyScriptDocumentProposalSchema,
CreateScriptPlaybookSchema,CreateScriptSchema,
DeleteScriptResponseSchema,
ExportScriptQuerySchema,
ImportScriptPlaybookSchema,
ScriptPlaybookImportPreviewResponseSchema,
ListScriptDocumentsQuerySchema,
ListScriptsQuerySchema,
ReopenScriptStageSchema,
PreviewReopenScriptStageSchema,ScriptReopenPreviewSchema,
RejectScriptDocumentProposalSchema,
RestoreScriptDocumentSchema,
RunScriptStepResponseSchema,
RunScriptStepSchema,
SaveScriptDocumentProposalDraftSchema,
SaveScriptDocumentSchema,
PutScriptPlaybookModuleSchema,
PutScriptPlaybookStageSchema,
SaveScriptPlaybookWorkflowSchema,
ScriptPlaybookEditorWorkflowSchema,
ScriptBuiltinModuleListResponseSchema,ImportScriptBuiltinModulesSchema,ImportScriptBuiltinModulesResponseSchema,
ScriptPlaybookStepParamsSchema,ScriptPromptPreviewResponseSchema,
ExtractScriptCastSchema,RefreshScriptCastSchema,SaveScriptCastSettingsSchema,SaveScriptCastSchema,ScriptCastListSchema,ScriptDocumentDiffQuerySchema,
ScriptDocumentDiffResponseSchema,
ScriptDocumentHistoryQuerySchema,
ScriptDocumentHistoryResponseSchema,
ScriptDocumentListResponseSchema,
ScriptDocumentParamsSchema,
ScriptDocumentProposalParamsSchema,
ScriptDocumentProposalResponseSchema,
ScriptDocumentResponseSchema,
ScriptSelectionAssistantResponseSchema,
ScriptSelectionAssistantSchema,
ScriptDocumentVersionParamsSchema,
ScriptDocumentVersionResponseSchema,
ScriptEpisodeListResponseSchema,
ScriptEpisodeParamsSchema,
ScriptEpisodeResponseSchema,
ScriptEventsQuerySchema,
ScriptExportResponseSchema,
ScriptListResponseSchema,
ScriptOverviewResponseSchema,
ScriptParamsSchema,
ScriptPlaybookListResponseSchema,
ScriptPlaybookChoicesQuerySchema,ScriptPlaybookChoicesResponseSchema,
ScriptPlaybookLocaleQuerySchema,
ScriptPlaybookModuleListResponseSchema,
ScriptPlaybookModuleParamsSchema,
ScriptPlaybookModuleResponseSchema,
ScriptPlaybookParamsSchema,
ScriptPlaybookResponseSchema,
ScriptPlaybookStageParamsSchema,
ScriptPlaybookStageResponseSchema,
ScriptStageTemplatesQuerySchema,
ScriptStageTemplatesResponseSchema,
ScriptRunEventListResponseSchema,
ScriptResponseSchema,
ScriptSessionMessageListResponseSchema,
ScriptSessionMessagesQuerySchema,
ScriptStageParamsSchema,
ScriptStageRunResponseSchema,
ScriptUsageResponseSchema,
ScriptStepsQuerySchema,
compactScriptStepRuns,
ScriptStepRoutingResponseSchema,
ScriptStepRunListResponseSchema,
ScriptStepRunOutputListResponseSchema,
ScriptStepRunParamsSchema,
ScriptStepRunResponseSchema,
ScriptStepTraceResponseSchema,SubmitScriptStageGateSchema,
UpdateScriptEpisodeSchema,
UpdateScriptSchema,
UpdateScriptPlaybookSchema,
  AcknowledgeScriptBasisSchema,
  AdoptScriptDocumentSchema,
  AppendScriptEpisodesResponseSchema,
  AppendScriptEpisodesSchema,
  ExtendScriptStageSchema,
  ScriptEpisodePositionSchema,
  ScriptEpisodeChangesResponseSchema,
  ScriptEpisodeStructureResponseSchema,
  ScriptRemovedEpisodesResponseSchema,
  DiscardScriptDocumentChangesSchema,
  ReviseScriptDocumentResponseSchema,
  ReviseScriptDocumentSchema,
  ScriptRevisionStateResponseSchema,
  StartScriptAutoWriteSchema,
} from '@mina/contracts/modules/screenwriting'
import { Hono } from 'hono'
import { upgradeWebSocket } from 'hono/bun'
import { getRequestLocale } from '@mina/i18n/server'

import { apiValidator } from '../../lib/http/validation'
import { HttpError } from '../../lib/http/http-error'
import { getRequestClientContext } from '../../lib/http/request-client'
import { requireAllowedWebSocketOrigin } from '../../lib/http/websocket-origin'
import { requireAuthActor,requireBrowserWebSocketAuthActor } from '../accounts/auth-middleware'
import type { AccountsService } from '../accounts/accounts.service'
import type { OperationGuard } from '../security/operation-guard'
import type { ScriptDocumentsService } from './services/script-documents.service'
import type { ScriptPlaybooksService } from './services/script-playbooks.service'
import type { ScriptStagesService } from './services/script-stages.service'
import type { ScriptRevisionsService } from './services/script-revisions.service'
import type { ScriptEpisodeStructureService } from './services/script-episode-structure.service'
import type { ScriptModelProgressService } from './services/script-model-progress.service'
import type { ScriptsService } from './services/scripts.service'
import type { ScriptEventBus } from './screenwriting-event-bus'
import type { ScriptCastService } from './services/script-cast.service'
import type { ScriptAttachmentService } from './script-attachments'
import { projectScriptStep, projectScriptMessage, createScriptEventProjector } from './process-visibility'
import { canViewAiProcess } from '../accounts/auth-context'
import { isBuiltinScriptModuleKey } from './method-pack/free-creation-modules'

export interface ScreenwritingRouteServices {
  documents: ScriptDocumentsService
  events: ScriptEventBus
  playbooks: ScriptPlaybooksService
  scripts: ScriptsService
  stages: ScriptStagesService
  progress?: Pick<ScriptModelProgressService, 'list'>
  cast?: ScriptCastService
  attachments?: ScriptAttachmentService
  revisions?: ScriptRevisionsService
  structure?: ScriptEpisodeStructureService
}

const structureService = (structure: ScriptEpisodeStructureService | undefined): ScriptEpisodeStructureService => {
  if (!structure) throw new HttpError(503, 'SCRIPT_STRUCTURE_UNAVAILABLE', { fallbackMessage: 'Episode structure service is unavailable.' })
  return structure
}

const revisionService = (revisions: ScriptRevisionsService | undefined): ScriptRevisionsService => {
  if (!revisions) throw new HttpError(503, 'SCRIPT_REVISIONS_UNAVAILABLE', { fallbackMessage: 'Revision service is unavailable.' })
  return revisions
}

const castService = (cast: ScriptCastService | undefined): ScriptCastService => {
  if (!cast) throw new HttpError(503, 'SCRIPT_CAST_UNAVAILABLE', { fallbackMessage: 'Character service is unavailable.' })
  return cast
}
/** Every cast response carries the switch, so a client merging responses never resets it to the default. */
const castList = async (cast: ScriptCastService, accountId: string, scriptId: string, items: unknown, withSync = false) =>
  ScriptCastListSchema.parse({ items, autoSync: await cast.autoSync(accountId, scriptId),
    ...(withSync ? { sync: await cast.state(accountId, scriptId) } : {}) })

export const createScreenwritingRoutes = (
  services: ScreenwritingRouteServices,
  accounts: AccountsService,
  operationGuard?: OperationGuard,
): Hono => new Hono()
  .get('/scripts/:id/messages/:messageId/attachments/:attachmentIndex/text',
    apiValidator('param', ScriptParamsSchema.extend({ messageId: z.string().min(1), attachmentIndex: z.coerce.number().int().nonnegative() })), async c => {
      const actor = await requireAuthActor(c, accounts)
      const { id, messageId, attachmentIndex } = c.req.valid('param')
      c.header('Cache-Control', 'no-store')
      return c.json(ExtractedDocumentSchema.parse(await services.stages.attachmentText(actor.accountId, id, messageId, attachmentIndex)))
    })
  .post('/scripts/:id/attachments/prepare', apiValidator('param', ScriptParamsSchema), apiValidator('json', PrepareScriptAttachmentsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    await services.scripts.get(actor.accountId, c.req.valid('param').id)
    if (!services.attachments) throw new HttpError(503, 'SCRIPT_ATTACHMENTS_UNAVAILABLE', { fallbackMessage: '附件服务暂不可用。' })
    return c.json(ScriptAttachmentsResponseSchema.parse(await services.attachments.prepare(actor.accountId, c.req.valid('json').attachments, true)))
  })
  .get('/script-playbook-choices', apiValidator('query', ScriptPlaybookChoicesQuerySchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptPlaybookChoicesResponseSchema.parse(await services.playbooks.choices(
      actor.accountId, c.req.valid('query'), getRequestLocale(c), actor.role === 'admin',
    )))
  })
  .use('/script-playbooks/:id/*', async (c, next) => {
    const id = c.req.param('id')
    if (id && id !== 'import') {
      const actor = await requireAuthActor(c, accounts)
      // Choosing the default reads no prompts, so a hidden market method may be chosen too.
      const selecting = /\/(default|deactivate)$/.test(c.req.path)
      if (selecting) await services.playbooks.requireSelectable(actor.accountId, id, actor.role === 'admin')
      else await services.playbooks.requireVisible(actor.accountId, id, actor.role === 'admin')
    }
    await next()
  })
  .get('/scripts/:id/cast', apiValidator('param', ScriptParamsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const cast = castService(services.cast), scriptId = c.req.valid('param').id
    return c.json(await castList(cast, actor.accountId, scriptId, await cast.list(actor.accountId, scriptId), true))
  })
  .post('/scripts/:id/cast/refresh', apiValidator('param', ScriptParamsSchema), apiValidator('json', RefreshScriptCastSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    await operationGuard?.assertActorAllowed({ actorAccountId: actor.accountId, action: 'script_step', client: getRequestClientContext(c) })
    const cast = castService(services.cast), scriptId = c.req.valid('param').id
    return c.json(await castList(cast, actor.accountId, scriptId, await cast.refresh(actor.accountId, scriptId, c.req.valid('json').requestId), true))
  })
  .put('/scripts/:id/cast/settings', apiValidator('param', ScriptParamsSchema), apiValidator('json', SaveScriptCastSettingsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const cast = castService(services.cast), scriptId = c.req.valid('param').id
    await cast.saveSettings(actor.accountId, scriptId, c.req.valid('json'))
    return c.json(await castList(cast, actor.accountId, scriptId, await cast.list(actor.accountId, scriptId), true))
  })
  .post('/scripts/:id/cast/extract', apiValidator('param', ScriptParamsSchema), apiValidator('json', ExtractScriptCastSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const cast = castService(services.cast), scriptId = c.req.valid('param').id
    return c.json(await castList(cast, actor.accountId, scriptId, await cast.extract(actor.accountId, scriptId, c.req.valid('json'))))
  })
  .post('/scripts/:id/cast', apiValidator('param', ScriptParamsSchema), apiValidator('json', SaveScriptCastSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const cast = castService(services.cast), scriptId = c.req.valid('param').id
    return c.json(await castList(cast, actor.accountId, scriptId, await cast.save(actor.accountId, scriptId, c.req.valid('json'))))
  })
  .get('/scripts', apiValidator('query', ListScriptsQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { cursor, limit, search, status } = c.req.valid('query')
    return c.json(ScriptListResponseSchema.parse(await services.scripts.list(actor.accountId, {
      limit,
      ...(cursor ? { cursor } : {}),
      ...(search ? { search } : {}),
      ...(status ? { status } : {}),
    })))
  })
  .post('/scripts', apiValidator('json', CreateScriptSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptResponseSchema.parse({
      item: await services.scripts.create(actor.accountId, actor.userId, c.req.valid('json')),
    }), 201)
  })
  .get('/scripts/:id', apiValidator('param', ScriptParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptResponseSchema.parse({ item: await services.scripts.get(actor.accountId, c.req.valid('param').id) }))
  })
  .patch('/scripts/:id', apiValidator('param', ScriptParamsSchema), apiValidator('json', UpdateScriptSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const item = await services.scripts.update(actor.accountId, c.req.valid('param').id, c.req.valid('json'))
    return c.json(ScriptResponseSchema.parse({ item }))
  })
  .delete('/scripts/:id', apiValidator('param', ScriptParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    await services.scripts.delete(actor.accountId, c.req.valid('param').id)
    return c.json(DeleteScriptResponseSchema.parse({ success: true }))
  })
  .get('/scripts/:id/overview', apiValidator('param', ScriptParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptOverviewResponseSchema.parse({ item: await services.scripts.overview(actor.accountId, c.req.valid('param').id) }))
  })
  .get('/scripts/:id/usage', apiValidator('param', ScriptParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptUsageResponseSchema.parse(await services.scripts.usage(actor.accountId, c.req.valid('param').id)))
  })
  .get('/scripts/:id/episodes', apiValidator('param', ScriptParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptEpisodeListResponseSchema.parse({ items: await services.scripts.listEpisodes(actor.accountId, c.req.valid('param').id) }))
  })
  .patch('/scripts/:id/episodes/:episodeId', apiValidator('param', ScriptEpisodeParamsSchema), apiValidator('json', UpdateScriptEpisodeSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, episodeId } = c.req.valid('param')
    const { durationTargetSeconds, synopsis, title } = c.req.valid('json')
    return c.json(ScriptEpisodeResponseSchema.parse({ item: await services.scripts.updateEpisode(actor.accountId, id, episodeId, {
      ...(durationTargetSeconds !== undefined ? { durationTargetSeconds } : {}),
      ...(synopsis !== undefined ? { synopsis } : {}),
      ...(title !== undefined ? { title } : {}),
    }) }))
  })
  .get('/scripts/:id/export', apiValidator('param', ScriptParamsSchema), apiValidator('query', ExportScriptQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id } = c.req.valid('param')
    const { format, from, to } = c.req.valid('query')
    const item = await services.scripts.export(actor.accountId, id, from, to)
    if (format === 'text') {
      c.header('Content-Disposition', `attachment; filename="script-${id}${item.kind === 'episodes' ? `-${item.from}-${item.to}` : ''}.txt"`)
      return c.text(item.content)
    }
    return c.json(ScriptExportResponseSchema.parse({ item }))
  })
  .post('/scripts/:id/stages/:stage/start', apiValidator('param', ScriptStageParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    return c.json(ScriptStageRunResponseSchema.parse({ item: await services.stages.start(actor.accountId, id, stage) }), 201)
  })
  .post('/scripts/:id/stages/:stage/gate', apiValidator('param', ScriptStageParamsSchema), apiValidator('json', SubmitScriptStageGateSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    const payload = c.req.valid('json')
    return c.json(ScriptStageRunResponseSchema.parse({
      item: await services.stages.submitGate({ accountId: actor.accountId, scriptId: id, stage, ...payload }),
    }))
  })
  .post('/scripts/:id/stages/:stage/steps', apiValidator('param', ScriptStageParamsSchema), apiValidator('json', RunScriptStepSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    const payload = c.req.valid('json')
    await services.scripts.get(actor.accountId, id)
    await operationGuard?.assertActorAllowed({
      action: 'script_step',
      actorAccountId: actor.accountId,
      billableAccountId: actor.accountId,
      client: getRequestClientContext(c),
    })
    return c.json(RunScriptStepResponseSchema.parse(await services.stages.runStep({
      accountId: actor.accountId, scriptId: id, stage, ...(payload.note ? { note: payload.note } : {}),
      ...(payload.attachments ? { attachments: payload.attachments } : {}),
      ...(payload.generationKey ? { generationKey: payload.generationKey } : {}),
      ...(payload.requestId ? { requestId: payload.requestId } : {}),
      ...(payload.expectedStateRevision !== undefined ? { expectedStateRevision: payload.expectedStateRevision } : {}),
      ...(payload.proceedWithoutUpstream ? { proceedWithoutUpstream: true } : {}),
    })), 201)
  })
  .post('/scripts/:id/stages/:stage/auto-continue/stop', apiValidator('param', ScriptStageParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    return c.json(ScriptStageRunResponseSchema.parse({ item: await services.stages.stopAutoContinue(actor.accountId, id, stage) }))
  })
  .post('/scripts/:id/stages/:stage/auto-write', apiValidator('param', ScriptStageParamsSchema), apiValidator('json', StartScriptAutoWriteSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    const payload = c.req.valid('json')
    await services.scripts.get(actor.accountId, id)
    await operationGuard?.assertActorAllowed({
      action: 'script_step',
      actorAccountId: actor.accountId,
      billableAccountId: actor.accountId,
      client: getRequestClientContext(c),
    })
    return c.json(ScriptStageRunResponseSchema.parse({ item: await services.stages.startAutoWrite({ accountId: actor.accountId, scriptId: id, stage,
      toEpisode: payload.toEpisode, ...(payload.expectedStateRevision !== undefined ? { expectedStateRevision: payload.expectedStateRevision } : {}) }) }))
  })
  .post('/scripts/:id/stages/:stage/auto-write/stop', apiValidator('param', ScriptStageParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    return c.json(ScriptStageRunResponseSchema.parse({ item: await services.stages.stopAutoWrite(actor.accountId, id, stage) }))
  })
  .get('/scripts/:id/checkpoints', apiValidator('param', ScriptParamsSchema), apiValidator('query', ScriptCheckpointPageQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptCheckpointPageSchema.parse(await services.stages.checkpointPage(actor.accountId, c.req.valid('param').id, c.req.valid('query'))))
  })
  .get('/scripts/:id/stages/:stage/checkpoints', apiValidator('param', ScriptStageParamsSchema), apiValidator('query', ScriptCheckpointPageQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    return c.json(ScriptCheckpointPageSchema.parse(await services.stages.checkpointPage(actor.accountId, id, c.req.valid('query'), stage)))
  })
  .get('/scripts/:id/checkpoints/:checkpointId', apiValidator('param', ScriptCheckpointParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, checkpointId } = c.req.valid('param')
    return c.json(ScriptCheckpointDetailSchema.parse(await services.stages.checkpointDetail(actor.accountId, id, checkpointId)))
  })
  .post('/scripts/:id/stages/:stage/rollback/preview', apiValidator('param', ScriptStageParamsSchema), apiValidator('json', ScriptRollbackPreviewRequestSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    return c.json(ScriptRollbackPreviewSchema.parse(await services.stages.previewRollback(actor.accountId, actor.userId, id, stage, c.req.valid('json'))))
  })
  .post('/scripts/:id/stages/:stage/rollback', apiValidator('param', ScriptStageParamsSchema), apiValidator('json', ScriptRollbackRequestSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    return c.json(ScriptRollbackResponseSchema.parse(await services.stages.rollback(actor.accountId, actor.userId, id, stage, c.req.valid('json'))))
  })
  .post('/scripts/:id/stages/:stage/advance', apiValidator('param', ScriptStageParamsSchema), apiValidator('json', AdvanceScriptStageSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    return c.json(ScriptStageRunResponseSchema.parse({
      item: await services.stages.advance({ accountId: actor.accountId, userId: actor.userId, decision: c.req.valid('json'), scriptId: id, stage }),
    }))
  })
  .post('/scripts/:id/stages/:stage/reopen/preview', apiValidator('param', ScriptStageParamsSchema), apiValidator('json', PreviewReopenScriptStageSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    return c.json(ScriptReopenPreviewSchema.parse(await services.stages.previewReopen({ accountId: actor.accountId, userId: actor.userId,
      scriptId: id, stage, ...c.req.valid('json') })))
  })
  .post('/scripts/:id/stages/:stage/reopen', apiValidator('param', ScriptStageParamsSchema), apiValidator('json', ReopenScriptStageSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    const payload = c.req.valid('json')
    return c.json(ScriptStageRunResponseSchema.parse({
      item: await services.stages.reopen({
        accountId: actor.accountId,
        userId: actor.userId,
        scriptId: id,
        stage,
        ...payload,
      }),
    }))
  })
  .post('/scripts/:id/stages/3/materialize', apiValidator('param', ScriptParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptEpisodeListResponseSchema.parse({ items: await services.scripts.materializeEpisodes(actor.accountId, c.req.valid('param').id) }))
  })
  .get('/scripts/:id/stages/:stage/messages', apiValidator('param', ScriptStageParamsSchema), apiValidator('query', ScriptSessionMessagesQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    const { cursor, limit } = c.req.valid('query')
    return c.json(ScriptSessionMessageListResponseSchema.parse(await services.stages.messages(actor.accountId, id, stage, {
      limit,
      ...(cursor ? { cursor } : {}),
    }).then(async page => ({ ...page, items: await Promise.all(page.items.map(async message => {
      if (message.body.type !== 'step_report' || canViewAiProcess(actor)) return message
      const visible = message.stepRunId && await services.stages.canViewStepProcess(actor.accountId, id, message.stepRunId, false)
      return projectScriptMessage(message, Boolean(visible))
    })) }))))
  })
  .get('/scripts/:id/steps', apiValidator('param', ScriptParamsSchema), apiValidator('query', ScriptStepsQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { cursor, limit, stage, view } = c.req.valid('query')
    return c.json(ScriptStepRunListResponseSchema.parse(await services.stages.steps(actor.accountId, c.req.valid('param').id, {
      limit,
      ...(cursor ? { cursor } : {}),
      ...(stage !== undefined ? { stage } : {}),
    }).then(page => {
      const items = page.items.map(run => projectScriptStep(run, canViewAiProcess(actor)))
      return { ...page, items: view === 'compact' ? compactScriptStepRuns(items) : items }
    })))
  })
  .get('/scripts/:id/steps/:stepRunId/conversation', apiValidator('param', ScriptStepRunParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stepRunId } = c.req.valid('param')
    const conversation = await services.stages.stepConversation(actor.accountId, id, stepRunId)
    const visible = await services.stages.canViewStepProcess(actor.accountId, id, stepRunId, canViewAiProcess(actor))
    return c.json(ScriptSessionMessageListResponseSchema.parse({ items: conversation.items.map(message => projectScriptMessage(message, visible)) }))
  })
  .get('/scripts/:id/steps/:stepRunId/routing', apiValidator('param', ScriptStepRunParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stepRunId } = c.req.valid('param')
    // The compact step list leaves older runs' verdicts out; a hidden method keeps them hidden here too.
    const run = projectScriptStep(await services.stages.stepRun(actor.accountId, id, stepRunId), canViewAiProcess(actor))
    return c.json(ScriptStepRoutingResponseSchema.parse({ item: run.routing ?? null }))
  })
  .post('/scripts/:id/steps/:stepRunId/cancel', apiValidator('param', ScriptStepRunParamsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stepRunId } = c.req.valid('param')
    const item = await services.stages.cancelStep(actor.accountId, id, stepRunId)
    return c.json(ScriptStepRunResponseSchema.parse({ item: projectScriptStep(item, canViewAiProcess(actor)), outputs: [] }))
  })
  .get('/scripts/:id/steps/:stepRunId/outputs', apiValidator('param', ScriptStepRunParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stepRunId } = c.req.valid('param')
    await services.scripts.get(actor.accountId, id)
    return c.json(ScriptStepRunOutputListResponseSchema.parse({
      items: await services.stages.outputs(actor.accountId, id, stepRunId),
    }))
  })
  .get('/scripts/:id/steps/:stepRunId/trace', apiValidator('param', ScriptStepRunParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stepRunId } = c.req.valid('param')
    if (!await services.stages.canViewStepProcess(actor.accountId, id, stepRunId, canViewAiProcess(actor))) return c.json({ items: [] })
    return c.json(ScriptStepTraceResponseSchema.parse(
      await services.scripts.stepTrace(actor.accountId, id, stepRunId),
    ))
  })
  .get(
    '/scripts/:id/events',
    apiValidator('param', ScriptParamsSchema),
    apiValidator('query', ScriptEventsQuerySchema),
    async (c, next) => {
      const { id } = c.req.valid('param')
      if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
        const actor = await requireAuthActor(c, accounts)
        const project = createScriptEventProjector(canViewAiProcess(actor), stepRunId => services.stages.canViewStepProcess(actor.accountId, id, stepRunId, false))
        const { sinceSequence, limit, streamEpoch, replayFloor } = c.req.valid('query')
        const page = await services.stages.events(actor.accountId, id, sinceSequence, limit + 1, streamEpoch, replayFloor)
        const items = page.slice(0, limit)
        return c.json(ScriptRunEventListResponseSchema.parse({
          items: await Promise.all(items.map(project)),
          observations: await Promise.all((await services.progress?.list(actor.accountId, id) ?? []).map(project)),
          ...(page.length > limit ? { nextSequence: items.at(-1)!.sequence } : {}),
        }))
      }
      requireAllowedWebSocketOrigin(c)
      const actor = await requireBrowserWebSocketAuthActor(c, accounts)
      await services.scripts.get(actor.accountId, id)
      c.set('scriptAccountId', actor.accountId)
      c.set('scriptProcessAdmin', canViewAiProcess(actor))
      await next()
    },
    upgradeWebSocket((c) => {
      const accountId = c.get('scriptAccountId')
      const scriptId = c.req.param('id') ?? ''
      const { sinceSequence, streamEpoch, replayFloor } = ScriptEventsQuerySchema.parse(c.req.query())
      let unsubscribe: (() => void) | undefined
      let poll: ReturnType<typeof setInterval> | undefined
      let stream: ScriptEventStream | undefined
      const project = createScriptEventProjector(c.get('scriptProcessAdmin') === true, stepRunId => services.stages.canViewStepProcess(accountId, scriptId, stepRunId, false))
      return {
        onClose: () => { clearInterval(poll); unsubscribe?.(); return stream?.close() },
        onOpen: (_event, ws) => {
          stream = new ScriptEventStream({
            sinceSequence, streamEpoch, replayFloor, project,
            read: (after, limit, epoch, floor) => services.stages.events(accountId, scriptId, after, limit, epoch, floor),
            readObservations: () => services.progress?.list(accountId, scriptId) ?? Promise.resolve([]),
            ready: () => waitForRealtimeDrain(ws),
            send: event => ws.send(JSON.stringify(event)),
            fail: () => ws.close(1011, 'Script event replay failed. Reconnect to resume.'),
          })
          unsubscribe = services.events.subscribe(scriptId, event => event.type === 'stream.progress' ? stream?.observe(event) : stream?.notify(event.sequence))
          // Idle sockets probe one cursor row; history and progress are read only after a change.
          const probe = () => services.stages.eventProbe(accountId, scriptId).then(cursor => stream?.probe(cursor), () => undefined)
          poll = setInterval(() => { void probe() }, 15_000)
          void probe()
          return stream.wake()
        },
      }
    }),
  )
  .get('/scripts/:id/documents', apiValidator('param', ScriptParamsSchema), apiValidator('query', ListScriptDocumentsQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { docType, episodeId } = c.req.valid('query')
    return c.json(ScriptDocumentListResponseSchema.parse({ items: await services.documents.list(actor.accountId, c.req.valid('param').id, {
      ...(docType ? { docType } : {}),
      ...(episodeId ? { episodeId } : {}),
    }) }))
  })
  .get('/script-documents/:docId', apiValidator('param', ScriptDocumentParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptDocumentResponseSchema.parse({ item: await services.documents.get(actor.accountId, c.req.valid('param').docId) }))
  })
  .put('/script-documents/:docId', apiValidator('param', ScriptDocumentParamsSchema), apiValidator('json', SaveScriptDocumentSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { docId } = c.req.valid('param')
    const { changeKind, content, expectedVersion, title } = c.req.valid('json')
    return c.json(ScriptDocumentResponseSchema.parse({ item: await services.documents.save({
      accountId: actor.accountId,
      ...(changeKind ? { changeKind } : {}),
      content,
      documentId: docId,
      expectedVersion,
      userId: actor.userId,
      ...(title !== undefined ? { title } : {}),
    }) }))
  })
  .post('/script-documents/:docId/selection-assistant', apiValidator('param', ScriptDocumentParamsSchema), apiValidator('json', ScriptSelectionAssistantSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { docId } = c.req.valid('param')
    const document = await services.documents.get(actor.accountId, docId)
    await operationGuard?.assertActorAllowed({
      action: 'script_step',
      actorAccountId: actor.accountId,
      billableAccountId: document.accountId,
      client: getRequestClientContext(c),
    })
    return c.json(ScriptSelectionAssistantResponseSchema.parse(await services.documents.assistSelection({
      accountId: actor.accountId,
      documentId: docId,
      payload: c.req.valid('json'),
    })))
  })
  .post('/script-documents/:docId/reviewed', apiValidator('param', ScriptDocumentParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const document = await services.documents.get(actor.accountId, c.req.valid('param').docId)
    await services.stages.markReviewed(actor.accountId, document.scriptId, [document.id])
    return c.json(ScriptDocumentResponseSchema.parse({ item: await services.documents.get(actor.accountId, document.id) }))
  })
  .get('/script-documents/:docId/history', apiValidator('param', ScriptDocumentParamsSchema), apiValidator('query', ScriptDocumentHistoryQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { docId } = c.req.valid('param')
    const { cursor, limit } = c.req.valid('query')
    return c.json(ScriptDocumentHistoryResponseSchema.parse(await services.documents.history(actor.accountId, docId, {
      limit,
      ...(cursor ? { cursor } : {}),
    })))
  })
  .get('/script-documents/:docId/versions/:version', apiValidator('param', ScriptDocumentVersionParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { docId, version } = c.req.valid('param')
    return c.json(ScriptDocumentVersionResponseSchema.parse({ item: await services.documents.version(actor.accountId, docId, version) }))
  })
  .get('/script-documents/:docId/diff', apiValidator('param', ScriptDocumentParamsSchema), apiValidator('query', ScriptDocumentDiffQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { docId } = c.req.valid('param')
    const { fromVersion, toVersion } = c.req.valid('query')
    return c.json(ScriptDocumentDiffResponseSchema.parse({ item: await services.documents.diff(actor.accountId, docId, fromVersion, toVersion) }))
  })
  .post('/script-documents/:docId/changes/preview', apiValidator('param', ScriptDocumentParamsSchema), apiValidator('json', ReverseScriptChangeSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ReverseScriptChangeResponseSchema.parse(await services.documents.reverseChange(actor.accountId, actor.userId, c.req.valid('param').docId, c.req.valid('json'), false)))
  })
  .post('/script-documents/:docId/changes/apply', apiValidator('param', ScriptDocumentParamsSchema), apiValidator('json', ReverseScriptChangeSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ReverseScriptChangeResponseSchema.parse(await services.documents.reverseChange(actor.accountId, actor.userId, c.req.valid('param').docId, c.req.valid('json'), true)))
  })
  .post('/script-documents/:docId/restore', apiValidator('param', ScriptDocumentParamsSchema), apiValidator('json', RestoreScriptDocumentSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptDocumentResponseSchema.parse({ item: await services.documents.restore({
      accountId: actor.accountId, documentId: c.req.valid('param').docId, userId: actor.userId, ...c.req.valid('json'),
    }) }))
  })
  .post('/script-documents/:docId/finalize', apiValidator('param', ScriptDocumentParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptDocumentResponseSchema.parse({ item: await services.documents.finalize(actor.accountId, c.req.valid('param').docId) }))
  })
  .get('/script-documents/:docId/proposals', apiValidator('param', ScriptDocumentParamsSchema), apiValidator('query', ScriptDocumentHistoryQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptDocumentProposalHistoryResponseSchema.parse(await services.documents.proposalHistory(actor.accountId, c.req.valid('param').docId, c.req.valid('query'))))
  })
  .get('/script-documents/:docId/proposals/:proposalId', apiValidator('param', ScriptDocumentProposalParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { docId, proposalId } = c.req.valid('param')
    return c.json(ScriptDocumentProposalResponseSchema.parse({ item: await services.documents.getProposal(actor.accountId, docId, proposalId) }))
  })
  .put('/script-documents/:docId/proposals/:proposalId/draft', apiValidator('param', ScriptDocumentProposalParamsSchema), apiValidator('json', SaveScriptDocumentProposalDraftSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { docId, proposalId } = c.req.valid('param')
    return c.json(ScriptDocumentProposalResponseSchema.parse({ item: await services.documents.saveProposalDraft({
      accountId: actor.accountId,
      documentId: docId,
      proposalId,
      ...c.req.valid('json'),
    }) }))
  })
  .post('/script-documents/:docId/proposals/:proposalId/apply', apiValidator('param', ScriptDocumentProposalParamsSchema), apiValidator('json', ApplyScriptDocumentProposalSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { docId, proposalId } = c.req.valid('param')
    const { expectedCurrentVersion, resolvedContent } = c.req.valid('json')
    const result = await services.documents.applyProposal({
      accountId: actor.accountId,
      documentId: docId,
      expectedCurrentVersion,
      proposalId,
      ...(resolvedContent !== undefined ? { resolvedContent } : {}),
    })
    if (result.outcome === 'applied' && result.proposal.purpose && services.revisions) {
      await services.revisions.afterApply(actor.accountId, docId, result.proposal.purpose)
      result.document = await services.documents.get(actor.accountId, docId)
    }
    return c.json(ApplyScriptDocumentProposalResponseSchema.parse(result))
  })
  .post('/scripts/:id/episodes/append', apiValidator('param', ScriptParamsSchema), apiValidator('json', AppendScriptEpisodesSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(AppendScriptEpisodesResponseSchema.parse(await services.stages.appendEpisodes({ accountId: actor.accountId, scriptId: c.req.valid('param').id, count: c.req.valid('json').count })))
  })
  .get('/scripts/:id/episodes/removed', apiValidator('param', ScriptParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id } = c.req.valid('param')
    await services.scripts.get(actor.accountId, id)
    return c.json(ScriptRemovedEpisodesResponseSchema.parse({ items: await structureService(services.structure).removed(actor.accountId, id) }))
  })
  .get('/scripts/:id/episodes/changes', apiValidator('param', ScriptParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id } = c.req.valid('param')
    await services.scripts.get(actor.accountId, id)
    return c.json(ScriptEpisodeChangesResponseSchema.parse({ items: await structureService(services.structure).changes(actor.accountId, id) }))
  })
  .post('/scripts/:id/episodes/changes/:changeId/undo', apiValidator('param', ScriptParamsSchema.extend({ changeId: z.string().min(1).max(200) })), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, changeId } = c.req.valid('param')
    await services.scripts.get(actor.accountId, id)
    return c.json(ScriptEpisodeStructureResponseSchema.parse(await structureService(services.structure).undo({ accountId: actor.accountId, scriptId: id, changeId })))
  })
  .post('/scripts/:id/episodes/insert', apiValidator('param', ScriptParamsSchema), apiValidator('json', ScriptEpisodePositionSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id } = c.req.valid('param')
    await services.scripts.get(actor.accountId, id)
    return c.json(ScriptEpisodeStructureResponseSchema.parse(await structureService(services.structure).insert({ accountId: actor.accountId, scriptId: id, ...c.req.valid('json') })))
  })
  .post('/scripts/:id/episodes/:episodeId/:operation{remove|restore|split|merge}', apiValidator('param', ScriptEpisodeParamsSchema.extend({ operation: z.enum(['remove', 'restore', 'split', 'merge']) })), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, episodeId, operation } = c.req.valid('param')
    await services.scripts.get(actor.accountId, id)
    const input = { accountId: actor.accountId, scriptId: id, episodeId, userId: actor.userId }
    const structure = structureService(services.structure)
    return c.json(ScriptEpisodeStructureResponseSchema.parse(operation === 'remove' ? await structure.remove(input) : operation === 'restore' ? await structure.restore(input)
      : operation === 'split' ? await structure.split(input) : await structure.merge(input)))
  })
  .post('/scripts/:id/episodes/:episodeId/move', apiValidator('param', ScriptEpisodeParamsSchema), apiValidator('json', ScriptEpisodePositionSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, episodeId } = c.req.valid('param')
    await services.scripts.get(actor.accountId, id)
    return c.json(ScriptEpisodeStructureResponseSchema.parse(await structureService(services.structure).move({ accountId: actor.accountId, scriptId: id, episodeId, ...c.req.valid('json') })))
  })
  .post('/scripts/:id/stages/:stage/extend', apiValidator('param', ScriptStageParamsSchema), apiValidator('json', ExtendScriptStageSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    return c.json(ScriptStageRunResponseSchema.parse({ item: await services.stages.extendStage({ accountId: actor.accountId, scriptId: id, stage, ...c.req.valid('json') }) }))
  })
  .get('/scripts/:id/revisions', apiValidator('param', ScriptParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id } = c.req.valid('param')
    await services.scripts.get(actor.accountId, id)
    return c.json(ScriptRevisionStateResponseSchema.parse({ items: await revisionService(services.revisions).state(actor.accountId, id) }))
  })
  .post('/script-documents/:docId/adopt', apiValidator('param', ScriptDocumentParamsSchema), apiValidator('json', AdoptScriptDocumentSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptDocumentResponseSchema.parse({ item: await revisionService(services.revisions).adopt(actor.accountId, c.req.valid('param').docId, c.req.valid('json').expectedVersion) }))
  })
  .post('/script-documents/:docId/discard', apiValidator('param', ScriptDocumentParamsSchema), apiValidator('json', DiscardScriptDocumentChangesSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptDocumentResponseSchema.parse({ item: await revisionService(services.revisions).discard(actor.accountId, c.req.valid('param').docId, c.req.valid('json').expectedVersion, actor.userId) }))
  })
  .post('/script-documents/:docId/revise', apiValidator('param', ScriptDocumentParamsSchema), apiValidator('json', ReviseScriptDocumentSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const input = c.req.valid('json')
    return c.json(ReviseScriptDocumentResponseSchema.parse(await revisionService(services.revisions).revise({
      accountId: actor.accountId, userId: actor.userId, documentId: c.req.valid('param').docId, purpose: input.purpose, instruction: input.instruction })))
  })
  .post('/script-documents/:docId/basis/acknowledge', apiValidator('param', ScriptDocumentParamsSchema), apiValidator('json', AcknowledgeScriptBasisSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { upstreamIds } = c.req.valid('json')
    return c.json(ScriptDocumentResponseSchema.parse({ item: await revisionService(services.revisions).acknowledge(actor.accountId, c.req.valid('param').docId, upstreamIds) }))
  })
  .post('/script-documents/:docId/proposals/:proposalId/reject', apiValidator('param', ScriptDocumentProposalParamsSchema), apiValidator('json', RejectScriptDocumentProposalSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { docId, proposalId } = c.req.valid('param')
    return c.json(ScriptDocumentProposalResponseSchema.parse({ item: await services.documents.rejectProposal(actor.accountId, docId, proposalId) }))
  })
  .get('/script-playbooks', async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptPlaybookListResponseSchema.parse({ items: await services.playbooks.list(actor.accountId, getRequestLocale(c), actor.role === 'admin') }))
  })
  .post('/script-playbooks', apiValidator('json', CreateScriptPlaybookSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptPlaybookResponseSchema.parse({ item: await services.playbooks.create(actor.accountId, c.req.valid('json'), actor.role === 'admin') }), 201)
  })
  .patch('/script-playbooks/:id', apiValidator('param', ScriptPlaybookParamsSchema), apiValidator('json', UpdateScriptPlaybookSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { description, name } = c.req.valid('json')
    return c.json(ScriptPlaybookResponseSchema.parse({ item: await services.playbooks.update(actor.accountId, c.req.valid('param').id, {
      ...(description !== undefined ? { description } : {}),
      ...(name !== undefined ? { name } : {}),
    }) }))
  })
  .delete('/script-playbooks/:id', apiValidator('param', ScriptPlaybookParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    await services.playbooks.delete(actor.accountId, c.req.valid('param').id)
    return c.json(DeleteScriptResponseSchema.parse({ success: true }))
  })
  .post('/script-playbooks/:id/deactivate', apiValidator('param', ScriptPlaybookParamsSchema), async c => {
    const actor = await requireAuthActor(c, accounts)
    await services.playbooks.deactivate(actor.accountId, c.req.valid('param').id)
    return c.json({ success: true })
  })
  .post('/script-playbooks/:id/default', apiValidator('param', ScriptPlaybookParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptPlaybookResponseSchema.parse({ item: await services.playbooks.setDefault(actor.accountId, c.req.valid('param').id) }))
  })
  .get('/script-stage-templates', apiValidator('query', ScriptStageTemplatesQuerySchema), async (c) => {
    await requireAuthActor(c, accounts)
    const { locale, stage } = c.req.valid('query')
    return c.json(ScriptStageTemplatesResponseSchema.parse({ items: services.playbooks.stageTemplates(locale, stage) }))
  })
  .get('/script-playbooks/:id/stages/:stage', apiValidator('param', ScriptPlaybookStageParamsSchema), apiValidator('query', ScriptPlaybookLocaleQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    return c.json(ScriptPlaybookStageResponseSchema.parse({ item: await services.playbooks.stage(actor.accountId, id, c.req.valid('query').locale, stage) }))
  })
  .put('/script-playbooks/:id/workflow', apiValidator('param', ScriptPlaybookParamsSchema), apiValidator('json', SaveScriptPlaybookWorkflowSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptPlaybookEditorWorkflowSchema.parse(await services.playbooks.saveWorkflow(actor.accountId, c.req.valid('param').id, c.req.valid('json'))))
  })
  .get('/script-playbooks/:id/workflow', apiValidator('param', ScriptPlaybookParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id } = c.req.valid('param')
    await services.playbooks.requireVisible(actor.accountId, id, actor.role === 'admin')
    return c.json(ScriptPlaybookEditorWorkflowSchema.parse(await services.playbooks.editorWorkflow(actor.accountId, id)))
  })
  .put('/script-playbooks/:id/stages/:stage', apiValidator('param', ScriptPlaybookStageParamsSchema), apiValidator('json', PutScriptPlaybookStageSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    const { expectedRevision, ...payload } = c.req.valid('json')
    const item = await services.playbooks.saveStage(actor.accountId, id, { ...payload, stage, source: 'override' }, expectedRevision)
    return c.json(ScriptPlaybookStageResponseSchema.parse({ item, revision: await services.playbooks.revision(actor.accountId, id) }))
  })
  .get('/script-playbooks/:id/stages/:stage/steps/:step/preview', apiValidator('param', ScriptPlaybookStepParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage, step } = c.req.valid('param')
    return c.json(ScriptPromptPreviewResponseSchema.parse(await services.playbooks.previewPrompt(actor.accountId, id, stage, step)))
  })
  .get('/script-playbooks/:id/builtin-modules', apiValidator('param', ScriptPlaybookParamsSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptBuiltinModuleListResponseSchema.parse({ items: await services.playbooks.builtinModules(actor.accountId, c.req.valid('param').id) }))
  })
  .post('/script-playbooks/:id/builtin-modules', apiValidator('param', ScriptPlaybookParamsSchema), apiValidator('json', ImportScriptBuiltinModulesSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ImportScriptBuiltinModulesResponseSchema.parse(await services.playbooks.importBuiltinModules(actor.accountId, c.req.valid('param').id, c.req.valid('json').keys)))
  })
  .delete('/script-playbooks/:id/stages/:stage', apiValidator('param', ScriptPlaybookStageParamsSchema), apiValidator('query', ScriptPlaybookLocaleQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    return c.json(ScriptPlaybookStageResponseSchema.parse({ item: await services.playbooks.resetStage(actor.accountId, id, c.req.valid('query').locale, stage) }))
  })
  .get('/script-playbooks/:id/modules', apiValidator('param', ScriptPlaybookParamsSchema), apiValidator('query', ScriptPlaybookLocaleQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptPlaybookModuleListResponseSchema.parse({ items: await services.playbooks.modules(actor.accountId, c.req.valid('param').id, c.req.valid('query').locale) }))
  })
  .get('/script-playbooks/:id/modules/:moduleKey', apiValidator('param', ScriptPlaybookModuleParamsSchema), apiValidator('query', ScriptPlaybookLocaleQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, moduleKey } = c.req.valid('param')
    return c.json(ScriptPlaybookModuleResponseSchema.parse(await services.playbooks.module(actor.accountId, id, c.req.valid('query').locale, moduleKey)))
  })
  .put('/script-playbooks/:id/modules/:moduleKey', apiValidator('param', ScriptPlaybookModuleParamsSchema), apiValidator('json', PutScriptPlaybookModuleSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, moduleKey } = c.req.valid('param')
    const { expectedRevision, ...module } = c.req.valid('json')
    const item = await services.playbooks.saveModule(actor.accountId, id, { ...module, key: moduleKey, source: isBuiltinScriptModuleKey(moduleKey) ? 'override' : 'custom' }, expectedRevision)
    return c.json(ScriptPlaybookModuleResponseSchema.parse({ item, overridden: true, revision: await services.playbooks.revision(actor.accountId, id) }))
  })
  .delete('/script-playbooks/:id/modules/:moduleKey', apiValidator('param', ScriptPlaybookModuleParamsSchema), apiValidator('query', ScriptPlaybookLocaleQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, moduleKey } = c.req.valid('param')
    await services.playbooks.deleteModule(actor.accountId, id, c.req.valid('query').locale, moduleKey)
    return c.json(DeleteScriptResponseSchema.parse({ success: true }))
  })

  .get('/script-playbooks/:id/export', apiValidator('param', ScriptPlaybookParamsSchema), apiValidator('query', ScriptPlaybookLocaleQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(await services.playbooks.export(actor.accountId, c.req.valid('param').id, c.req.valid('query').locale))
  })
  .post('/script-playbooks/import/preview', apiValidator('json', ImportScriptPlaybookSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptPlaybookImportPreviewResponseSchema.parse(await services.playbooks.previewImport(actor.accountId, c.req.valid('json'))))
  })
  .post('/script-playbooks/import', apiValidator('json', ImportScriptPlaybookSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    return c.json(ScriptPlaybookResponseSchema.parse({ item: await services.playbooks.import(actor.accountId, c.req.valid('json')) }), 201)
  })
  .get('/scripts/:id/stages/:stage/checks', apiValidator('param', ScriptStageParamsSchema), apiValidator('query', ScriptStageChecksQuerySchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    c.header('Cache-Control', 'no-store')
    return c.json(ScriptStageChecksResponseSchema.parse(await services.stages.checks(actor.accountId, id, stage, c.req.valid('query').view)))
  })
  .post('/scripts/:id/stages/:stage/checks/revalidate', apiValidator('param', ScriptStageParamsSchema), apiValidator('json', ScriptRevalidateRequestSchema), async (c) => {
    const actor = await requireAuthActor(c, accounts)
    const { id, stage } = c.req.valid('param')
    return c.json(ScriptStageChecksResponseSchema.parse(await services.stages.revalidate(actor.accountId, id, stage, c.req.valid('json'))))
  })
