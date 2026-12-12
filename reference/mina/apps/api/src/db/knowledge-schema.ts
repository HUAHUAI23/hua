import { sql } from 'drizzle-orm'
import { boolean, check, customType, doublePrecision, foreignKey, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, unique, type AnyPgColumn, type PgTableExtraConfigValue } from 'drizzle-orm/pg-core'
import { chatAssistantRuns } from './schema'
import {
  KnowledgeBuildStateSchema, KnowledgeEntityKindSchema, KnowledgeJobKindSchema, KnowledgeJobStateSchema,
  KnowledgeModelPurposeSchema, KnowledgeProvenanceSchema, KnowledgeRelationTypeSchema, KnowledgeReleaseStateSchema,
  KnowledgeReviewDecisionSchema, KnowledgeStageSchema, KnowledgeStrengthSchema,
  type KnowledgeApplicability, type KnowledgeCondition, type KnowledgeEntityContent, type KnowledgeNeedPlan,
  type KnowledgePolicy, type KnowledgeTaskFacts,
} from '@mina/contracts/modules/knowledge'

const id = () => text('id').primaryKey()
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
const revision = () => integer('revision').notNull().default(1)
const archivedAt = () => timestamp('archived_at', { withTimezone: true })
const enumCheck = (name: string, column: AnyPgColumn, values: readonly string[]) => check(name, sql`${column} in (${sql.join(values.map(value => sql.raw(`'${value}'`)), sql`, `)})`)
const hashCheck = (name: string, column: AnyPgColumn) => check(name, sql`${column} ~ '^[a-f0-9]{64}$'`)
const positive = (name: string, column: AnyPgColumn) => check(name, sql`${column} > 0`)
const versionFields = () => ({ id: id(), version: integer('version').notNull(), contentHash: text('content_hash').notNull(), createdAt: createdAt() })

export const knowledgeBases = pgTable('knowledge_bases', {
  id: id(), key: text('key').notNull().unique(), headVersionId: text('head_version_id'), revision: revision(),
  archivedAt: archivedAt(), createdBy: text('created_by').notNull(), createdAt: createdAt(),
}, (t): PgTableExtraConfigValue[] => [
  positive('knowledge_bases_revision_check', t.revision),
  foreignKey({ name: 'knowledge_bases_head_fk', columns: [t.headVersionId, t.id], foreignColumns: [knowledgeBaseVersions.id, knowledgeBaseVersions.baseId] }),
])
export const knowledgeBaseVersions = pgTable('knowledge_base_versions', {
  ...versionFields(), baseId: text('base_id').notNull().references(() => knowledgeBases.id),
  name: text('name').notNull(), description: text('description').notNull(), routingSummary: text('routing_summary').notNull(),
  enabledStages: text('enabled_stages').array().notNull(), configJson: jsonb('config_json').notNull().default({}),
}, t => [unique().on(t.baseId, t.version), unique().on(t.id, t.baseId), positive('knowledge_base_version_check', t.version), hashCheck('knowledge_base_hash_check', t.contentHash),
  check('knowledge_base_stages_check', sql`cardinality(${t.enabledStages}) between 1 and 3 and ${t.enabledStages} <@ ARRAY['storyboard','image_prompt','video_prompt']::text[]`),
])
export const knowledgeDocuments = pgTable('knowledge_documents', {
  id: id(), baseId: text('base_id').notNull().references(() => knowledgeBases.id), title: text('title').notNull(),
  headVersionId: text('head_version_id'), revision: revision(), archivedAt: archivedAt(), createdAt: createdAt(),
}, (t): PgTableExtraConfigValue[] => [foreignKey({ name: 'knowledge_documents_head_fk', columns: [t.headVersionId, t.id], foreignColumns: [knowledgeDocumentVersions.id, knowledgeDocumentVersions.documentId] })])
export const knowledgeDocumentVersions = pgTable('knowledge_document_versions', {
  id: id(), documentId: text('document_id').notNull().references(() => knowledgeDocuments.id), version: integer('version').notNull(),
  title: text('title').notNull().default(''),
  objectKey: text('object_key').notNull(), originalHash: text('original_hash').notNull(),
  extractedText: text('extracted_text').notNull(), textHash: text('text_hash').notNull(), parserVersion: text('parser_version').notNull(),
  sourceMetadata: jsonb('source_metadata').notNull(), createdAt: createdAt(),
}, t => [unique().on(t.documentId, t.version), unique().on(t.id, t.documentId), index('knowledge_document_objects_idx').on(t.objectKey),
  index('knowledge_document_original_hash_idx').on(t.originalHash, t.documentId, t.version.desc()),
  hashCheck('knowledge_document_original_hash_check', t.originalHash), hashCheck('knowledge_document_text_hash_check', t.textHash), positive('knowledge_document_version_check', t.version)])
export const knowledgeSourceSpans = pgTable('knowledge_source_spans', {
  id: id(), documentVersionId: text('document_version_id').notNull().references(() => knowledgeDocumentVersions.id), ordinal: integer('ordinal').notNull(),
  headingPath: text('heading_path').array().notNull(), charStart: integer('char_start').notNull(), charEnd: integer('char_end').notNull(),
  pageStart: integer('page_start'), pageEnd: integer('page_end'), quote: text('quote').notNull(), quoteHash: text('quote_hash').notNull(),
}, t => [unique().on(t.documentVersionId, t.ordinal),
  check('knowledge_span_offsets_check', sql`${t.ordinal} >= 0 and ${t.charStart} >= 0 and ${t.charEnd} > ${t.charStart} and char_length(${t.quote}) = ${t.charEnd} - ${t.charStart}`),
  check('knowledge_span_pages_check', sql`(${t.pageStart} is null and ${t.pageEnd} is null) or (${t.pageStart} is not null and ${t.pageEnd} is not null and ${t.pageStart} > 0 and ${t.pageEnd} >= ${t.pageStart})`),
  hashCheck('knowledge_span_hash_check', t.quoteHash)])
