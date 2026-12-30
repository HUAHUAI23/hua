import { and, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm'
import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { canvasMediaReferences, mediaObjects, storyDocumentRevisions } from '../../db/schema'
import { DrizzleSeriesRepository } from '../series/series.drizzle-repository'
import type { SeriesRepository } from '../series/series.repository'
export type EditingCommit = <T>(write: (tx: MinaDbTransaction) => Promise<T>) => Promise<T>
export interface EditingScope { accountId: string; projectId: string; episodeId: string; workflowId: string }
export class EditingRepository {
  constructor(private readonly db: MinaDbClient) {}
  async locked<T>(scope: EditingScope, run: (repo: SeriesRepository, protect: (ids: string[]) => Promise<void>, transaction?: MinaDbTransaction) => Promise<T>, commit?: EditingCommit): Promise<T> {
    const write = async (tx: MinaDbTransaction) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${scope.accountId}), hashtext(${'studio:' + scope.projectId}))`)
      return run(new DrizzleSeriesRepository(tx, true), async ids => {
        // Reserved index entries survive canvas compaction. Retained edit history also owns its takes.
        if (ids.length) await tx.insert(canvasMediaReferences).values([...new Set(ids)].map(mediaObjectId => ({ workflowId: scope.workflowId, nodeId: `edit:${scope.episodeId}`, mediaObjectId }))).onConflictDoNothing()
      }, tx)
    }
    return commit ? commit(write) : this.db.transaction(write)
  }
  current(scope: EditingScope) { return new DrizzleSeriesRepository(this.db).findDocument(scope.accountId, { type: 'project', id: scope.projectId }, 'edit', scope.episodeId) }
  async history(scope: EditingScope, documentId: string, before: number | undefined, limit: number) {
    return this.db.select({ version: storyDocumentRevisions.version, actorType: storyDocumentRevisions.actorType, at: storyDocumentRevisions.authoredAt, hash: storyDocumentRevisions.contentHash })
      .from(storyDocumentRevisions).where(and(eq(storyDocumentRevisions.accountId, scope.accountId), eq(storyDocumentRevisions.documentId, documentId), ...(before ? [lt(storyDocumentRevisions.version, before)] : [])))
      .orderBy(desc(storyDocumentRevisions.version)).limit(limit)
  }
  version(scope: EditingScope, documentId: string, version: number) { return new DrizzleSeriesRepository(this.db).findVersion(scope.accountId, documentId, version) }
  async media(scope: EditingScope, ids: string[], transaction?: MinaDbTransaction) {
    if (!ids.length) return []
    const query = (transaction ?? this.db).select({ id: mediaObjects.id, kind: mediaObjects.kind, durationSeconds: mediaObjects.durationSeconds, metadata: mediaObjects.metadata }).from(mediaObjects)
      .where(and(eq(mediaObjects.accountId, scope.accountId), inArray(mediaObjects.id, ids), eq(mediaObjects.status, 'ready'), isNull(mediaObjects.deletedAt)))
    return transaction ? query.for('share') : query
  }
}
