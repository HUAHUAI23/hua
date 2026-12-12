import type { KnowledgeLabService } from './knowledge-lab.service'
import type { KnowledgePublicationService } from './knowledge-publication.service'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { AccountsService } from '../accounts/accounts.service'
import type { AuthActor } from '../accounts/auth-context'
import { requireAuthActor } from '../accounts/auth-middleware'
import { assertAdmin } from '../accounts/authorization'
import type { KnowledgeAdminService } from './knowledge-admin.service'
import type { KnowledgeGraphService } from './knowledge-graph.service'
import type { KnowledgeModelProfilesService } from './knowledge-model-profiles.service'
import type { KnowledgeIngestionService } from './knowledge-ingestion.service'
import type { KnowledgeExtractionService } from './knowledge-extraction.service'
import type { KnowledgeUsageService } from './knowledge-usage.service'
import { HttpError } from '../../lib/http/http-error'

async function jsonBody(request: { text(): Promise<string> }) {
  const text = await request.text()
  try { return JSON.parse(text) as unknown } catch { throw new HttpError(400, 'VALIDATION_FAILED', 'Request body must be valid JSON.') }
}

export function createKnowledgeAdminRoutes(service: KnowledgeAdminService, accounts: AccountsService, graphService?: KnowledgeGraphService, modelProfilesService?: KnowledgeModelProfilesService, ingestionService?: KnowledgeIngestionService, extractionService?: KnowledgeExtractionService, usageService?: KnowledgeUsageService, publicationService?: KnowledgePublicationService, labService?: KnowledgeLabService) {
  const lab = () => { if (!labService) throw new HttpError(503, 'KNOWLEDGE_UNAVAILABLE', 'Knowledge laboratory is unavailable.'); return labService }
  const publication = () => { if (!publicationService) throw new HttpError(503, 'KNOWLEDGE_UNAVAILABLE', 'Knowledge publication is unavailable.'); return publicationService }
  const usage = () => { if (!usageService) throw new HttpError(503, 'KNOWLEDGE_UNAVAILABLE', 'Knowledge usage management is unavailable.'); return usageService }
  const extraction = () => { if (!extractionService) throw new HttpError(503, 'KNOWLEDGE_UNAVAILABLE', 'Knowledge extraction is unavailable.'); return extractionService }
  const ingestion = () => { if (!ingestionService) throw new HttpError(503, 'KNOWLEDGE_UNAVAILABLE', 'Knowledge ingestion is unavailable.'); return ingestionService }
  const profiles = () => { if (!modelProfilesService) throw new HttpError(503, 'KNOWLEDGE_UNAVAILABLE', 'Knowledge model configuration is unavailable.'); return modelProfilesService }
  const graph = () => { if (!graphService) throw new HttpError(503, 'KNOWLEDGE_UNAVAILABLE', 'Knowledge graph service is unavailable.'); return graphService }
  return new Hono<{ Variables: { knowledgeActor: AuthActor; knowledgeRequestId: string } }>()
    .use('*', async (c, next) => {
      c.header('Cache-Control', 'private, no-store, max-age=0')
      const actor = await requireAuthActor(c, accounts)
      assertAdmin(actor)
      c.set('knowledgeActor', actor)
      const requestId = c.req.header('X-Request-Id') ?? crypto.randomUUID()
      if (!/^[\w:.-]{1,160}$/.test(requestId)) throw new HttpError(400, 'VALIDATION_FAILED', 'Invalid request ID.')
      c.set('knowledgeRequestId', requestId)
      c.header('X-Request-Id', requestId)
      await next()
    })
    .post('/uploads/preview', bodyLimit({ maxSize: 8 * 1024 * 1024 + 65536, onError: () => { throw new HttpError(413, 'ATTACHMENT_TOO_LARGE', 'Knowledge source upload is too large.') } }), async c => {
      const form = await c.req.parseBody()
      if (!(form.file instanceof File) || Object.keys(form).some(key => key !== 'file')) throw new HttpError(400, 'VALIDATION_FAILED', 'A source file is required.')
      return c.json(await ingestion().previewUpload(c.var.knowledgeActor, c.req.query(), form.file))
    })
    .post('/uploads', bodyLimit({ maxSize: 8 * 1024 * 1024 + 65536, onError: () => { throw new HttpError(413, 'ATTACHMENT_TOO_LARGE', 'Knowledge source upload is too large.') } }), async c => {
      const form = await c.req.parseBody()
      if (!(form.file instanceof File) || typeof form.metadata !== 'string' || form.metadata.length > 60000 || Object.keys(form).some(key => !['file', 'metadata'].includes(key))) throw new HttpError(400, 'VALIDATION_FAILED', 'A source file and JSON metadata are required.')
      return c.json(await ingestion().upload(c.var.knowledgeActor, await jsonBody({ text: async () => form.metadata as string }), form.file), 202)
    })
    .use('*', bodyLimit({ maxSize: 1_000_000, onError: () => { throw new HttpError(413, 'VALIDATION_FAILED', 'Knowledge request body is too large.') } }))
    .post('/lab', async c => c.json(await lab().run(c.var.knowledgeActor, await jsonBody(c.req), c.var.knowledgeRequestId, c.req.raw.signal)))
    .get('/lab/:id', async c => c.json(await lab().get(c.var.knowledgeActor, c.req.param('id'))))
    .get('/evaluation-cases', async c => c.json(await lab().cases(c.var.knowledgeActor, c.req.query())))
    .post('/evaluation-cases', async c => c.json(await lab().saveCase(c.var.knowledgeActor, null, await jsonBody(c.req), c.var.knowledgeRequestId), 201))
    .post('/evaluation-cases/:id/versions', async c => c.json(await lab().saveCase(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId), 201))
    .post('/evaluations', async c => c.json(await lab().evaluate(c.var.knowledgeActor, await jsonBody(c.req), c.var.knowledgeRequestId), 202))
    .get('/evaluations', async c => c.json(await lab().runs(c.var.knowledgeActor, c.req.query())))
    .get('/evaluations/:id', async c => c.json(await lab().getRun(c.var.knowledgeActor, c.req.param('id'))))
    .get('/releases', async c => c.json(await publication().list(c.var.knowledgeActor, c.req.query())))
    .post('/releases', async c => c.json(await publication().create(c.var.knowledgeActor, await jsonBody(c.req), c.var.knowledgeRequestId), 201))
    .get('/health', async c => c.json(await publication().health(c.var.knowledgeActor)))
    .get('/release-proposal', async c => c.json(await publication().proposal(c.var.knowledgeActor)))
    .get('/active-release', async c => c.json(await publication().active(c.var.knowledgeActor)))
    .get('/runtime-settings', async c => c.json(await publication().settings(c.var.knowledgeActor)))
    .patch('/runtime-settings', async c => c.json(await publication().updateSettings(c.var.knowledgeActor, await jsonBody(c.req), c.var.knowledgeRequestId)))
    .get('/releases/:id', async c => c.json(await publication().get(c.var.knowledgeActor, c.req.param('id'))))
    .post('/releases/:id/builds', async c => c.json(await publication().build(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId), 202))
    .post('/releases/:id/activate', async c => c.json(await publication().activate(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId)))
    .post('/releases/:id/rollback', async c => c.json(await publication().activate(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId, true)))
    .post('/releases/:id/revoke', async c => c.json(await publication().revoke(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId)))
    .get('/jobs', async c => c.json(await ingestion().list(c.var.knowledgeActor, c.req.query())))
    .get('/jobs/:id', async c => c.json(await ingestion().detail(c.var.knowledgeActor, c.req.param('id'))))
    .post('/jobs/:id/cancel', async c => c.json(await ingestion().cancel(c.var.knowledgeActor, c.req.param('id'))))
    .get('/jobs/:id/retry-preview', async c => c.json(await ingestion().retryPreview(c.var.knowledgeActor, c.req.param('id'))))
    .post('/jobs/:id/retry', async c => c.json(await ingestion().retry(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId)))
    .post('/imports', async c => c.json(await extraction().start(c.var.knowledgeActor, await jsonBody(c.req), c.var.knowledgeRequestId), 202))
    .get('/imports', async c => c.json(await extraction().list(c.var.knowledgeActor, c.req.query())))
    .get('/imports/preview', async c => c.json(await extraction().preview(c.var.knowledgeActor, c.req.query())))
    .post('/imports/preview', async c => c.json(await extraction().preview(c.var.knowledgeActor, await jsonBody(c.req))))
    .get('/imports/:id', async c => c.json(await extraction().detail(c.var.knowledgeActor, c.req.param('id'))))
    .post('/imports/:id/restructures/preview', async c => c.json(await extraction().restructurePreview(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req))))
    .post('/imports/:id/restructures', async c => c.json(await extraction().restructureCandidates(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId)))
    .get('/imports/:id/restructures/:operationId', async c => c.json(await extraction().candidateRestructure(c.var.knowledgeActor, c.req.param('id'), c.req.param('operationId'))))
    .get('/imports/:id/candidates', async c => c.json(await extraction().candidates(c.var.knowledgeActor, c.req.param('id'), c.req.query())))
    .post('/imports/:id/candidates/batch', async c => c.json(await extraction().batchCandidates(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId)))
    .get('/imports/:id/candidates/:candidateId', async c => c.json(await extraction().candidate(c.var.knowledgeActor, c.req.param('id'), c.req.param('candidateId'))))
    .patch('/imports/:id/candidates/:candidateId', async c => c.json(await extraction().editCandidate(c.var.knowledgeActor, c.req.param('id'), c.req.param('candidateId'), await jsonBody(c.req), c.var.knowledgeRequestId)))
    .post('/imports/:id/candidates/:candidateId/decision', async c => c.json(await extraction().decideCandidate(c.var.knowledgeActor, c.req.param('id'), c.req.param('candidateId'), await jsonBody(c.req), c.var.knowledgeRequestId)))
    .post('/imports/:id/candidates/:candidateId/accept', async c => c.json(await extraction().acceptCandidate(c.var.knowledgeActor, c.req.param('id'), c.req.param('candidateId'), await jsonBody(c.req), c.var.knowledgeRequestId)))
    .get('/imports/:id/candidates/:candidateId/matches', async c => c.json(await extraction().candidateMatches(c.var.knowledgeActor, c.req.param('id'), c.req.param('candidateId'), c.req.query())))
    .post('/imports/:id/candidates/:candidateId/update-preview', async c => c.json(await extraction().candidateUpdatePreview(c.var.knowledgeActor, c.req.param('id'), c.req.param('candidateId'), await jsonBody(c.req))))
    .post('/imports/:id/candidates/:candidateId/update-existing', async c => c.json(await extraction().updateCandidateExisting(c.var.knowledgeActor, c.req.param('id'), c.req.param('candidateId'), await jsonBody(c.req), c.var.knowledgeRequestId)))
    .get('/usage', async c => c.json(await usage().list(c.var.knowledgeActor, c.req.query())))
    .get('/usage/summary', async c => c.json(await usage().summary(c.var.knowledgeActor)))
    .get('/usage/:id', async c => c.json(await usage().get(c.var.knowledgeActor, c.req.param('id'))))
    .post('/usage/:id/reconcile', async c => c.json(await usage().reconcile(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId)))
    .get('/retrieval-model-settings', async c => c.json(await profiles().retrievalSettings(c.var.knowledgeActor)))
    .patch('/retrieval-model-settings', async c => c.json(await profiles().updateRetrievalSettings(c.var.knowledgeActor, await jsonBody(c.req), c.var.knowledgeRequestId)))
    .get('/model-profiles', async c => c.json({ items: await profiles().list(c.var.knowledgeActor) }))
    .post('/model-profiles', async c => c.json(await profiles().create(c.var.knowledgeActor, await jsonBody(c.req), c.var.knowledgeRequestId), 201))
    .get('/model-profiles/:id', async c => c.json(await profiles().get(c.var.knowledgeActor, c.req.param('id'))))
    .post('/model-profiles/:id/versions', async c => c.json(await profiles().update(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId), 201))
    .post('/model-profiles/:id/revoke', async c => { await profiles().revoke(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId); return c.json({ ok: true }) })
    .get('/graph', async c => c.json(await graph().graph(c.var.knowledgeActor, c.req.query())))
    .get('/relations', async c => c.json(await graph().list(c.var.knowledgeActor, c.req.query())))
    .post('/relations/validate', async c => c.json(await graph().validate(c.var.knowledgeActor, await jsonBody(c.req))))
    .post('/relations/rebase-preview', async c => c.json(await graph().rebase(c.var.knowledgeActor, await jsonBody(c.req))))
    .post('/relations', async c => c.json(await graph().create(c.var.knowledgeActor, await jsonBody(c.req), c.var.knowledgeRequestId), 201))
    .get('/relations/:id', async c => c.json(await graph().get(c.var.knowledgeActor, c.req.param('id'))))
    .get('/relations/:id/versions/:versionId', async c => c.json(await graph().version(c.var.knowledgeActor, c.req.param('id'), c.req.param('versionId'))))
    .post('/relations/:id/versions', async c => c.json(await graph().update(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId), 201))
    .get('/relations/:id/impact', async c => c.json(await graph().impact(c.var.knowledgeActor, c.req.param('id'))))
    .post('/relations/:id/archive', async c => { await graph().archive(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId); return c.json({ ok: true }) })
    .get('/graph-views', async c => c.json({ items: await graph().listViews(c.var.knowledgeActor) }))
    .post('/graph-views', async c => c.json(await graph().createView(c.var.knowledgeActor, await jsonBody(c.req), c.var.knowledgeRequestId), 201))
    .patch('/graph-views/:id', async c => c.json(await graph().updateView(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId)))
    .delete('/graph-views/:id', async c => { await graph().deleteView(c.var.knowledgeActor, c.req.param('id'), c.req.query()); return c.json({ ok: true }) })
    .get('/overview', async c => c.json(await service.overview(c.var.knowledgeActor)))
    .get('/bases', async c => c.json(await service.listBases(c.var.knowledgeActor, c.req.query())))
    .post('/bases', async c => c.json(await service.createBase(c.var.knowledgeActor, await jsonBody(c.req), c.var.knowledgeRequestId), 201))
    .get('/bases/:id', async c => c.json(await service.getBase(c.var.knowledgeActor, c.req.param('id'))))
    .patch('/bases/:id', async c => c.json(await service.updateBase(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId)))
    .get('/bases/:id/impact', async c => c.json(await service.baseImpact(c.var.knowledgeActor, c.req.param('id'))))
    .post('/bases/:id/archive', async c => { await service.archiveBase(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId); return c.json({ ok: true }) })
    .get('/entities', async c => c.json(await service.listEntities(c.var.knowledgeActor, c.req.query())))
    .post('/entities', async c => c.json(await service.createEntity(c.var.knowledgeActor, await jsonBody(c.req), c.var.knowledgeRequestId), 201))
    .post('/entities/merge-preview', async c => c.json(await service.mergePreview(c.var.knowledgeActor, await jsonBody(c.req))))
    .post('/entities/merge', async c => c.json(await service.merge(c.var.knowledgeActor, await jsonBody(c.req), c.var.knowledgeRequestId), 201))
    .get('/entities/:id', async c => c.json(await service.getEntity(c.var.knowledgeActor, c.req.param('id'))))
    .post('/entities/:id/versions', async c => c.json(await service.createEntityVersion(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId), 201))
    .get('/entities/:id/versions/:versionId', async c => c.json(await service.getEntityVersion(c.var.knowledgeActor, c.req.param('id'), c.req.param('versionId'))))
    .get('/entities/:id/impact', async c => c.json(await service.entityImpact(c.var.knowledgeActor, c.req.param('id'))))
    .post('/entities/:id/archive', async c => { await service.archiveEntity(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId); return c.json({ ok: true }) })
    .post('/entities/:id/submit-review', async c => { await service.submitReview(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId); return c.json({ ok: true }) })
    .post('/reviews', async c => { await service.review(c.var.knowledgeActor, await jsonBody(c.req), c.var.knowledgeRequestId); return c.json({ ok: true }) })
    .post('/reviews/batch', async c => c.json(await service.batchReview(c.var.knowledgeActor, await jsonBody(c.req), c.var.knowledgeRequestId)))
    .get('/documents', async c => c.json(await service.listDocuments(c.var.knowledgeActor, c.req.query())))
    .get('/documents/:id', async c => c.json(await service.getDocument(c.var.knowledgeActor, c.req.param('id'))))
    .post('/documents', async c => c.json(await service.createDocument(c.var.knowledgeActor, await jsonBody(c.req), c.var.knowledgeRequestId), 201))
    .post('/documents/:id/versions', async c => c.json(await service.createDocumentVersion(c.var.knowledgeActor, c.req.param('id'), await jsonBody(c.req), c.var.knowledgeRequestId), 201))
    .get('/documents/:id/versions/:versionId', async c => c.json(await service.getDocumentVersion(c.var.knowledgeActor, c.req.param('id'), c.req.param('versionId'))))
    .get('/documents/:id/versions/:versionId/download', async c => {
      const content = await service.readDocument(c.var.knowledgeActor, c.req.param('id'), c.req.param('versionId'))
      c.header('Content-Type', 'application/octet-stream'); c.header('X-Content-Type-Options', 'nosniff')
      c.header('Content-Disposition', `attachment; filename="${content.filename}"`)
      return c.body(new Uint8Array(content.body).buffer)
    })
}
