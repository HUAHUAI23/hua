import type { z } from 'zod'
import type * as K from '@mina/contracts/modules/knowledge'
type Json<I, O, S extends number = 200> = { input: I; output: O; outputFormat: 'json'; status: S }
type Id = { param: { id: string } }
type VersionId = { param: { id: string; versionId: string } }
type CandidateId = { param: { id: string; candidateId: string } }
type List = { query: Record<string, string> }
type Body<S extends z.ZodType> = { json: z.input<S> }
type Ok = { ok: boolean }
export type KnowledgeClientSchema = {
  '/api/admin/knowledge/lab': { $post: Json<Body<typeof K.KnowledgeLabRequestSchema>, K.KnowledgeLabResult> }
  '/api/admin/knowledge/lab/:id': { $get: Json<Id, K.KnowledgeLabResult> }
  '/api/admin/knowledge/evaluation-cases': { $get: Json<List, K.KnowledgePage<K.KnowledgeEvaluationCase>>; $post: Json<Body<typeof K.KnowledgeSaveEvaluationCaseSchema>, K.KnowledgeEvaluationCase, 201> }
  '/api/admin/knowledge/evaluation-cases/:id/versions': { $post: Json<Id & Body<typeof K.KnowledgeSaveEvaluationCaseSchema>, K.KnowledgeEvaluationCase, 201> }
  '/api/admin/knowledge/evaluations': { $get: Json<List, K.KnowledgePage<K.KnowledgeEvaluationRun>>; $post: Json<Body<typeof K.KnowledgeEvaluateRequestSchema>, K.KnowledgeEvaluationRun, 202> }
  '/api/admin/knowledge/evaluations/:id': { $get: Json<Id, K.KnowledgeEvaluationRun> }

  '/api/admin/knowledge/releases': { $get: Json<List, K.KnowledgePage<K.KnowledgeReleaseSummary>>; $post: Json<Body<typeof K.CreateKnowledgeReleaseSchema>, K.KnowledgeReleaseDetail, 201> }
  '/api/admin/knowledge/releases/:id': { $get: Json<Id, K.KnowledgeReleaseDetail> }
  '/api/admin/knowledge/releases/:id/builds': { $post: Json<Id & Body<typeof K.KnowledgeBuildRequestSchema>, K.KnowledgeReleaseDetail, 202> }
  '/api/admin/knowledge/releases/:id/activate': { $post: Json<Id & Body<typeof K.ActivateKnowledgeReleaseSchema>, K.KnowledgeActivePointer> }
  '/api/admin/knowledge/releases/:id/rollback': { $post: Json<Id & Body<typeof K.ActivateKnowledgeReleaseSchema>, K.KnowledgeActivePointer> }
  '/api/admin/knowledge/releases/:id/revoke': { $post: Json<Id & Body<typeof K.KnowledgeReleaseRevokeSchema>, K.KnowledgeReleaseDetail> }
  '/api/admin/knowledge/health': { $get: Json<{}, K.KnowledgeHealth> }
  '/api/admin/knowledge/release-proposal': { $get: Json<{}, K.KnowledgeReleaseProposal> }
  '/api/admin/knowledge/active-release': { $get: Json<{}, K.KnowledgeActivePointer> }
  '/api/admin/knowledge/runtime-settings': { $get: Json<{}, K.KnowledgeRuntimeState>; $patch: Json<Body<typeof K.KnowledgeRuntimeUpdateSchema>, K.KnowledgeRuntimeState> }
  '/api/admin/knowledge/retrieval-model-settings': { $get: Json<{}, K.KnowledgeRetrievalModelSettings>; $patch: Json<Body<typeof K.UpdateKnowledgeRetrievalModelSettingsSchema>, K.KnowledgeRetrievalModelSettings> }

  '/api/admin/knowledge/uploads': { $post: Json<{ form: { file: File; metadata: string } }, K.KnowledgeJobDetail, 202> }
  '/api/admin/knowledge/uploads/preview': { $post: Json<List & { form: { file: File } }, K.KnowledgeUploadPreview> }
  '/api/admin/knowledge/jobs': { $get: Json<List, K.KnowledgePage<K.KnowledgeJobSummary>> }
  '/api/admin/knowledge/jobs/:id': { $get: Json<Id, K.KnowledgeJobDetail> }
  '/api/admin/knowledge/jobs/:id/cancel': { $post: Json<Id, K.KnowledgeJobDetail> }
  '/api/admin/knowledge/jobs/:id/retry-preview': { $get: Json<Id, K.KnowledgeRetryPreview> }
  '/api/admin/knowledge/jobs/:id/retry': { $post: Json<Id & Body<typeof K.KnowledgeRetryJobSchema>, K.KnowledgeJobDetail> }
  '/api/admin/knowledge/imports': { $get: Json<List, K.KnowledgePage<K.KnowledgeImportSummary>>; $post: Json<Body<typeof K.KnowledgeStartExtractionSchema>, K.KnowledgeImportDetail, 202> }
  '/api/admin/knowledge/imports/preview': { $get: Json<List, K.KnowledgeExtractionPreview>; $post: Json<Body<typeof K.KnowledgeExtractionSelectionSchema>, K.KnowledgeExtractionPreview> }
  '/api/admin/knowledge/imports/:id': { $get: Json<Id, K.KnowledgeImportDetail> }
  '/api/admin/knowledge/imports/:id/candidates': { $get: Json<Id & List, K.KnowledgePage<K.KnowledgeImportCandidate>> }
  '/api/admin/knowledge/imports/:id/restructures/preview': { $post: Json<Id & Body<typeof K.KnowledgeRestructureRequestSchema>, K.KnowledgeRestructurePreview> }
  '/api/admin/knowledge/imports/:id/restructures': { $post: Json<Id & Body<typeof K.KnowledgeApplyRestructureSchema>, K.KnowledgeRestructureResult> }
  '/api/admin/knowledge/imports/:id/restructures/:operationId': { $get: Json<{ param: { id: string; operationId: string } }, K.KnowledgeRestructureResult> }
  '/api/admin/knowledge/imports/:id/candidates/batch': { $post: Json<Id & Body<typeof K.KnowledgeBatchCandidatesSchema>, K.KnowledgeBatchCandidateResults> }
  '/api/admin/knowledge/imports/:id/candidates/:candidateId': { $get: Json<CandidateId, K.KnowledgeImportCandidate>; $patch: Json<CandidateId & Body<typeof K.KnowledgeEditCandidateSchema>, K.KnowledgeImportCandidate> }
  '/api/admin/knowledge/imports/:id/candidates/:candidateId/decision': { $post: Json<CandidateId & Body<typeof K.KnowledgeDecideCandidateSchema>, K.KnowledgeImportCandidate> }
  '/api/admin/knowledge/imports/:id/candidates/:candidateId/accept': { $post: Json<CandidateId & Body<typeof K.KnowledgeAcceptCandidateSchema>, K.KnowledgeImportCandidate> }
  '/api/admin/knowledge/imports/:id/candidates/:candidateId/matches': { $get: Json<CandidateId & List, K.KnowledgeCandidateMatches> }
  '/api/admin/knowledge/imports/:id/candidates/:candidateId/update-preview': { $post: Json<CandidateId & Body<typeof K.KnowledgeCandidateUpdateRequestSchema>, K.KnowledgeCandidateUpdatePreview> }
  '/api/admin/knowledge/imports/:id/candidates/:candidateId/update-existing': { $post: Json<CandidateId & Body<typeof K.KnowledgeApplyCandidateUpdateSchema>, K.KnowledgeImportCandidate> }
  '/api/admin/knowledge/usage': { $get: Json<List, K.KnowledgePage<K.KnowledgeUsageCall>> }
  '/api/admin/knowledge/usage/summary': { $get: Json<{}, K.KnowledgeUsageSummary> }
  '/api/admin/knowledge/usage/:id': { $get: Json<Id, K.KnowledgeUsageCall> }
  '/api/admin/knowledge/usage/:id/reconcile': { $post: Json<Id & Body<typeof K.KnowledgeReconcileCostSchema>, K.KnowledgeUsageCall> }
  '/api/admin/knowledge/model-profiles': { $get: Json<{}, { items: K.KnowledgeModelProfile[] }>; $post: Json<Body<typeof K.CreateKnowledgeModelProfileSchema>, K.KnowledgeModelProfileDetail, 201> }
  '/api/admin/knowledge/model-profiles/:id': { $get: Json<Id, K.KnowledgeModelProfileDetail> }
  '/api/admin/knowledge/model-profiles/:id/versions': { $post: Json<Id & Body<typeof K.UpdateKnowledgeModelProfileSchema>, K.KnowledgeModelProfileDetail, 201> }
  '/api/admin/knowledge/model-profiles/:id/revoke': { $post: Json<Id & Body<typeof K.RevokeKnowledgeModelCredentialSchema>, Ok> }
  '/api/admin/knowledge/graph': { $get: Json<List, K.KnowledgeGraphResult> }
  '/api/admin/knowledge/relations': { $get: Json<List, K.KnowledgePage<K.KnowledgeRelationSummary>>; $post: Json<Body<typeof K.CreateKnowledgeRelationSchema>, K.KnowledgeRelationDetail, 201> }
  '/api/admin/knowledge/relations/validate': { $post: Json<Body<typeof K.KnowledgeValidateRelationSchema>, K.KnowledgeRelationValidation> }
  '/api/admin/knowledge/relations/rebase-preview': { $post: Json<Body<typeof K.KnowledgeRebaseRelationSchema>, z.infer<typeof K.KnowledgeRebasePreviewSchema>> }
  '/api/admin/knowledge/relations/:id': { $get: Json<Id, K.KnowledgeRelationDetail> }
  '/api/admin/knowledge/relations/:id/versions/:versionId': { $get: Json<VersionId, K.KnowledgeRelationVersion> }
  '/api/admin/knowledge/relations/:id/versions': { $post: Json<Id & Body<typeof K.CreateKnowledgeRelationVersionSchema>, K.KnowledgeRelationDetail, 201> }
  '/api/admin/knowledge/relations/:id/impact': { $get: Json<Id, K.KnowledgeRelationImpact> }
  '/api/admin/knowledge/relations/:id/archive': { $post: Json<Id & Body<typeof K.KnowledgeRelationArchiveSchema>, Ok> }
  '/api/admin/knowledge/graph-views': { $get: Json<{}, { items: K.KnowledgeGraphView[] }>; $post: Json<Body<typeof K.KnowledgeGraphViewContentSchema>, K.KnowledgeGraphView, 201> }
  '/api/admin/knowledge/graph-views/:id': { $patch: Json<Id & Body<typeof K.UpdateKnowledgeGraphViewSchema>, K.KnowledgeGraphView>; $delete: Json<Id & { query: { expectedRevision: string } }, Ok> }
  '/api/admin/knowledge/overview': { $get: Json<{}, K.KnowledgeOverview> }
  '/api/admin/knowledge/bases': { $get: Json<List, K.KnowledgePage<K.KnowledgeBase>>; $post: Json<Body<typeof K.CreateKnowledgeBaseSchema>, K.KnowledgeBaseDetail, 201> }
  '/api/admin/knowledge/bases/:id': { $get: Json<Id, K.KnowledgeBaseDetail>; $patch: Json<Id & Body<typeof K.UpdateKnowledgeBaseSchema>, K.KnowledgeBaseDetail> }
  '/api/admin/knowledge/bases/:id/impact': { $get: Json<Id, K.KnowledgeImpact> }
  '/api/admin/knowledge/bases/:id/archive': { $post: Json<Id & Body<typeof K.ConfirmKnowledgeArchiveSchema>, Ok> }
  '/api/admin/knowledge/entities': { $get: Json<List, K.KnowledgePage<K.KnowledgeEntitySummary>>; $post: Json<Body<typeof K.CreateKnowledgeEntitySchema>, K.KnowledgeEntityDetail, 201> }
  '/api/admin/knowledge/entities/merge-preview': { $post: Json<Body<typeof K.KnowledgeEntityMergeRequestSchema>, K.KnowledgeEntityMergePreview> }
  '/api/admin/knowledge/entities/merge': { $post: Json<Body<typeof K.KnowledgeApplyEntityMergeSchema>, K.KnowledgeEntityMergeResult, 201> }
  '/api/admin/knowledge/entities/:id': { $get: Json<Id, K.KnowledgeEntityDetail> }
  '/api/admin/knowledge/entities/:id/versions': { $post: Json<Id & Body<typeof K.CreateKnowledgeEntityVersionSchema>, K.KnowledgeEntityDetail, 201> }
  '/api/admin/knowledge/entities/:id/versions/:versionId': { $get: Json<VersionId, K.KnowledgeEntityVersion> }
  '/api/admin/knowledge/entities/:id/impact': { $get: Json<Id, K.KnowledgeImpact> }
  '/api/admin/knowledge/entities/:id/archive': { $post: Json<Id & Body<typeof K.ConfirmKnowledgeArchiveSchema>, Ok> }
  '/api/admin/knowledge/entities/:id/submit-review': { $post: Json<Id & Body<typeof K.KnowledgeSubmitReviewSchema>, Ok> }
  '/api/admin/knowledge/reviews': { $post: Json<Body<typeof K.KnowledgeReviewSchema>, Ok> }
  '/api/admin/knowledge/reviews/batch': { $post: Json<Body<typeof K.KnowledgeBatchReviewSchema>, { results: { target: z.infer<typeof K.KnowledgeReviewSchema>['target']; ok: boolean; code?: string; message?: string }[] }> }
  '/api/admin/knowledge/documents': { $get: Json<List, K.KnowledgePage<K.KnowledgeDocument>>; $post: Json<Body<typeof K.CreateKnowledgeDocumentSchema>, K.KnowledgeDocumentVersion, 201> }
  '/api/admin/knowledge/documents/:id/versions': { $post: Json<Id & Body<typeof K.CreateKnowledgeDocumentVersionSchema>, K.KnowledgeDocumentVersion, 201> }
  '/api/admin/knowledge/documents/:id': { $get: Json<Id, K.KnowledgeDocumentDetail> }
  '/api/admin/knowledge/documents/:id/versions/:versionId': { $get: Json<VersionId, K.KnowledgeDocumentVersion> }
  '/api/admin/knowledge/documents/:id/versions/:versionId/download': { $get: { input: VersionId; output: Blob; outputFormat: 'body'; status: 200 } }
}