export const knowledgeEntities = pgTable('knowledge_entities', {
  id: id(), primaryBaseId: text('primary_base_id').notNull().references(() => knowledgeBases.id),
  kind: text('kind').$type<typeof KnowledgeEntityKindSchema.options[number]>().notNull(),
  headVersionId: text('head_version_id'), revision: revision(), archivedAt: archivedAt(),
  mergedIntoId: text('merged_into_id').references((): AnyPgColumn => knowledgeEntities.id), createdAt: createdAt(),
}, (t): PgTableExtraConfigValue[] => [
  index('knowledge_entities_base_idx').on(t.primaryBaseId, t.archivedAt, t.id), enumCheck('knowledge_entity_kind_check', t.kind, KnowledgeEntityKindSchema.options),
  positive('knowledge_entity_revision_check', t.revision), check('knowledge_entity_merge_check', sql`${t.mergedIntoId} is null or ${t.mergedIntoId} <> ${t.id}`),
  foreignKey({ name: 'knowledge_entities_head_fk', columns: [t.headVersionId, t.id], foreignColumns: [knowledgeEntityVersions.id, knowledgeEntityVersions.entityId] }),
])
export const knowledgeEntityVersions = pgTable('knowledge_entity_versions', {
  ...versionFields(), entityId: text('entity_id').notNull().references(() => knowledgeEntities.id),
  title: text('title').notNull(), aliases: text('aliases').array().notNull(), summary: text('summary').notNull(),
  contentJson: jsonb('content_json').$type<KnowledgeEntityContent['content']>().notNull(),
  applicabilityJson: jsonb('applicability_json').$type<KnowledgeApplicability>().notNull(),
  strength: text('strength').$type<KnowledgeEntityContent['strength']>().notNull(), provenanceKind: text('provenance_kind').$type<KnowledgeEntityContent['provenanceKind']>().notNull(),
  extractorConfidence: doublePrecision('extractor_confidence'), validationMetadata: jsonb('validation_metadata').$type<KnowledgeEntityContent['validation']>().notNull(),
}, t => [unique().on(t.entityId, t.version), unique().on(t.id, t.entityId), index('knowledge_entity_versions_history_idx').on(t.entityId, t.version.desc()),
  positive('knowledge_entity_version_check', t.version), hashCheck('knowledge_entity_hash_check', t.contentHash),
  enumCheck('knowledge_entity_strength_check', t.strength, KnowledgeStrengthSchema.options), enumCheck('knowledge_entity_provenance_check', t.provenanceKind, KnowledgeProvenanceSchema.options),
  check('knowledge_entity_confidence_check', sql`${t.extractorConfidence} between 0 and 1`)])
export const knowledgeProjections = pgTable('knowledge_projections', {
  id: id(), entityVersionId: text('entity_version_id').notNull().references(() => knowledgeEntityVersions.id),
  stage: text('stage').$type<typeof KnowledgeStageSchema.options[number]>().notNull(), slot: text('slot').notNull(), text: text('text').notNull(),
  applicabilityJson: jsonb('applicability_json').$type<KnowledgeCondition | null>(), contentHash: text('content_hash').notNull(), tokenEstimate: integer('token_estimate').notNull(),
}, t => [unique().on(t.entityVersionId, t.stage, t.slot), unique().on(t.id, t.entityVersionId), unique('knowledge_projection_stage_slot_key').on(t.id, t.entityVersionId, t.stage, t.slot),
  enumCheck('knowledge_projection_stage_check', t.stage, KnowledgeStageSchema.options), positive('knowledge_projection_tokens_check', t.tokenEstimate), hashCheck('knowledge_projection_hash_check', t.contentHash),
  check('knowledge_projection_static_check', sql`${t.stage} <> 'image_prompt' or ${t.slot} <> 'sound'`)])
export const knowledgeEntitySources = pgTable('knowledge_entity_sources', {
  entityVersionId: text('entity_version_id').notNull().references(() => knowledgeEntityVersions.id),
  spanId: text('span_id').notNull().references(() => knowledgeSourceSpans.id), role: text('role').notNull(),
}, t => [primaryKey({ columns: [t.entityVersionId, t.spanId, t.role] }), enumCheck('knowledge_entity_source_role_check', t.role, ['support', 'counterexample', 'supplement'])])
export const knowledgeRelations = pgTable('knowledge_relations', {
  id: id(), type: text('type').$type<typeof KnowledgeRelationTypeSchema.options[number]>().notNull(),
  fromEntityId: text('from_entity_id').notNull().references(() => knowledgeEntities.id), toEntityId: text('to_entity_id').notNull().references(() => knowledgeEntities.id),
  headVersionId: text('head_version_id'), revision: revision(), archivedAt: archivedAt(), createdAt: createdAt(),
}, (t): PgTableExtraConfigValue[] => [
  index('knowledge_relations_from_idx').on(t.fromEntityId, t.type), index('knowledge_relations_to_idx').on(t.toEntityId, t.type),
  unique('knowledge_relations_endpoints_key').on(t.id, t.fromEntityId, t.toEntityId),
  enumCheck('knowledge_relation_type_check', t.type, KnowledgeRelationTypeSchema.options),
  check('knowledge_relation_endpoints_check', sql`${t.fromEntityId} <> ${t.toEntityId} and (${t.type} <> 'conflicts_with' or ${t.fromEntityId} < ${t.toEntityId})`),
  foreignKey({ name: 'knowledge_relations_head_fk', columns: [t.headVersionId, t.id], foreignColumns: [knowledgeRelationVersions.id, knowledgeRelationVersions.relationId] }),
])
export const knowledgeRelationVersions = pgTable('knowledge_relation_versions', {
  ...versionFields(), relationId: text('relation_id').notNull(), fromEntityId: text('from_entity_id').notNull(), toEntityId: text('to_entity_id').notNull(),
  fromVersionId: text('from_version_id').notNull(), toVersionId: text('to_version_id').notNull(),
  conditionJson: jsonb('condition_json').$type<KnowledgeCondition | null>(), conditionHash: text('condition_hash').notNull(),
  rationale: text('rationale').notNull(), origin: text('origin').$type<'documented' | 'inferred' | 'curator_assertion'>().notNull(), extractorConfidence: doublePrecision('extractor_confidence'),
}, t => [unique().on(t.relationId, t.version), unique().on(t.id, t.relationId),
  foreignKey({ name: 'knowledge_relation_identity_fk', columns: [t.relationId, t.fromEntityId, t.toEntityId], foreignColumns: [knowledgeRelations.id, knowledgeRelations.fromEntityId, knowledgeRelations.toEntityId] }),
  foreignKey({ name: 'knowledge_relation_from_version_fk', columns: [t.fromVersionId, t.fromEntityId], foreignColumns: [knowledgeEntityVersions.id, knowledgeEntityVersions.entityId] }),
  foreignKey({ name: 'knowledge_relation_to_version_fk', columns: [t.toVersionId, t.toEntityId], foreignColumns: [knowledgeEntityVersions.id, knowledgeEntityVersions.entityId] }),
  index('knowledge_relation_versions_from_idx').on(t.fromVersionId), index('knowledge_relation_versions_to_idx').on(t.toVersionId),
  positive('knowledge_relation_version_check', t.version), hashCheck('knowledge_relation_hash_check', t.contentHash), hashCheck('knowledge_relation_condition_hash_check', t.conditionHash),
  enumCheck('knowledge_relation_origin_check', t.origin, ['documented', 'inferred', 'curator_assertion']), check('knowledge_relation_confidence_check', sql`${t.extractorConfidence} between 0 and 1`)])
