import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, ne, sql, type SQL } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { accounts, scripts, scriptDocumentVersions as versions, scriptDocuments as documents,
  scriptStageRuns as stages, scriptEventStreams as streams, type RuntimeRetentionCursor, type RuntimeRetentionScan } from '../../db/schema'

type Window = { cutoff: Date; newDataFrom: Date; now: Date; limit: number }
type Kind = 'history' | 'autosave'
type Candidate = { id: string; accountId: string; scriptId: string }
/** One pass: what it may expire, and where the next pass resumes. */
export type DocumentHistoryPass = { candidates: Candidate[]; scan: RuntimeRetentionScan }

/** Versions a pass reads at most, whatever it finds; the full check runs on these only. */
export const DOCUMENT_HISTORY_SCAN_ROWS = 1000

const position = (row: { authoredAt: Date; id: string }): RuntimeRetentionCursor => ({ authoredAt: row.authoredAt.toISOString(), id: row.id })
const after = (cursor: RuntimeRetentionCursor) => sql`(${versions.authoredAt}, ${versions.id}) > (${cursor.authoredAt}::timestamptz, ${cursor.id})`
const notAfter = (cursor: RuntimeRetentionCursor) => sql`(${versions.authoredAt}, ${versions.id}) <= (${cursor.authoredAt}::timestamptz, ${cursor.id})`

/** The partial index each kind walks (schema.ts): every entry read is a candidate of that kind. */
const indexed = (kind: Kind) => kind === 'history'
  ? and(isNull(versions.detailsExpiredAt), isNotNull(versions.content), ne(versions.actorType, 'human'))
  : and(isNull(versions.detailsExpiredAt), isNotNull(versions.content), eq(versions.actorType, 'human'), eq(versions.changeKind, 'manual'))

/** A script whose runs have all settled and stayed untouched since the cutoff: its AI history may expire. */
const quietScript = (scriptId: SQL, accountId: SQL, window: Pick<Window, 'cutoff'>) => sql`exists (select 1 from script_stage_runs stage where stage.script_id = ${scriptId} and stage.account_id = ${accountId})
  and not exists (select 1 from script_stage_runs stage where stage.script_id = ${scriptId} and stage.account_id = ${accountId}
    and (stage.status in ('running','awaiting_checkpoint','blocked','needs_rebase') or stage.updated_at >= ${window.cutoff.toISOString()}::timestamptz))
  and not exists (select 1 from script_step_runs step join script_stage_runs stage on stage.id = step.stage_run_id and stage.account_id = step.account_id
    where stage.script_id = ${scriptId} and step.account_id = ${accountId} and step.status = 'running')
  and exists (select 1 from script_event_streams stream where stream.script_id = ${scriptId} and stream.account_id = ${accountId})`

/**
 * The (script_id, account_id) pairs of every quiet script, for `(script_id, account_id) in (…)`.
 * It is evaluated once per statement (a few hundred streams, each an index probe), not once per row
 * of the table it filters: as a per-row check it was re-run for every candidate event.
 */
export const quietScriptKeys = (cutoff: Date) => sql`select stream.script_id, stream.account_id from script_event_streams stream
  where ${quietScript(sql`stream.script_id`, sql`stream.account_id`, { cutoff })} offset 0`

/** Version identity/provenance survives body expiry for rollback conflicts.
 * Current works, human edits and explicit recovery/context roots never expire. */
