import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { accounts, scripts, scriptDocumentProposals as proposals, scriptDocumentProposalRevisions as revisions,
  scriptDocuments as documents, scriptStageRuns as stages, scriptEventStreams as streams } from '../../db/schema'

type Window = { cutoff: Date; newDataFrom: Date; now: Date; limit: number }

/** Only unreferenced automatic copies. Human edits and every durable business
 * reference win over TTL. Metadata remains for stable identity and HTTP 410. */
export class DrizzleProposalCopyRetention {
  constructor(private readonly db: MinaDbClient) {}

  /** Column checks, the document's state and the script's quiet period: set-based, cheap. */
  private settled(window: Window) {
    return and(isNull(proposals.detailsExpiredAt), isNotNull(proposals.currentRevisionId),
      inArray(proposals.status, ['applied', 'rejected']), gte(proposals.createdAt, window.newDataFrom), lt(proposals.updatedAt, window.cutoff),
      sql`exists (select 1 from script_documents d where d.id = ${proposals.documentId} and d.account_id = ${proposals.accountId}
        and exists (select 1 from script_stage_runs stage where stage.script_id = d.script_id and stage.account_id = d.account_id)
        and not exists (select 1 from script_stage_runs stage where stage.script_id = d.script_id and stage.account_id = d.account_id
          and (stage.status in ('running','awaiting_checkpoint','blocked','needs_rebase') or stage.updated_at >= ${window.cutoff.toISOString()}::timestamptz))
        and not exists (select 1 from script_step_runs step join script_stage_runs stage on stage.id = step.stage_run_id and stage.account_id = step.account_id
          where stage.script_id = d.script_id and step.account_id = d.account_id and step.status = 'running')
        and exists (select 1 from script_event_streams stream where stream.script_id = d.script_id and stream.account_id = d.account_id)
        and (${proposals.status} = 'rejected' or (${proposals.appliedVersion} is not null
          and ${proposals.appliedVersion} <> d.version and ${proposals.appliedVersion} is distinct from d.finalized_version
          and exists (select 1 from script_document_versions v where v.document_id = d.id and v.account_id = d.account_id and v.version = ${proposals.appliedVersion}))))`,
      sql`not exists (select 1 from script_document_proposal_revisions r where r.proposal_id = ${proposals.id}
        and r.account_id = ${proposals.accountId} and r.change_kind <> 'ai')`,
      sql`exists (select 1 from script_document_proposal_revisions r where r.id = ${proposals.currentRevisionId}
        and r.proposal_id = ${proposals.id} and r.account_id = ${proposals.accountId})`,
      sql`not exists (select 1 from script_step_runs step where step.id = ${proposals.sourceStepRunId}
        and step.account_id = ${proposals.accountId} and step.status not in ('succeeded','superseded'))`)
  }

  /**
   * No durable record points at the proposal. Each lookup is an index probe ending in `offset 0`, so it
   * stays a per-candidate subquery on its own index. A containment search runs alone in an inner
   * fence and the account is compared on its matches: given the account filter alongside, PostgreSQL
   * walks the account's btree and reads every message or round of the account per candidate (a
   * containment search with a per-candidate value is estimated at a fixed share of the table), where
   * the GIN index answers in a few pages. One `case`, evaluated in the written order, cheapest first.
   */
  private unreferenced(id: SQL, accountId: SQL) {
    const contained = (table: SQL, alias: SQL, match: SQL) =>
      sql`exists (select 1 from (select ${alias}.account_id from ${table} ${alias} where ${match} offset 0) hit where hit.account_id = ${accountId})`
    const references = [
      sql`exists (select 1 from script_step_run_outputs output where output.proposal_id = ${id} offset 0)`,
      contained(sql`script_session_messages`, sql`message`, sql`message.body->'proposalIds' @> jsonb_build_array(${id})`),
      contained(sql`script_session_messages`, sql`message`, sql`message.body->'artifacts' @> jsonb_build_array(jsonb_build_object('proposalId',${id}))`),
      contained(sql`script_generation_rounds`, sql`round`, sql`round.record->'lastGeneration'->'proposalIds' @> jsonb_build_array(${id})`),
      contained(sql`script_run_events`, sql`event`, sql`event.payload->'proposalIds' @> jsonb_build_array(${id})`),
      contained(sql`script_cast_entries`, sql`entry`, sql`entry.sources @> jsonb_build_array(jsonb_build_object('proposalId',${id}))`)]
    return sql`case ${sql.join(references.map(reference => sql`when ${reference} then false`), sql` `)} else true end`
  }