export const knowledgeRelationEvidence = pgTable('knowledge_relation_evidence', {
  relationVersionId: text('relation_version_id').notNull().references(() => knowledgeRelationVersions.id),
  spanId: text('span_id').notNull().references(() => knowledgeSourceSpans.id), evidenceKind: text('evidence_kind').notNull(), note: text('note').notNull(),
}, t => [primaryKey({ columns: [t.relationVersionId, t.spanId] }), enumCheck('knowledge_relation_evidence_kind_check', t.evidenceKind, ['support', 'inference'])])
export const knowledgeReviewEvents = pgTable('knowledge_review_events', {
  id: id(), entityVersionId: text('entity_version_id').references(() => knowledgeEntityVersions.id), relationVersionId: text('relation_version_id').references(() => knowledgeRelationVersions.id),
  decision: text('decision').$type<typeof KnowledgeReviewDecisionSchema.options[number]>().notNull(), reviewerId: text('reviewer_id').notNull(), reason: text('reason').notNull(), createdAt: createdAt(),
}, t => [check('knowledge_review_target_check', sql`num_nonnulls(${t.entityVersionId}, ${t.relationVersionId}) = 1`), enumCheck('knowledge_review_decision_check', t.decision, KnowledgeReviewDecisionSchema.options),
  check('knowledge_review_reason_check', sql`length(trim(${t.reason})) > 0`), index('knowledge_reviews_entity_idx').on(t.entityVersionId, t.createdAt, t.id), index('knowledge_reviews_relation_idx').on(t.relationVersionId, t.createdAt, t.id)])
export const knowledgeAuditEvents = pgTable('knowledge_audit_events', {
  id: id(), actorId: text('actor_id').notNull(), action: text('action').notNull(), targetType: text('target_type').notNull(), targetId: text('target_id').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
  beforeHash: text('before_hash'), afterHash: text('after_hash'), requestId: text('request_id').notNull(), createdAt: createdAt(),
}, t => [index('knowledge_audit_target_idx').on(t.targetType, t.targetId, t.createdAt), index('knowledge_audit_time_idx').on(t.createdAt, t.id)])
export const knowledgeGraphState = pgTable('knowledge_graph_state', {
  namespace: text('namespace').primaryKey(), revision: integer('revision').notNull().default(0),
}, t => [check('knowledge_graph_namespace_check', sql`${t.namespace} = 'platform' and ${t.revision} >= 0`)])
export const knowledgeGraphViews = pgTable('knowledge_graph_views', {
  id: id(), adminId: text('admin_id').notNull(), name: text('name').notNull(), filterJson: jsonb('filter_json').notNull(),
  pinnedPositions: jsonb('pinned_positions').notNull(), collapsedIds: text('collapsed_ids').array().notNull(), viewport: jsonb('viewport').notNull(), revision: revision(),
}, t => [unique().on(t.adminId, t.name)])

export const knowledgePlatformBindings = pgTable('knowledge_platform_bindings', {
  id: id(), label: text('label').notNull(), headVersionId: text('head_version_id'), retiredAt: timestamp('retired_at', { withTimezone: true }), revision: revision(),
}, (t): PgTableExtraConfigValue[] => [foreignKey({ name: 'knowledge_bindings_head_fk', columns: [t.headVersionId, t.id], foreignColumns: [knowledgePlatformBindingVersions.id, knowledgePlatformBindingVersions.bindingId] })])
export const knowledgePlatformBindingVersions = pgTable('knowledge_platform_binding_versions', {
  id: id(), bindingId: text('binding_id').notNull().references(() => knowledgePlatformBindings.id), encryptedSecret: jsonb('encrypted_secret').notNull(),
  encryptionKeyVersion: text('encryption_key_version').notNull(), endpointConfig: jsonb('endpoint_config').notNull(), createdAt: createdAt(), revokedAt: timestamp('revoked_at', { withTimezone: true }),
}, t => [unique().on(t.id, t.bindingId)])
export const knowledgeModelProfiles = pgTable('knowledge_model_profiles', {
  id: id(), purpose: text('purpose').$type<typeof KnowledgeModelPurposeSchema.options[number]>().notNull(), headVersionId: text('head_version_id'), revision: revision(), retiredAt: timestamp('retired_at', { withTimezone: true }),
}, (t): PgTableExtraConfigValue[] => [enumCheck('knowledge_profile_purpose_check', t.purpose, KnowledgeModelPurposeSchema.options),
  foreignKey({ name: 'knowledge_profiles_head_fk', columns: [t.headVersionId, t.id], foreignColumns: [knowledgeModelProfileVersions.id, knowledgeModelProfileVersions.profileId] })])