export class DrizzleDocumentHistoryRetention {
  /** `scanRows` bounds each pass; tests use a small slice. */
  constructor(private readonly db: MinaDbClient, private readonly options: { scanRows?: number } = {}) {}
  private get scanRows() { return this.options.scanRows ?? DOCUMENT_HISTORY_SCAN_ROWS }
  private eligible(window: Window) {
    return and(isNull(versions.detailsExpiredAt), isNotNull(versions.content), ne(versions.actorType, 'human'),
      gte(versions.createdAt, window.newDataFrom), lt(versions.createdAt, window.cutoff), lt(versions.authoredAt, window.cutoff),
      sql`exists (select 1 from script_documents d where d.id = ${versions.documentId} and d.account_id = ${versions.accountId}
        and d.version <> ${versions.version} and d.finalized_version is distinct from ${versions.version} and d.base_version is distinct from ${versions.version}
        and ${quietScript(sql`d.script_id`, sql`d.account_id`, window)} offset 0)`,
      // Preserve the before-image of every manual edit and recent automatic edit.
      sql`not exists (select 1 from script_document_versions child where child.document_id = ${versions.documentId}
        and child.account_id = ${versions.accountId} and child.details_expired_at is null and child.parent_version = ${versions.version}
        and (child.actor_type = 'human' or child.created_at >= ${window.cutoff.toISOString()}::timestamptz) offset 0)`,
      this.unreferenced())
  }
  /** No immutable record (checkpoint, draft, run input, cast source, basis) points at this version.
   * Each lookup ends in `offset 0`, which keeps it a per-candidate subquery answered from its own index
   * (the checkpoint and round snapshots, gigabytes for a long-running script, through the
   * version-reference GIN indexes, whose functions declare their real cost). Flattened into one join, a
   * dozen checks exceed PostgreSQL's join search, and with the candidate count misestimated it scans
   * every reference table per candidate. Every lookup is an index probe whose plan does not depend on
   * statistics: a containment search with a per-candidate value is estimated at a fixed share of the
   * table, which makes reading the whole table look like a quick way to a first match.
   * They form one `case`, which PostgreSQL evaluates in the written order (unlike `and`/`or`, which it
   * reorders by estimated cost) and stops at the first hit: drafts, the commonest reason a version is
   * kept, come first. Document ids are globally unique, so
   * the snapshot and basis lookups need no account filter. */
  private unreferenced() {
    const reference = sql`jsonb_build_object('documentId',${versions.documentId},'version',${versions.version})`
    const key = sql`array[${versions.documentId} || '@' || ${versions.version}::text]`
    const references = [
      sql`exists (select 1 from script_document_proposals proposal where proposal.document_id = ${versions.documentId}
        and proposal.account_id = ${versions.accountId} and proposal.details_expired_at is null
        and (proposal.base_version = ${versions.version} or proposal.applied_version = ${versions.version}) offset 0)`,
      sql`exists (select 1 from script_checkpoints checkpoint where checkpoint.details_expired_at is null
        and script_checkpoint_version_refs(checkpoint.record) @> ${key} offset 0)`,
      sql`exists (select 1 from script_step_run_outputs output where output.document_id = ${versions.documentId}
        and output.account_id = ${versions.accountId} and output.applied_version = ${versions.version} offset 0)`,
      sql`exists (select 1 from script_generation_targets target where target.document_id = ${versions.documentId}
        and target.account_id = ${versions.accountId} and target.metadata->>'sourceVersion' = ${versions.version}::text offset 0)`,
      sql`exists (select 1 from script_generation_rounds round where script_round_version_refs(round.record) @> ${key} offset 0)`,
      sql`exists (select 1 from script_cast_entries entry where entry.account_id = ${versions.accountId}
        and entry.sources @> jsonb_build_array(${reference}) offset 0)`,
      // Upstream versions a live document, version or draft was written from stay readable for "view changes".
      sql`exists (select 1 from script_basis_links link where link.document_id = ${versions.documentId}
        and link.version = ${versions.version} offset 0)`]
    return sql`case ${sql.join(references.map(reference => sql`when ${reference} then false`), sql` `)} else true end`
  }
  /** Consecutive manual saves by one author within ten minutes are one editing
   * session: only its last save is a version anyone chose. Earlier saves in the
   * session release their body unless something references them. */
  private squashable(window: Window) {
    return and(isNull(versions.detailsExpiredAt), isNotNull(versions.content), eq(versions.actorType, 'human'), eq(versions.changeKind, 'manual'),
      gte(versions.createdAt, window.newDataFrom), lt(versions.createdAt, window.cutoff),
      sql`exists (select 1 from script_document_versions child where child.document_id = ${versions.documentId} and child.account_id = ${versions.accountId}
        and child.parent_version = ${versions.version} and child.actor_type = 'human' and child.change_kind = 'manual'
        and child.authored_by_user_id is not distinct from ${versions.authoredByUserId}
        and child.authored_at < ${versions.authoredAt} + interval '10 minutes' offset 0)`,
      sql`exists (select 1 from script_documents d where d.id = ${versions.documentId} and d.account_id = ${versions.accountId}
        and d.version <> ${versions.version} and d.finalized_version is distinct from ${versions.version} and d.base_version is distinct from ${versions.version} offset 0)`,
      this.unreferenced())
  }
  /**
   * Reads at most `scanRows` of a kind's candidates and returns those the full rule lets expire.
   * The rows go first to the frontier, which examines each candidate once as it ages past the
   * cutoff, so a newly due version is considered within a pass or two however much history exists.
   * What the frontier leaves goes to the revisit cursor, which walks the already examined range from
   * the oldest and starts over at the frontier, so versions kept for a reference are reconsidered
   * after it goes away. A pass costs the same whatever it finds.
   */
  async preview(window: Window, kind: Kind = 'history', scan: RuntimeRetentionScan = {}): Promise<DocumentHistoryPass> {
    if (window.limit <= 0) return { candidates: [], scan }
    const read = (range: SQL | undefined, rows: number) => this.db.select({ id: versions.id, authoredAt: versions.authoredAt }).from(versions)
      .where(and(indexed(kind), lt(versions.authoredAt, window.cutoff), range))
      .orderBy(asc(versions.authoredAt), asc(versions.id)).limit(rows)
    const choose = async (slice: Array<{ id: string }>, limit: number) => limit > 0 && slice.length
      ? this.db.select({ id: versions.id, accountId: versions.accountId, documentId: versions.documentId, authoredAt: versions.authoredAt })
        .from(versions).where(and(inArray(versions.id, slice.map(item => item.id)), this.predicate(window, kind)))
        .orderBy(asc(versions.authoredAt), asc(versions.id)).limit(limit)
      : []
    const next: RuntimeRetentionScan = { ...scan }
    const fresh = await read(scan.frontier ? after(scan.frontier) : undefined, this.scanRows)
    const freshChosen = await choose(fresh, window.limit)
    // A full batch resumes right after its last choice, so the rest of the slice is read again.
    const reached = freshChosen.length === window.limit ? freshChosen.at(-1) : fresh.at(-1)
    if (reached) next.frontier = position(reached)
    let chosen = freshChosen
    const rows = this.scanRows - fresh.length, limit = window.limit - freshChosen.length
    if (scan.frontier && rows > 0 && limit > 0) {
      // Only what an earlier pass examined; this pass's fresh rows are not yet revisits.
      const old = await read(and(scan.revisit ? after(scan.revisit) : undefined, notAfter(scan.frontier)), rows)
      const oldChosen = await choose(old, limit)
      const resumed = oldChosen.length === limit ? oldChosen.at(-1) : old.length < rows ? undefined : old.at(-1)
      if (resumed) next.revisit = position(resumed)
      else delete next.revisit
      chosen = [...freshChosen, ...oldChosen]
    }
    if (!chosen.length) return { candidates: [], scan: next }
    const owners = new Map((await this.db.select({ id: documents.id, accountId: documents.accountId, scriptId: documents.scriptId }).from(documents)
      .where(inArray(documents.id, [...new Set(chosen.map(item => item.documentId))]))).map(owner => [owner.id, owner]))
    return { scan: next, candidates: chosen.flatMap(({ id, accountId, documentId }) => {
      const owner = owners.get(documentId)
      return owner?.accountId === accountId ? [{ id, accountId, scriptId: owner.scriptId }] : []
    }) }
  }
  private predicate(window: Window, kind: Kind) {
    return kind === 'history' ? this.eligible(window) : this.squashable(window)
  }
  /** `autosave` is independent of the history rule: intermediate saves are not history. */
  async sweep(window: Window, checkBudget: () => Promise<void>, kind: Kind = 'history', scan: RuntimeRetentionScan = {}) {
    const { candidates, scan: next } = await this.preview(window, kind, scan)
    // A busy script is retried by reading the same slice again, not left for the next full cycle.
    let removed = 0, skipped = false
    for (const accountId of [...new Set(candidates.map(item => item.accountId))].sort()) {
      await checkBudget()
      const [account] = await this.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId)).for('update', { skipLocked: true })
      if (!account) { skipped = true; continue }
      for (const scriptId of [...new Set(candidates.filter(item => item.accountId === accountId).map(item => item.scriptId))].sort()) {
        await checkBudget()
        const [script] = await this.db.select({ id: scripts.id }).from(scripts).where(and(eq(scripts.id, scriptId), eq(scripts.accountId, accountId))).for('update', { skipLocked: true })
        if (!script) { skipped = true; continue }
        const owners = await this.db.select({ id: stages.id }).from(stages).where(and(eq(stages.scriptId, scriptId), eq(stages.accountId, accountId)))
        const locked = await this.db.select({ id: stages.id }).from(stages).where(and(eq(stages.scriptId, scriptId), eq(stages.accountId, accountId)))
          .orderBy(asc(stages.id)).for('update', { skipLocked: true })
        if (owners.length !== locked.length) { skipped = true; continue }
        const [stream] = await this.db.select({ id: streams.scriptId }).from(streams).where(and(eq(streams.scriptId, scriptId), eq(streams.accountId, accountId))).for('update', { skipLocked: true })
        if (!stream) { skipped = true; continue }
        await checkBudget()
        const changed = await this.db.update(versions).set({ content: null, detailsExpiredAt: window.now }).where(and(this.predicate(window, kind),
          inArray(versions.id, candidates.filter(item => item.accountId === accountId && item.scriptId === scriptId).map(item => item.id)))).returning({ id: versions.id })
        if (!changed.length) continue
        removed += changed.length
        await this.db.update(streams).set({ epoch: crypto.randomUUID() }).where(eq(streams.scriptId, scriptId))
      }
    }
    return { removed, scan: skipped ? scan : next }
  }
}
