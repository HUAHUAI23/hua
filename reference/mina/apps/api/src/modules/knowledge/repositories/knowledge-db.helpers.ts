import { eq, getColumnTable, getTableName, sql, SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import type { MinaDbClient, MinaDbTransaction } from '../../../db/client'
import { knowledgeAuditEvents as audits, knowledgeGraphState as graphState } from '../../../db/knowledge-schema'
import { knowledgeError } from '../knowledge-error'
import type { KnowledgeWriteActor } from './knowledge-content.repository'
export type KnowledgeDb = MinaDbClient | MinaDbTransaction
type Db = KnowledgeDb
export const newId = (prefix: string) => `${prefix}_${crypto.randomUUID()}`
export const iso = (value: Date | null) => value?.toISOString() ?? null
export const conflict = (currentRevision: number) => knowledgeError('KNOWLEDGE_REVISION_CONFLICT', 'This item changed. Reload its latest version and compare your draft.', { currentRevision })
export const notFound = () => knowledgeError('KNOWLEDGE_NOT_FOUND', 'Knowledge item was not found.')
export const reviewState = (versionColumn: SQL | AnyPgColumn, kind: 'entity' | 'relation' = 'entity') => {
  // Drizzle may omit column qualifiers in single-table SELECT projections.
  // Correlated subqueries must keep them to avoid binding an inner event ID.
  const version = !(versionColumn instanceof SQL) ? sql`${sql.identifier(getTableName(getColumnTable(versionColumn)))}.${sql.identifier(versionColumn.name)}` : versionColumn
  return sql<string>`coalesce((
  select state from (
    select case decision when 'approve' then 'approved' when 'reject' then 'rejected' when 'request_changes' then 'changes_requested' else 'withdrawn' end as state, created_at, id
    from knowledge_review_events where ${kind === 'entity' ? sql`entity_version_id` : sql`relation_version_id`} = ${version}
    union all select 'pending', created_at, id from knowledge_audit_events where action = 'review.submit' and target_type = ${kind + '_version'} and target_id = ${version}
  ) events order by created_at desc, id desc limit 1
), 'draft')`
}
export async function audit(db: Db, actor: KnowledgeWriteActor, action: string, targetType: string, targetId: string, beforeHash: string | null, afterHash: string | null, metadata: Record<string, unknown> = {}) {
  await db.insert(audits).values({ id: newId('ka'), actorId: actor.userId, requestId: actor.requestId, action, targetType, targetId, beforeHash, afterHash, metadata })
}
export async function graphLock(db: Db) {
  await db.select().from(graphState).where(eq(graphState.namespace, 'platform')).for('update')
}
export async function bumpGraph(db: Db) { await db.update(graphState).set({ revision: sql`${graphState.revision} + 1` }).where(eq(graphState.namespace, 'platform')) }