export const knowledgeModelProfileVersions = pgTable('knowledge_model_profile_versions', {
  id: id(), profileId: text('profile_id').notNull().references(() => knowledgeModelProfiles.id), provider: text('provider').notNull(), model: text('model').notNull(),
  dimensions: integer('dimensions'), distance: text('distance'), endpointPolicyId: text('endpoint_policy_id').notNull(),
  encryptedBindingVersionId: text('encrypted_binding_version_id').notNull().references(() => knowledgePlatformBindingVersions.id), parameters: jsonb('parameters').notNull(), configHash: text('config_hash').notNull(), createdAt: createdAt(),
}, t => [unique().on(t.id, t.profileId), hashCheck('knowledge_profile_hash_check', t.configHash), check('knowledge_profile_dimensions_check', sql`${t.dimensions} between 1 and 16000`), check('knowledge_profile_distance_check', sql`${t.distance} = 'cosine'`)])
export const knowledgeEmbeddingSpaces = pgTable('knowledge_embedding_spaces', {
  id: id(), fingerprint: text('fingerprint').notNull().unique(), provider: text('provider').notNull(), modelRevision: text('model_revision').notNull(),
  dimensions: integer('dimensions').notNull(), distance: text('distance').notNull(), normalization: text('normalization').notNull(), inputFormatVersion: text('input_format_version').notNull(),
}, t => [unique().on(t.id, t.dimensions), hashCheck('knowledge_space_hash_check', t.fingerprint), check('knowledge_space_dimensions_check', sql`${t.dimensions} between 1 and 16000`), check('knowledge_space_distance_check', sql`${t.distance} = 'cosine'`)])
const knowledgeVector = customType<{ data: number[]; driverData: string }>({
  dataType: () => 'vector', toDriver: value => JSON.stringify(value), fromDriver: value => JSON.parse(value) as number[],
})
export const knowledgeEmbeddings = pgTable('knowledge_embeddings', {
  id: id(), spaceId: text('space_id').notNull(), dimensions: integer('dimensions').notNull(), inputHash: text('input_hash').notNull(), vector: knowledgeVector('vector').notNull(), createdAt: createdAt(),
}, t => [unique().on(t.spaceId, t.inputHash), unique().on(t.id, t.spaceId),
  foreignKey({ name: 'knowledge_embedding_space_dimensions_fk', columns: [t.spaceId, t.dimensions], foreignColumns: [knowledgeEmbeddingSpaces.id, knowledgeEmbeddingSpaces.dimensions] }),
  check('knowledge_embedding_dimensions_check', sql`vector_dims(${t.vector}) = ${t.dimensions}`), check('knowledge_embedding_nonzero_check', sql`(${t.vector} <#> ${t.vector}) < 0`), hashCheck('knowledge_embedding_hash_check', t.inputHash)])
export const knowledgePolicyVersions = pgTable('knowledge_policy_versions', {
  id: id(), version: integer('version').notNull().unique(), routingJson: jsonb('routing_json').$type<KnowledgePolicy['routing']>().notNull(), rankingJson: jsonb('ranking_json').$type<KnowledgePolicy['ranking']>().notNull(),
  budgetsJson: jsonb('budgets_json').$type<KnowledgePolicy['budgets']>().notNull(), sourcePolicyJson: jsonb('source_policy_json').$type<KnowledgePolicy['sourcePolicy']>().notNull(),
  evaluatorVersion: integer('evaluator_version').notNull(), configHash: text('config_hash').notNull(), createdAt: createdAt(),
}, t => [positive('knowledge_policy_version_check', t.version), hashCheck('knowledge_policy_hash_check', t.configHash)])
export const knowledgeRuntimeSettings = pgTable('knowledge_runtime_settings', {
  singletonKey: text('singleton_key').primaryKey(), enabled: boolean('enabled').notNull().default(false), enabledStages: text('enabled_stages').array().notNull().default(sql`ARRAY[]::text[]`),
  rolloutJson: jsonb('rollout_json').notNull().default({ adminOnly: true, percentage: 0 }), revision: revision(), updatedBy: text('updated_by'),
}, t => [check('knowledge_runtime_singleton_check', sql`${t.singletonKey} = 'platform'`)])
export const knowledgeRetrievalModelSettings = pgTable('knowledge_retrieval_model_settings', {
  singletonKey: text('singleton_key').primaryKey(), planning: text('planning').notNull().default('platform'), reranking: text('reranking').notNull().default('platform'),
  revision: revision(), updatedBy: text('updated_by'),
}, t => [check('knowledge_retrieval_settings_singleton_check', sql`${t.singletonKey} = 'platform'`),
  enumCheck('knowledge_retrieval_planning_source_check', t.planning, ['platform', 'user']), enumCheck('knowledge_retrieval_reranking_source_check', t.reranking, ['platform', 'user'])])