  /** Only unreferenced automatic copies. */
  private eligible(window: Window) {
    return and(this.settled(window), this.unreferenced(sql`${proposals.id}`, sql`${proposals.accountId}`))
  }

  /**
   * The settled candidates are found set-based first (`offset 0` keeps that query whole); the
   * reference probes then run on those only, in order, until the batch is full.
   */
  async preview(window: Window) {
    if (window.limit < 2) return []
    const settled = this.db.select({ id: proposals.id, accountId: proposals.accountId, scriptId: documents.scriptId, updatedAt: proposals.updatedAt })
      .from(proposals).innerJoin(documents, and(eq(documents.id, proposals.documentId), eq(documents.accountId, proposals.accountId)))
      .where(this.settled(window))
    const rows = await this.db.execute<{ id: string; account_id: string; script_id: string; cost: number }>(sql`
      select candidate.id, candidate.account_id, candidate.script_id,
        -- Bound counting too: oversized history stays protected in this batch.
        1 + (select count(*)::integer from (select 1 from script_document_proposal_revisions r
          where r.proposal_id = candidate.id and r.account_id = candidate.account_id limit ${window.limit}) bounded) as cost
      from (${settled} offset 0) candidate
      where ${this.unreferenced(sql`candidate.id`, sql`candidate.account_id`)}
      order by candidate.updated_at, candidate.id limit ${window.limit}`)
    let remaining = window.limit
    return [...rows].map(row => ({ id: row.id, accountId: row.account_id, scriptId: row.script_id, cost: Number(row.cost) }))
      .filter(item => { if (item.cost > remaining) return false; remaining -= item.cost; return true })
  }

  async sweep(window: Window, checkBudget: () => Promise<void>) {
    const candidates = await this.preview(window)
    let removed = 0
    for (const accountId of [...new Set(candidates.map(item => item.accountId))].sort()) {
      await checkBudget()
      const [account] = await this.db.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, accountId)).for('update', { skipLocked: true })
      if (!account) continue
      for (const scriptId of [...new Set(candidates.filter(item => item.accountId === accountId).map(item => item.scriptId))].sort()) {
        await checkBudget()
        const [script] = await this.db.select({ id: scripts.id }).from(scripts).where(and(eq(scripts.id, scriptId), eq(scripts.accountId, accountId))).for('update', { skipLocked: true })
        if (!script) continue
        const owners = await this.db.select({ id: stages.id }).from(stages).where(and(eq(stages.scriptId, scriptId), eq(stages.accountId, accountId)))
        const locked = await this.db.select({ id: stages.id }).from(stages).where(and(eq(stages.scriptId, scriptId), eq(stages.accountId, accountId)))
          .orderBy(asc(stages.id)).for('update', { skipLocked: true })
        if (owners.length !== locked.length) continue
        const [stream] = await this.db.select({ id: streams.scriptId }).from(streams).where(and(eq(streams.scriptId, scriptId), eq(streams.accountId, accountId))).for('update', { skipLocked: true })
        if (!stream) continue
        const selected = candidates.filter(item => item.accountId === accountId && item.scriptId === scriptId)
        await checkBudget()
        const changed = await this.db.update(proposals).set({ detailsExpiredAt: window.now, proposedContent: '', revisions: [] })
          .where(and(this.eligible(window), or(...selected.map(item => and(eq(proposals.id, item.id),
            sql`(select count(*) from (select 1 from script_document_proposal_revisions r
              where r.proposal_id = ${proposals.id} and r.account_id = ${proposals.accountId} limit ${item.cost}) bounded) < ${item.cost}`)))))
          .returning({ id: proposals.id })
        if (!changed.length) continue
        const deleted = await this.db.delete(revisions).where(and(eq(revisions.accountId, accountId), inArray(revisions.proposalId, changed.map(item => item.id)))).returning({ id: revisions.id })
        removed += deleted.length + changed.length
        await this.db.update(streams).set({ epoch: crypto.randomUUID() }).where(eq(streams.scriptId, scriptId))
      }
    }
    return removed
  }
}