export const knowledgeReleases = pgTable('knowledge_releases', {
  id: id(), sequence: integer('sequence').notNull().unique(), parentId: text('parent_id').references((): AnyPgColumn => knowledgeReleases.id),
  status: text('status').$type<typeof KnowledgeReleaseStateSchema.options[number]>().notNull().default('draft'), revision: revision(), manifestHash: text('manifest_hash').notNull(),
  manifestJson: jsonb('manifest_json'), policyVersionId: text('policy_version_id').notNull().references(() => knowledgePolicyVersions.id), createdBy: text('created_by').notNull(), createdAt: createdAt(),
  firstActivatedAt: timestamp('first_activated_at', { withTimezone: true }), revokedAt: timestamp('revoked_at', { withTimezone: true }),
}, t => [enumCheck('knowledge_release_status_check', t.status, KnowledgeReleaseStateSchema.options), hashCheck('knowledge_release_manifest_hash_check', t.manifestHash), unique().on(t.id, t.policyVersionId)])
export const knowledgeReleaseBases = pgTable('knowledge_release_bases', {
  releaseId: text('release_id').notNull().references(() => knowledgeReleases.id), baseId: text('base_id').notNull(), baseVersionId: text('base_version_id').notNull(),
}, t => [primaryKey({ columns: [t.releaseId, t.baseId] }), foreignKey({ name: 'knowledge_release_base_version_fk', columns: [t.baseVersionId, t.baseId], foreignColumns: [knowledgeBaseVersions.id, knowledgeBaseVersions.baseId] }), index('knowledge_release_bases_version_idx').on(t.baseVersionId)])
export const knowledgeReleaseEntities = pgTable('knowledge_release_entities', {
  releaseId: text('release_id').notNull().references(() => knowledgeReleases.id), entityId: text('entity_id').notNull(), entityVersionId: text('entity_version_id').notNull(),
}, t => [primaryKey({ columns: [t.releaseId, t.entityId] }), unique().on(t.releaseId, t.entityVersionId), foreignKey({ name: 'knowledge_release_entity_version_fk', columns: [t.entityVersionId, t.entityId], foreignColumns: [knowledgeEntityVersions.id, knowledgeEntityVersions.entityId] }), index('knowledge_release_entities_version_idx').on(t.entityVersionId)])
export const knowledgeReleaseRelations = pgTable('knowledge_release_relations', {
  releaseId: text('release_id').notNull().references(() => knowledgeReleases.id), relationId: text('relation_id').notNull(), relationVersionId: text('relation_version_id').notNull(),
}, t => [primaryKey({ columns: [t.releaseId, t.relationId] }), foreignKey({ name: 'knowledge_release_relation_version_fk', columns: [t.relationVersionId, t.relationId], foreignColumns: [knowledgeRelationVersions.id, knowledgeRelationVersions.relationId] }), index('knowledge_release_relations_version_idx').on(t.relationVersionId)])
export const knowledgeIndexBuilds = pgTable('knowledge_index_builds', {
  id: id(), releaseId: text('release_id').notNull().references(() => knowledgeReleases.id), status: text('status').$type<typeof KnowledgeBuildStateSchema.options[number]>().notNull().default('queued'),
  embeddingProfileVersionId: text('embedding_profile_version_id').references(() => knowledgeModelProfileVersions.id), embeddingSpaceId: text('embedding_space_id').references(() => knowledgeEmbeddingSpaces.id),
  projectionVersion: text('projection_version').notNull(), tokenizerVersion: text('tokenizer_version').notNull(), buildSpecHash: text('build_spec_hash').notNull(), manifestHash: text('manifest_hash').notNull(),
  counts: jsonb('counts').notNull().default({}), reportJson: jsonb('report_json'), reportHash: text('report_hash'), createdAt: createdAt(),
}, t => [unique().on(t.id, t.releaseId), unique().on(t.id, t.embeddingSpaceId), enumCheck('knowledge_build_status_check', t.status, KnowledgeBuildStateSchema.options),
  hashCheck('knowledge_build_spec_hash_check', t.buildSpecHash), hashCheck('knowledge_build_manifest_hash_check', t.manifestHash), hashCheck('knowledge_build_report_hash_check', t.reportHash),
  check('knowledge_build_embedding_check', sql`(${t.embeddingProfileVersionId} is null) = (${t.embeddingSpaceId} is null)`), index('knowledge_build_release_idx').on(t.releaseId)])
export const knowledgeSearchUnits = pgTable('knowledge_search_units', {
  id: id(), buildId: text('build_id').notNull(), releaseId: text('release_id').notNull(), entityVersionId: text('entity_version_id').notNull(), projectionId: text('projection_id').notNull(),
  stage: text('stage').notNull(), slot: text('slot').notNull(), searchText: text('search_text').notNull(), tokens: text('tokens').array().notNull(),
  embeddingId: text('embedding_id'), embeddingSpaceId: text('embedding_space_id'), contentHash: text('content_hash').notNull(),
}, t => [unique().on(t.buildId, t.projectionId), index('knowledge_search_stage_idx').on(t.buildId, t.stage, t.entityVersionId), index('knowledge_search_tokens_idx').using('gin', t.tokens),
  foreignKey({ name: 'knowledge_search_build_release_fk', columns: [t.buildId, t.releaseId], foreignColumns: [knowledgeIndexBuilds.id, knowledgeIndexBuilds.releaseId] }),
  foreignKey({ name: 'knowledge_search_member_fk', columns: [t.releaseId, t.entityVersionId], foreignColumns: [knowledgeReleaseEntities.releaseId, knowledgeReleaseEntities.entityVersionId] }),
  foreignKey({ name: 'knowledge_search_projection_fk', columns: [t.projectionId, t.entityVersionId, t.stage, t.slot], foreignColumns: [knowledgeProjections.id, knowledgeProjections.entityVersionId, knowledgeProjections.stage, knowledgeProjections.slot] }),
  foreignKey({ name: 'knowledge_search_build_space_fk', columns: [t.buildId, t.embeddingSpaceId], foreignColumns: [knowledgeIndexBuilds.id, knowledgeIndexBuilds.embeddingSpaceId] }),
  foreignKey({ name: 'knowledge_search_embedding_space_fk', columns: [t.embeddingId, t.embeddingSpaceId], foreignColumns: [knowledgeEmbeddings.id, knowledgeEmbeddings.spaceId] }),
  check('knowledge_search_embedding_check', sql`(${t.embeddingId} is null) = (${t.embeddingSpaceId} is null)`), enumCheck('knowledge_search_stage_check', t.stage, KnowledgeStageSchema.options), hashCheck('knowledge_search_hash_check', t.contentHash)])
export const knowledgeActiveRelease = pgTable('knowledge_active_release', {
  singletonKey: text('singleton_key').primaryKey(), releaseId: text('release_id').references(() => knowledgeReleases.id), buildId: text('build_id'), revision: integer('revision').notNull().default(0),
  activatedBy: text('activated_by'), activatedAt: timestamp('activated_at', { withTimezone: true }),
}, t => [check('knowledge_active_singleton_check', sql`${t.singletonKey} = 'platform' and ${t.revision} >= 0 and ((${t.releaseId} is null) = (${t.buildId} is null))`),
  foreignKey({ name: 'knowledge_active_build_release_fk', columns: [t.buildId, t.releaseId], foreignColumns: [knowledgeIndexBuilds.id, knowledgeIndexBuilds.releaseId] })])
export const knowledgeReleaseEvents = pgTable('knowledge_release_events', {
  id: id(), releaseId: text('release_id').notNull().references(() => knowledgeReleases.id), action: text('action').notNull(), expectedPointerRevision: integer('expected_pointer_revision').notNull(),
  operatorId: text('operator_id').notNull(), reason: text('reason').notNull(), reportHash: text('report_hash'), requestId: text('request_id').notNull().unique(), createdAt: createdAt(),
}, t => [enumCheck('knowledge_release_event_action_check', t.action, ['activate', 'rollback', 'revoke', 'retire']), index('knowledge_release_events_release_idx').on(t.releaseId, t.createdAt)])

export const knowledgeJobs = pgTable('knowledge_jobs', {
  id: id(), kind: text('kind').$type<typeof KnowledgeJobKindSchema.options[number]>().notNull(), targetId: text('target_id').notNull(), inputSnapshot: jsonb('input_snapshot').notNull(),
  idempotencyKey: text('idempotency_key').notNull().unique(), state: text('state').$type<typeof KnowledgeJobStateSchema.options[number]>().notNull().default('queued'), attempt: integer('attempt').notNull().default(0),
  availableAt: timestamp('available_at', { withTimezone: true }).notNull().defaultNow(), leaseOwner: text('lease_owner'), leaseToken: text('lease_token'), leaseUntil: timestamp('lease_until', { withTimezone: true }),
  heartbeatAt: timestamp('heartbeat_at', { withTimezone: true }), cancelRequestedAt: timestamp('cancel_requested_at', { withTimezone: true }), errorCode: text('error_code'), createdAt: createdAt(),
}, t => [enumCheck('knowledge_job_kind_check', t.kind, KnowledgeJobKindSchema.options), enumCheck('knowledge_job_state_check', t.state, KnowledgeJobStateSchema.options),
  index('knowledge_jobs_target_idx').on(t.kind, t.targetId, t.createdAt.desc()), index('knowledge_jobs_claim_idx').on(t.state, t.availableAt, t.createdAt), index('knowledge_jobs_lease_idx').on(t.state, t.leaseUntil),
  check('knowledge_job_lease_check', sql`(${t.state} = 'running' and num_nonnulls(${t.leaseOwner}, ${t.leaseToken}, ${t.leaseUntil}) = 3) or (${t.state} <> 'running' and num_nonnulls(${t.leaseOwner}, ${t.leaseToken}, ${t.leaseUntil}) = 0)`)])
export const knowledgeJobItems = pgTable('knowledge_job_items', {
  id: id(), jobId: text('job_id').notNull().references(() => knowledgeJobs.id), itemKey: text('item_key').notNull(), inputHash: text('input_hash').notNull(),
  state: text('state').$type<typeof KnowledgeJobStateSchema.options[number]>().notNull().default('queued'), attempt: integer('attempt').notNull().default(0), resultRef: text('result_ref'), errorCode: text('error_code'),
  callGeneration: integer('call_generation').notNull().default(0),
}, t => [unique().on(t.jobId, t.itemKey), enumCheck('knowledge_job_item_state_check', t.state, KnowledgeJobStateSchema.options), hashCheck('knowledge_job_item_hash_check', t.inputHash), check('knowledge_job_item_generation_check', sql`${t.callGeneration} >= 0`)])
export const knowledgeJobEvents = pgTable('knowledge_job_events', {
  id: id(), jobId: text('job_id').notNull().references(() => knowledgeJobs.id), sequence: integer('sequence').notNull(), type: text('type').notNull(), publicSummary: jsonb('public_summary').notNull(), createdAt: createdAt(),
}, t => [unique().on(t.jobId, t.sequence)])
export const knowledgeImports = pgTable('knowledge_imports', {
  id: id(), documentVersionId: text('document_version_id').notNull().references(() => knowledgeDocumentVersions.id), jobId: text('job_id').notNull().references(() => knowledgeJobs.id),
  extractionProfileVersionId: text('extraction_profile_version_id').references(() => knowledgeModelProfileVersions.id), state: text('state').notNull(), candidateBatch: integer('candidate_batch').notNull(), createdBy: text('created_by').notNull(), createdAt: createdAt(),
  reportJson: jsonb('report_json').notNull().default({}),
}, t => [unique().on(t.documentVersionId, t.candidateBatch), unique('knowledge_import_job_unique').on(t.jobId), positive('knowledge_import_batch_check', t.candidateBatch), enumCheck('knowledge_import_state_check', t.state, ['parsing', 'extracting', 'reviewing', 'completed', 'failed', 'canceled'])])
export const knowledgeCandidateRestructures = pgTable('knowledge_candidate_restructures', {
  id: id(), importId: text('import_id').notNull().references(() => knowledgeImports.id), kind: text('kind').notNull(),
  sourceCandidateIds: text('source_candidate_ids').array().notNull(), outputCandidateIds: text('output_candidate_ids').array().notNull(),
  requestHash: text('request_hash').notNull(), previewHash: text('preview_hash').notNull(), snapshotJson: jsonb('snapshot_json').notNull(), createdBy: text('created_by').notNull(), createdAt: createdAt(),
}, t => [unique().on(t.id, t.importId), enumCheck('knowledge_restructure_kind_check', t.kind, ['split', 'merge']),
  hashCheck('knowledge_restructure_request_hash_check', t.requestHash), hashCheck('knowledge_restructure_preview_hash_check', t.previewHash),
  check('knowledge_restructure_size_check', sql`(${t.kind} = 'split' and cardinality(${t.sourceCandidateIds}) = 1 and cardinality(${t.outputCandidateIds}) between 2 and 10) or (${t.kind} = 'merge' and cardinality(${t.sourceCandidateIds}) between 2 and 20 and cardinality(${t.outputCandidateIds}) = 1)`),
])
export const knowledgeImportCandidates = pgTable('knowledge_import_candidates', {
  id: id(), importId: text('import_id').notNull().references(() => knowledgeImports.id), kind: text('kind').notNull(), temporaryKey: text('temporary_key').notNull(),
  primaryBaseId: text('primary_base_id').references(() => knowledgeBases.id),
  createdByRestructureId: text('created_by_restructure_id'), supersededByRestructureId: text('superseded_by_restructure_id'),
  proposedEntityId: text('proposed_entity_id').references(() => knowledgeEntities.id), payloadJson: jsonb('payload_json').notNull(), sourceSpanIds: text('source_span_ids').array().notNull(),
  decision: text('decision').notNull().default('pending'), materializedEntityVersionId: text('materialized_entity_version_id').references(() => knowledgeEntityVersions.id),
  materializedRelationVersionId: text('materialized_relation_version_id').references(() => knowledgeRelationVersions.id), revision: revision(),
}, t => [unique().on(t.importId, t.temporaryKey), enumCheck('knowledge_candidate_kind_check', t.kind, ['entity', 'relation']), enumCheck('knowledge_candidate_decision_check', t.decision, ['pending', 'accepted', 'rejected', 'changes_requested']),
  foreignKey({ name: 'knowledge_candidate_created_by_restructure_fk', columns: [t.createdByRestructureId, t.importId], foreignColumns: [knowledgeCandidateRestructures.id, knowledgeCandidateRestructures.importId] }),
  foreignKey({ name: 'knowledge_candidate_superseded_by_restructure_fk', columns: [t.supersededByRestructureId, t.importId], foreignColumns: [knowledgeCandidateRestructures.id, knowledgeCandidateRestructures.importId] }),
  check('knowledge_candidate_superseded_check', sql`${t.supersededByRestructureId} is null or (${t.decision} = 'rejected' and ${t.kind} = 'entity')`),
  index('knowledge_candidates_review_idx').on(t.importId, t.decision, t.kind, t.id), positive('knowledge_candidate_revision_check', t.revision),
  check('knowledge_candidate_materialization_check', sql`(${t.kind} = 'entity' and ${t.materializedRelationVersionId} is null) or (${t.kind} = 'relation' and ${t.materializedEntityVersionId} is null)`)])

export const knowledgeEvaluationCases = pgTable('knowledge_evaluation_cases', {
  id: id(), headVersionId: text('head_version_id'), revision: revision(), archivedAt: archivedAt(),
}, (t): PgTableExtraConfigValue[] => [foreignKey({ name: 'knowledge_evaluation_case_head_fk', columns: [t.headVersionId, t.id], foreignColumns: [knowledgeEvaluationCaseVersions.id, knowledgeEvaluationCaseVersions.caseId] })])
export const knowledgeEvaluationCaseVersions = pgTable('knowledge_evaluation_case_versions', {
  ...versionFields(), caseId: text('case_id').notNull().references(() => knowledgeEvaluationCases.id), title: text('title').notNull(), inputFacts: jsonb('input_facts').$type<KnowledgeTaskFacts>().notNull(),
  expectedInclude: text('expected_include').array().notNull(), expectedExclude: text('expected_exclude').array().notNull(), invariants: text('invariants').array().notNull(), tags: text('tags').array().notNull(),
}, t => [unique().on(t.caseId, t.version), unique().on(t.id, t.caseId), hashCheck('knowledge_eval_case_hash_check', t.contentHash)])
export const knowledgeEvaluationRuns = pgTable('knowledge_evaluation_runs', {
  id: id(), releaseId: text('release_id').notNull().references(() => knowledgeReleases.id), buildId: text('build_id').notNull(), suiteHash: text('suite_hash').notNull(), kind: text('kind').notNull(),
  inputSnapshot: jsonb('input_snapshot').notNull(), modelConfigSnapshot: jsonb('model_config_snapshot').notNull(), state: text('state').notNull(), summary: jsonb('summary'),
  artifactRefs: text('artifact_refs').array().notNull(), createdBy: text('created_by').notNull(), createdAt: createdAt(),
}, t => [foreignKey({ name: 'knowledge_eval_build_release_fk', columns: [t.buildId, t.releaseId], foreignColumns: [knowledgeIndexBuilds.id, knowledgeIndexBuilds.releaseId] }),
  enumCheck('knowledge_eval_kind_check', t.kind, ['lab', 'retrieval', 'text_generation', 'media_review']), enumCheck('knowledge_eval_state_check', t.state, KnowledgeJobStateSchema.options)])
// The source is concrete, never resource_type/resource_id. User run deletion
// removes restricted facts, and cannot cascade back into platform content.
export const knowledgeRunBindings = pgTable('knowledge_run_bindings', {
  id: id(), assistantRunId: text('assistant_run_id').unique().references(() => chatAssistantRuns.id, { onDelete: 'cascade' }), labRunId: text('lab_run_id').unique().references(() => knowledgeEvaluationRuns.id),
  planningSource: text('planning_source').notNull().default('platform'), rerankingSource: text('reranking_source').notNull().default('platform'),
  planningProfileVersionId: text('planning_profile_version_id').references(() => knowledgeModelProfileVersions.id),
  rerankingProfileVersionId: text('reranking_profile_version_id').references(() => knowledgeModelProfileVersions.id),
  enabledStages: text('enabled_stages').array().notNull().default(sql`ARRAY['storyboard','image_prompt','video_prompt']::text[]`), releaseId: text('release_id'), buildId: text('build_id'), policyVersionId: text('policy_version_id'), decision: text('decision').notNull(), decisionReason: text('decision_reason'), createdAt: createdAt(),
}, t => [enumCheck('knowledge_binding_planning_source_check', t.planningSource, ['platform', 'user']), enumCheck('knowledge_binding_reranking_source_check', t.rerankingSource, ['platform', 'user']),
  check('knowledge_binding_user_model_check', sql`(${t.planningSource} <> 'user' or (${t.assistantRunId} is not null and ${t.planningProfileVersionId} is null)) and (${t.rerankingSource} <> 'user' or (${t.assistantRunId} is not null and ${t.rerankingProfileVersionId} is null))`),
  check('knowledge_binding_stages_check', sql`${t.enabledStages} <@ ARRAY['storyboard','image_prompt','video_prompt']::text[]`), check('knowledge_binding_source_check', sql`num_nonnulls(${t.assistantRunId}, ${t.labRunId}) = 1`), enumCheck('knowledge_binding_decision_check', t.decision, ['enabled', 'off', 'skipped']),
  check('knowledge_binding_version_check', sql`(${t.decision} = 'enabled' and num_nonnulls(${t.releaseId}, ${t.buildId}, ${t.policyVersionId}) = 3) or (${t.decision} <> 'enabled' and num_nonnulls(${t.releaseId}, ${t.buildId}, ${t.policyVersionId}) = 0)`),
  foreignKey({ name: 'knowledge_binding_release_policy_fk', columns: [t.releaseId, t.policyVersionId], foreignColumns: [knowledgeReleases.id, knowledgeReleases.policyVersionId] }),
  foreignKey({ name: 'knowledge_binding_release_build_fk', columns: [t.buildId, t.releaseId], foreignColumns: [knowledgeIndexBuilds.id, knowledgeIndexBuilds.releaseId] })])
export const knowledgeRetrievals = pgTable('knowledge_retrievals', {
  id: id(), bindingId: text('binding_id').notNull().references(() => knowledgeRunBindings.id, { onDelete: 'cascade' }), targetKey: text('target_key').notNull(), stage: text('stage').notNull(), inputHash: text('input_hash').notNull(),
  attempt: integer('attempt').notNull(), state: text('state').notNull(), factsSnapshot: jsonb('facts_snapshot').$type<KnowledgeTaskFacts>().notNull(), needPlan: jsonb('need_plan').$type<KnowledgeNeedPlan>().notNull(),
  scenePlans: jsonb('scene_plans').$type<KnowledgeNeedPlan[]>().notNull().default([]),
  timingsJson: jsonb('timings_json').notNull(), degradedReason: text('degraded_reason'), createdAt: createdAt(),
}, t => [unique('knowledge_retrieval_target_key').on(t.bindingId, t.targetKey, t.inputHash, t.attempt), enumCheck('knowledge_retrieval_stage_check', t.stage, KnowledgeStageSchema.options),
  enumCheck('knowledge_retrieval_state_check', t.state, ['running', 'succeeded', 'degraded', 'failed']), hashCheck('knowledge_retrieval_input_hash_check', t.inputHash)])
export const knowledgeRetrievalItems = pgTable('knowledge_retrieval_items', {
  id: id(), retrievalId: text('retrieval_id').notNull().references(() => knowledgeRetrievals.id, { onDelete: 'cascade' }), entityVersionId: text('entity_version_id').notNull().references(() => knowledgeEntityVersions.id),
  projectionId: text('projection_id').notNull(), outcome: text('outcome').notNull(), reasonCode: text('reason_code').notNull(), scoreJson: jsonb('score_json').notNull(),
  parentItemId: text('parent_item_id'), scopeBinding: jsonb('scope_binding').notNull(),
}, (t): PgTableExtraConfigValue[] => [unique().on(t.id, t.retrievalId), index('knowledge_retrieval_items_retrieval_idx').on(t.retrievalId),
  foreignKey({ name: 'knowledge_retrieval_parent_fk', columns: [t.parentItemId, t.retrievalId], foreignColumns: [knowledgeRetrievalItems.id, knowledgeRetrievalItems.retrievalId] }),
  foreignKey({ name: 'knowledge_retrieval_projection_fk', columns: [t.projectionId, t.entityVersionId], foreignColumns: [knowledgeProjections.id, knowledgeProjections.entityVersionId] }),
  enumCheck('knowledge_retrieval_outcome_check', t.outcome, ['selected', 'excluded', 'dependency', 'conflict'])])
export const knowledgeContextSnapshots = pgTable('knowledge_context_snapshots', {
  id: id(), retrievalId: text('retrieval_id').notNull().unique().references(() => knowledgeRetrievals.id, { onDelete: 'cascade' }), contextText: text('context_text').notNull(), contextHash: text('context_hash').notNull(),
  tokenCount: integer('token_count').notNull(), policyHash: text('policy_hash').notNull(), serializerVersion: text('serializer_version').notNull(),
}, t => [hashCheck('knowledge_context_hash_check', t.contextHash), hashCheck('knowledge_context_policy_hash_check', t.policyHash), check('knowledge_context_tokens_check', sql`${t.tokenCount} >= 0`)])
export const knowledgePlatformCalls = pgTable('knowledge_platform_calls', {
  id: id(), jobId: text('job_id').references(() => knowledgeJobs.id), retrievalId: text('retrieval_id').references(() => knowledgeRetrievals.id, { onDelete: 'set null' }),
  purpose: text('purpose').notNull(), bindingVersionId: text('binding_version_id').notNull().references(() => knowledgePlatformBindingVersions.id), requestKey: text('request_key').notNull().unique(),
  providerRequestId: text('provider_request_id'), state: text('state').notNull(), inputTokens: integer('input_tokens'), outputTokens: integer('output_tokens'), costEstimate: numeric('cost_estimate'),
  usageSource: text('usage_source').notNull(), startedAt: timestamp('started_at', { withTimezone: true }).notNull(), finishedAt: timestamp('finished_at', { withTimezone: true }),
  modelProfileVersionId: text('model_profile_version_id').references(() => knowledgeModelProfileVersions.id), inputHash: text('input_hash'),
  reservedUsd: numeric('reserved_usd').notNull().default('0'), dispatchToken: text('dispatch_token'), dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
  deadlineAt: timestamp('deadline_at', { withTimezone: true }), resultJson: jsonb('result_json'), errorCode: text('error_code'),
  costReconciledAt: timestamp('cost_reconciled_at', { withTimezone: true }), costReconciledBy: text('cost_reconciled_by'), costReconciliation: jsonb('cost_reconciliation'),
}, t => [enumCheck('knowledge_call_purpose_check', t.purpose, KnowledgeModelPurposeSchema.options), enumCheck('knowledge_call_state_check', t.state, ['pending', 'succeeded', 'failed', 'unknown', 'canceled']),
  check('knowledge_call_cost_check', sql`${t.costEstimate} >= 0`), check('knowledge_call_reservation_check', sql`${t.reservedUsd} >= 0`),
  check('knowledge_call_reconciliation_check', sql`num_nonnulls(${t.costReconciledAt},${t.costReconciledBy},${t.costReconciliation}) = 0 or (num_nonnulls(${t.costReconciledAt},${t.costReconciledBy},${t.costReconciliation}) = 3 and ${t.costEstimate} is not null)`),
  index('knowledge_calls_started_idx').on(t.startedAt), index('knowledge_calls_job_idx').on(t.jobId),
  enumCheck('knowledge_call_usage_check', t.usageSource, ['provider', 'estimate', 'unknown'])])
export const knowledgeFeedback = pgTable('knowledge_feedback', {
  id: id(), retrievalId: text('retrieval_id').references(() => knowledgeRetrievals.id, { onDelete: 'cascade' }), evaluationRunId: text('evaluation_run_id').references(() => knowledgeEvaluationRuns.id),
  verdict: text('verdict').notNull(), reason: text('reason').notNull(), artifactRef: text('artifact_ref'), reviewerId: text('reviewer_id').notNull(), createdAt: createdAt(),
}, t => [check('knowledge_feedback_target_check', sql`num_nonnulls(${t.retrievalId}, ${t.evaluationRunId}) = 1`)])
