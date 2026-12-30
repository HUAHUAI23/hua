import { and, asc, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm'
import { imageReceiptWithRuntime, imageWork, remainingAssetSection, type ImageReceipt } from './asset-image-work'
import { assetAnchorRenderKey, assetImageIsCurrent, assetStateBinding, assetStyleRevision,
  StoryAssetBindingSchema, type AssetScope, type StoryAsset } from '@mina/contracts/modules/story-assets'
import { HttpError } from '../../lib/http/http-error'
import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { storyAssetImageSyncJobs as jobs, storyAssets, storyAssetVariants, storyAssetImages, styleProfiles,
  projectWorkflows, projects, mediaObjects, tasks, workflowRuns } from '../../db/schema'
import type { CreateRunWithSnapshotInput } from '../workflows/repositories/workflow-run.repository'
import { taskIdForCreateInput } from '../tasks/task-identity'
import { storyAssetFromRow, storyAssetImageFromRow, storyAssetVariantFromRow } from './story-asset-mappers'

export type ImageSyncNotice = { accountId: string; assetId: string; scope: AssetScope }
export interface StoryAssetImageCandidate { id: string; assetId: string; variantId: string; renderKey: string; mediaObjectId: string; createdAt: string; reason?: typeof CANDIDATE_REASONS[number] }
type Job = typeof jobs.$inferSelect
type AssetRow = typeof storyAssets.$inferSelect

// The task output is immutable. Use the same ordering for binding, listing and adopting.
function generatedImageIds(output: typeof tasks.$inferSelect['output']) {
  return [...new Set((output?.resources ?? [])
    .filter(r => r.kind === 'image' && r.role === 'generated_image' && r.mediaObjectId)
    .sort((a, b) => a.index - b.index || a.id.localeCompare(b.id)).map(r => r.mediaObjectId!))]
}

async function scopeMatches(tx: MinaDbTransaction, asset: AssetRow, workflowId: string) {
  if (asset.scopeType === 'workflow') return asset.scopeId === workflowId
  const [membership] = await tx.select({ id: projects.id }).from(projectWorkflows)
    .innerJoin(projects, eq(projectWorkflows.projectId, projects.id))
    .where(and(eq(projectWorkflows.workflowId, workflowId), eq(projects.id, asset.scopeId),
      eq(projects.accountId, asset.accountId), isNull(projects.deletedAt))).limit(1)
  return Boolean(membership)
}

async function receiptsForPlans(db: MinaDbClient | MinaDbTransaction, accountId: string, planIds: string[]) {
  const plans = new Map<string, Map<string, ImageReceipt>>()
  if (!planIds.length) return plans
  // A single MVCC snapshot sees each receipt either before or after archival.
  const rows = await db.execute<{ planId: string; identity: string; status: string; reason: string | null }>(sql`
    SELECT DISTINCT ON (plan_id, identity_key, node_id) plan_id AS "planId", identity_key AS identity, status, reason
    FROM (
      SELECT plan_id, identity_key, node_id, id, status, reason FROM story_asset_image_sync_jobs
      WHERE account_id = ${accountId} AND plan_id IN ${planIds}
      UNION ALL
      SELECT plan_id, identity_key, node_id, last_job_id, status, reason FROM story_asset_image_receipts
      WHERE account_id = ${accountId} AND plan_id IN ${planIds}
    ) r ORDER BY plan_id, identity_key, node_id, id DESC`)
  for (const { planId, identity, status, reason } of rows) {
    if (!planId || !identity) continue
    const receipts = plans.get(planId) ?? new Map<string, ImageReceipt>()
    const state: ImageReceipt = status === 'done' ? 'bound' : status !== 'skipped' ? 'pending'
      : reason === 'generation_failed' || reason === 'sync_failed' ? reason
      : CANDIDATE_REASONS.some(value => value === reason) ? 'candidate' : 'unavailable'
    const prior = receipts.get(identity)
    // Never render a whole multi-node item again just because its last sibling failed.
    receipts.set(identity, !prior || prior === state ? state : prior === 'pending' || state === 'pending' ? 'pending'
      : prior === 'sync_failed' || state === 'sync_failed' ? 'sync_failed' : 'partial')
    plans.set(planId, receipts)
  }
  return plans
}

function byAsset<T extends { storyAssetId: string }>(rows: T[]) {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const group = groups.get(row.storyAssetId)
    if (group) group.push(row)
    else groups.set(row.storyAssetId, [row])
  }
  return groups
}

/** New asset requests must still be valid when the run snapshot is committed. */
const staleInput = () => new HttpError(409, 'WORKFLOW_ASSET_INPUT_CHANGED', {
  fallbackMessage: 'The asset, image inputs or style changed. Check the current selection before generating.',
  messageKey: 'api_error_workflow_version_conflict',
})
export async function prepareStoryAssetImageSync(tx: MinaDbTransaction, input: CreateRunWithSnapshotInput) {
  const selected = new Set(input.executableNodeIds)
  const nodes = input.snapshotNodes.flatMap(node => {
    if (!selected.has(node.id) || node.data.nodeType !== 'image_generation' || !node.data.config.assetBinding) return []
    const parsed = StoryAssetBindingSchema.safeParse(node.data.config.assetBinding)
    if (!parsed.success) {
      if (node.data.config.assetBinding.request) throw staleInput()
      return []
    }
    return [{ node, binding: parsed.data, plan: node.data.config.planItemRef }]
  })
  if (!nodes.length) return input
  // Acquire all asset locks in the same order even when two canvases differ.
  nodes.sort((a, b) => a.binding.storyAssetId.localeCompare(b.binding.storyAssetId))
  type Target = { asset: AssetRow; variants: (typeof storyAssetVariants.$inferSelect)[]; domain: StoryAsset; styleRevision: string }
  const loaded = new Map<string, Target | null>()
  const section = input.run.executionConstraints ? undefined : input.assetSectionRuntime
  const { accountId, workflowId } = input.run
  const planIds = new Set(nodes.flatMap(({ plan }) => section && plan ? [plan.planId] : []))
  const ids = [...new Set(nodes.map(({ binding }) => binding.storyAssetId))]
  const assets = await tx.select().from(storyAssets).where(and(eq(storyAssets.accountId, accountId),
    inArray(storyAssets.id, ids), isNull(storyAssets.deletedAt))).orderBy(asc(storyAssets.id)).for('update')
  const scopes = [...new Set(assets.map(asset => asset.scopeId))]
  const memberships = new Set(assets.some(asset => asset.scopeType === 'project') ?
    (await tx.select({ id: projects.id }).from(projectWorkflows).innerJoin(projects, eq(projectWorkflows.projectId, projects.id))
      .where(and(eq(projectWorkflows.workflowId, workflowId), inArray(projects.id, scopes),
        eq(projects.accountId, accountId), isNull(projects.deletedAt)))).map(row => row.id) : [])
  const allowed = assets.filter(asset => asset.scopeType === 'workflow' ? asset.scopeId === workflowId : memberships.has(asset.scopeId))
  const variantsByAsset = byAsset(await tx.select().from(storyAssetVariants).where(and(
    eq(storyAssetVariants.accountId, accountId), inArray(storyAssetVariants.storyAssetId, allowed.map(a => a.id)),
    isNull(storyAssetVariants.deletedAt))).orderBy(asc(storyAssetVariants.id)).for('update'))
  const styles = await tx.select().from(styleProfiles).where(and(eq(styleProfiles.accountId, accountId), inArray(styleProfiles.scopeId, scopes)))
  const requested = [...new Set(nodes.flatMap(({ binding }) => binding.request ? [binding.variantId] : []))]
  const imagesByAsset = byAsset(requested.length ? await tx.select().from(storyAssetImages).where(and(
    eq(storyAssetImages.accountId, accountId), inArray(storyAssetImages.variantId, requested), isNull(storyAssetImages.deletedAt)))
    .orderBy(asc(storyAssetImages.sortOrder), asc(storyAssetImages.id)) : [])
  for (const asset of allowed) {
    const variants = variantsByAsset.get(asset.id) ?? []
    const images = imagesByAsset.get(asset.id) ?? []
    const style = styles.find(row => row.scopeType === asset.scopeType && row.scopeId === asset.scopeId)
    loaded.set(asset.id, { asset, variants, domain: storyAssetFromRow(asset, images.map(image => storyAssetImageFromRow(image)), [], variants.map(storyAssetVariantFromRow)),
      styleRevision: assetStyleRevision(style?.imageProfile) })
  }
  // Read receipts after acquiring the asset locks. A second concurrent batch sees the first admission.
  const receipts = await receiptsForPlans(tx, input.run.accountId, [...planIds])
  const omitted = new Map<string, string | undefined>()
  const pending = []
  for (const { node, binding, plan } of nodes) {
    const target = loaded.get(binding.storyAssetId)
    const variant = target?.variants.find(item => item.id === binding.variantId)
    if (!target || !variant) {
      if (binding.request) throw staleInput()
      continue
    }
    const renderKey = binding.profile?.renderKey ?? assetAnchorRenderKey(target.asset.assetType)
    const policy = binding.request?.resultPolicy ?? (binding.isPrimary === false ? 'additional' : 'primary')
    const current = binding.request && assetStateBinding(target.domain, storyAssetVariantFromRow(variant), {
      styleRevision: target.styleRevision, renderKey,
    })?.image
    if (section && binding.request) {
      const receipt = plan && imageReceiptWithRuntime(receipts.get(plan.planId)?.get(plan.identityKey), section.get(node.id))
      // An edit has its own approval. Filling a section must never replay it or replace a chosen primary.
      if (binding.request.operation !== 'create' || policy === 'candidate' ||
        imageWork(receipt, !!current) !== 'generate') {
        omitted.set(node.id, current?.mediaObjectId)
        continue
      }
    }
    pending.push({ node, binding, target, variant, plan, policy, renderKey, current })
  }
  const snapshot = remainingAssetSection(input, omitted)
  const running = new Set(snapshot.executableNodeIds)
  const files = new Set<string>()
  for (const { id, data } of snapshot.snapshotNodes) {
    if (!running.has(id)) continue
    if (data.nodeType !== 'image_generation' || !data.config.assetBinding?.request) continue
    for (const slot of data.mediaSlots?.inputImages ?? []) if (slot.source.type === 'media_object') files.add(slot.source.mediaObjectId)
  }
  if (files.size) {
    const ready = await tx.select({ id: mediaObjects.id }).from(mediaObjects).where(and(
      eq(mediaObjects.accountId, input.run.accountId), inArray(mediaObjects.id, [...files]),
      eq(mediaObjects.kind, 'image'), eq(mediaObjects.status, 'ready'), isNull(mediaObjects.deletedAt)))
    if (ready.length !== files.size) throw staleInput()
  }
  const refs = [...new Set(pending.flatMap(({ binding }) => binding.request?.sourceImage ? [binding.request.sourceImage] : []))]
  const sources = new Set(refs.length ? (await tx.select({ ref: storyAssetImages.refKey, media: storyAssetImages.mediaObjectId,
    scope: storyAssets.scopeType, id: storyAssets.scopeId }).from(storyAssetImages)
    .innerJoin(storyAssets, eq(storyAssets.id, storyAssetImages.storyAssetId)).where(and(
      eq(storyAssetImages.accountId, accountId), eq(storyAssets.accountId, accountId), inArray(storyAssetImages.refKey, refs),
      isNull(storyAssetImages.deletedAt), isNull(storyAssets.deletedAt))))
    .map(row => JSON.stringify([row.ref, row.media, row.scope, row.id])) : [])
  const inserts: (typeof jobs.$inferInsert)[] = []
  for (const { node, binding, target, variant, plan, policy, renderKey, current } of pending) {
    if (!running.has(node.id) || node.data.nodeType !== 'image_generation') continue
    const eligible = Boolean(binding.profile?.sourceRevision && binding.profile.styleRevision) && assetImageIsCurrent(target.domain,
      storyAssetVariantFromRow(variant), { variantId: variant.id, profile: binding.profile }, { styleRevision: target.styleRevision })
    if (binding.request && !eligible) throw staleInput()
    // A soft-deleted asset picture can still have a readable file in workflow history.
    if (binding.request?.sourceImage) {
      const base = node.data.mediaSlots?.inputImages?.[0]?.source
      if (base?.type !== 'media_object') throw staleInput()
      if (!sources.has(JSON.stringify([binding.request.sourceImage, base.mediaObjectId, target.asset.scopeType, target.asset.scopeId]))) throw staleInput()
    }
    if (policy === 'primary' && binding.request?.previousImage !== undefined) {
      if ((current?.refKey ?? null) !== binding.request.previousImage) throw staleInput()
    }
    inserts.push({ accountId: input.run.accountId, runId: input.run.id, nodeId: node.id,
      taskId: taskIdForCreateInput(input.run.accountId, `workflow_run:${input.run.id}:node:${node.id}`),
      assetId: target.asset.id, variantId: variant.id, renderKey, profile: binding.profile ?? null,
      selectionVersion: variant.primarySelectionVersion, eligible,
      planId: plan?.planId, identityKey: plan?.identityKey, candidate: policy === 'candidate',
      isPrimary: policy === 'primary', replacePrimary: policy === 'primary' && binding.replacePrimary === true })
  }
  for (let i = 0; i < inserts.length; i += 500) await tx.insert(jobs).values(inserts.slice(i, i + 500))
  return snapshot
}

/** Rendered images that were not attached and wait for the person: kept back by their choice, or blocked by a conflict. */
export const CANDIDATE_REASONS = ['manual_selection', 'sync_conflict', 'candidate', 'superseded', 'sync_failed'] as const
export const MAX_SYNC_FAILURES = 8
/** An integrity violation (SQLSTATE 23xxx) somewhere on an error chain: retrying the same write cannot succeed. */
export const integrityViolation = (error: unknown): { code: string; constraint?: string } | undefined => {
  for (let node: unknown = error, depth = 0; node && typeof node === 'object' && depth < 6; depth += 1) {
    const value = node as { code?: unknown; constraint_name?: unknown; constraint?: unknown; cause?: unknown }
    if (typeof value.code === 'string' && /^23\d{3}$/.test(value.code)) {
      const constraint = typeof value.constraint_name === 'string' ? value.constraint_name : typeof value.constraint === 'string' ? value.constraint : undefined
      return { code: value.code, ...(constraint ? { constraint } : {}) }
    }
    node = value.cause
  }
  return undefined
}

export class StoryAssetImageSyncFailure extends Error {
  constructor(readonly jobId: number, cause: unknown) { super('Story asset image synchronization failed.', { cause }) }
}

export class StoryAssetImageSyncStore {
  #settled: ((jobIds: number[]) => void) | undefined
  constructor(private readonly db: MinaDbClient) {}

  /** Told, after commit, which jobs reached their end (attached or not); one listener. */
  observeSettled(listener: (jobIds: number[]) => void): void { this.#settled = listener }
  #notify(jobIds: number[]): void {
    if (!jobIds.length || !this.#settled) return
    try { this.#settled(jobIds) } catch { /* A listener never undoes a committed attachment. */ }
  }

  /** Events target specific task IDs; the bounded recovery pass also covers lost events and failed starts. */
  async promoteCompletedTasks(taskIds?: readonly string[]) {
    if (taskIds && !taskIds.length) return
    const promoted = await this.db.execute(sql`
      WITH candidates AS (
        SELECT j.id, t.status AS task_status, n.status AS node_status, r.status AS run_status
        FROM story_asset_image_sync_jobs j
        LEFT JOIN tasks t ON t.id = j.task_id AND t.account_id = j.account_id
        LEFT JOIN workflow_run_node_states n ON n.workflow_run_id = j.run_id AND n.node_id = j.node_id
        LEFT JOIN workflow_runs r ON r.id = j.run_id
        WHERE j.status IN ('pending', 'waiting')
          ${taskIds ? sql`AND j.task_id IN (${sql.join(taskIds.map(id => sql`${id}`), sql`, `)})` : sql``}
          AND ((j.status = 'pending' AND t.id IS NOT NULL) OR t.status IN ('succeeded', 'failed', 'cancelled')
            OR (t.id IS NULL AND (r.id IS NULL OR n.status IN ('failed', 'skipped') OR r.status IN ('failed', 'cancelled'))))
        ORDER BY j.id LIMIT 500
      )
      UPDATE story_asset_image_sync_jobs j SET
        status = CASE WHEN c.task_status = 'succeeded' THEN 'ready'
          WHEN c.task_status IN ('failed', 'cancelled') OR c.task_status IS NULL THEN 'skipped' ELSE 'waiting' END,
        reason = CASE WHEN c.task_status IN ('failed', 'cancelled') OR c.task_status IS NULL THEN 'generation_failed' ELSE NULL END,
        updated_at = clock_timestamp()
      FROM candidates c WHERE j.id = c.id AND j.status IN ('pending', 'waiting')
      RETURNING j.id, j.status`) as unknown as Array<{ id: number | string; status: string }> | { rows?: Array<{ id: number | string; status: string }> }
    const rows = Array.isArray(promoted) ? promoted : promoted.rows ?? []
    this.#notify(rows.filter(row => row.status === 'skipped').map(row => Number(row.id)))
  }

  async syncNext(): Promise<ImageSyncNotice | null | undefined> {
    let claimedId: number | undefined
    let settled = false
    const result = await this.db.transaction(async tx => {
      await tx.execute(sql`SET LOCAL lock_timeout = '3s'`)
      await tx.execute(sql`SET LOCAL statement_timeout = '10s'`)
      const [job] = await tx.select().from(jobs).where(and(inArray(jobs.status, ['ready', 'retry']),
        lte(jobs.availableAt, new Date()))).orderBy(asc(jobs.availableAt), asc(jobs.id)).limit(1)
        .for('update', { of: jobs, skipLocked: true })
      if (!job) return undefined
      claimedId = job.id
      const finish = async (status: Job['status'], reason: string) => {
        await tx.update(jobs).set({ status, reason, updatedAt: new Date() }).where(eq(jobs.id, job.id))
        settled = status === 'done' || status === 'skipped'
      }
      const [task] = await tx.select().from(tasks).where(and(eq(tasks.id, job.taskId), eq(tasks.accountId, job.accountId))).limit(1)
      if (task?.status !== 'succeeded') { await finish('skipped', 'generation_failed'); return null }
      const outputs = generatedImageIds(task.output)
      if (!outputs.length) { await finish('skipped', 'output_unavailable'); return null }
      const [asset] = await tx.select().from(storyAssets).where(and(eq(storyAssets.id, job.assetId),
        eq(storyAssets.accountId, job.accountId), isNull(storyAssets.deletedAt))).limit(1).for('update')
      if (!asset) { await finish('skipped', 'target_deleted'); return null }
      const [run] = await tx.select({ workflowId: workflowRuns.workflowId }).from(workflowRuns)
        .where(and(eq(workflowRuns.id, job.runId), eq(workflowRuns.accountId, job.accountId))).limit(1)
      if (!run || !await scopeMatches(tx, asset, run.workflowId)) { await finish('skipped', 'target_unavailable'); return null }
      const variants = await tx.select().from(storyAssetVariants).where(and(eq(storyAssetVariants.storyAssetId, asset.id),
        eq(storyAssetVariants.accountId, job.accountId), isNull(storyAssetVariants.deletedAt))).orderBy(asc(storyAssetVariants.id)).for('update')
      const variant = variants.find(item => item.id === job.variantId)
      if (!variant) { await finish('skipped', 'target_deleted'); return null }
      const [style] = await tx.select().from(styleProfiles).where(and(eq(styleProfiles.accountId, job.accountId),
        eq(styleProfiles.scopeType, asset.scopeType), eq(styleProfiles.scopeId, asset.scopeId))).limit(1).for('share')
      const domain = storyAssetFromRow(asset, [], [], variants.map(storyAssetVariantFromRow))
      const current = Boolean(job.profile?.sourceRevision && job.profile.styleRevision) && assetImageIsCurrent(domain,
        storyAssetVariantFromRow(variant), { variantId: variant.id, profile: job.profile ?? undefined }, { styleRevision: assetStyleRevision(style?.imageProfile) })
      if (!job.eligible || !current) { await finish('skipped', 'requirements_changed'); return null }
      // Only writers to the primary compete. Candidates and additions can finish in any order.
      if (job.isPrimary) {
        const [latest] = await tx.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.accountId, job.accountId),
          eq(jobs.variantId, job.variantId), eq(jobs.isPrimary, true), eq(jobs.eligible, true),
          sql`${jobs.reason} is distinct from 'reused'`,
          sql`(${jobs.status} <> 'pending' OR EXISTS (SELECT 1 FROM tasks t WHERE t.id = ${jobs.taskId} AND t.account_id = ${jobs.accountId}))`))
          .orderBy(desc(jobs.id)).limit(1)
        if (latest?.id !== job.id) { await finish('skipped', 'superseded'); return null }
      }
      const images = await tx.select().from(storyAssetImages).where(and(eq(storyAssetImages.variantId, variant.id),
        eq(storyAssetImages.accountId, job.accountId), isNull(storyAssetImages.deletedAt)))
      const manual = variant.primarySelectionMode === 'manual' || images.some(image => image.isPrimary && !image.isAutoManaged)
      const held = job.candidate ? 'candidate' : job.isPrimary &&
        (variant.primarySelectionVersion !== job.selectionVersion || (manual && !job.replacePrimary)) ? 'manual_selection' : undefined
      const available = await tx.select({ id: mediaObjects.id }).from(mediaObjects).where(and(inArray(mediaObjects.id, outputs),
        eq(mediaObjects.accountId, job.accountId), eq(mediaObjects.kind, 'image'), eq(mediaObjects.status, 'ready'),
        isNull(mediaObjects.deletedAt))).for('share')
      if (available.length !== outputs.length) { await finish('skipped', 'output_unavailable'); return null }
      if (held) {
        await finish('skipped', held)
        return { accountId: job.accountId, assetId: asset.id, scope: { type: asset.scopeType, id: asset.scopeId } }
      }
      if (images.some(image => image.mediaObjectId === outputs[0])) { await finish('skipped', 'manually_kept'); return null }
      if (job.isPrimary) {
        await tx.update(storyAssetImages).set({ isPrimary: false, isAutoManaged: false, updatedAt: new Date() })
          .where(and(eq(storyAssetImages.variantId, variant.id), eq(storyAssetImages.accountId, job.accountId),
            eq(storyAssetImages.isPrimary, true), isNull(storyAssetImages.deletedAt)))
        await tx.update(storyAssetVariants).set({ primarySelectionMode: 'auto',
          primarySelectionVersion: sql`${storyAssetVariants.primarySelectionVersion} + 1` }).where(eq(storyAssetVariants.id, variant.id))
      }
      // An @img always names the same file. Only the first output can become primary.
      await tx.insert(storyAssetImages).values(outputs.filter(id => !images.some(image => image.mediaObjectId === id))
        .map((mediaObjectId, i) => ({ id: `story_asset_image_${crypto.randomUUID()}`, storyAssetId: asset.id,
          accountId: job.accountId, variantId: variant.id, mediaObjectId, refKey: `img_${crypto.randomUUID().replaceAll('-', '')}`,
          profile: job.profile, isPrimary: job.isPrimary && !i, isAutoManaged: job.isPrimary && !i, sortOrder: Math.floor(Date.now() / 1000) + i })))
      await finish('done', job.replacePrimary ? 'replaced' : 'updated')
      return { accountId: job.accountId, assetId: asset.id, scope: { type: asset.scopeType, id: asset.scopeId } }
    }).catch(error => { if (claimedId !== undefined) throw new StoryAssetImageSyncFailure(claimedId, error); throw error })
    if (settled && claimedId !== undefined) this.#notify([claimedId])
    return result
  }

  /**
   * Images rendered for a state that were not attached because the person's own choice was kept:
   * they wait as candidates the person may adopt. Newest first, without what the state already has.
   */
  async candidates(accountId: string, variantIds: readonly string[], limit = 24): Promise<StoryAssetImageCandidate[]> {
    if (!variantIds.length) return []
    const rows = await this.db.select({ id: jobs.id, variantId: jobs.variantId, assetId: jobs.assetId, renderKey: jobs.renderKey, reason: jobs.reason, createdAt: jobs.createdAt, dismissed: jobs.dismissed, output: tasks.output })
      .from(jobs).innerJoin(tasks, and(eq(tasks.id, jobs.taskId), eq(tasks.accountId, jobs.accountId)))
      .where(and(eq(jobs.accountId, accountId), inArray(jobs.variantId, [...variantIds]), eq(jobs.status, 'skipped'),
        inArray(jobs.reason, [...CANDIDATE_REASONS]), eq(tasks.status, 'succeeded')))
      .orderBy(desc(jobs.id)).limit(limit * 2)
    const media = rows.flatMap(row => generatedImageIds(row.output).flatMap((mediaObjectId, index) => row.dismissed.includes(index) ? [] : [{ row, mediaObjectId, index }]))
    if (!media.length) return []
    const [attached, ready] = await Promise.all([
      this.db.select({ assetId: storyAssetImages.storyAssetId, mediaObjectId: storyAssetImages.mediaObjectId }).from(storyAssetImages).where(and(eq(storyAssetImages.accountId, accountId),
        inArray(storyAssetImages.storyAssetId, [...new Set(rows.map(row => row.assetId))]), isNull(storyAssetImages.deletedAt))),
      this.db.select({ id: mediaObjects.id }).from(mediaObjects).where(and(eq(mediaObjects.accountId, accountId),
        inArray(mediaObjects.id, media.map(entry => entry.mediaObjectId)), eq(mediaObjects.kind, 'image'), eq(mediaObjects.status, 'ready'), isNull(mediaObjects.deletedAt))),
    ])
    const taken = new Set(attached.map(row => JSON.stringify([row.assetId, row.mediaObjectId]))), live = new Set(ready.map(row => row.id))
    return media.filter(entry => !taken.has(JSON.stringify([entry.row.assetId, entry.mediaObjectId])) && live.has(entry.mediaObjectId)).slice(0, limit).map(entry => ({
      id: entry.index ? `${entry.row.id}.${entry.index}` : String(entry.row.id), assetId: entry.row.assetId, variantId: entry.row.variantId, renderKey: entry.row.renderKey,
      mediaObjectId: entry.mediaObjectId, createdAt: entry.row.createdAt.toISOString(),
      reason: entry.row.reason as typeof CANDIDATE_REASONS[number] }))
  }

  /**
   * States whose main image the person chose (picked, uploaded or adopted): generated images do not
   * replace it unless an edit asks to, the same rule {@link syncNext} applies.
   */
  async keptChoices(accountId: string, variantIds: readonly string[]): Promise<string[]> {
    if (!variantIds.length) return []
    const rows = await this.db.select({ id: storyAssetVariants.id }).from(storyAssetVariants).where(and(
      eq(storyAssetVariants.accountId, accountId), inArray(storyAssetVariants.id, [...variantIds]), isNull(storyAssetVariants.deletedAt),
      sql`(${storyAssetVariants.primarySelectionMode} = 'manual' OR EXISTS (SELECT 1 FROM ${storyAssetImages} i WHERE i.variant_id = ${storyAssetVariants.id}
        AND i.account_id = ${accountId} AND i.deleted_at IS NULL AND i.is_primary AND NOT i.is_auto_managed))`))
    return rows.map(row => row.id)
  }

  /** Dismiss one output only. The successful task and any siblings remain available. */
  async dismiss(accountId: string, assetId: string, candidateId: string): Promise<ImageSyncNotice | undefined> {
    const [jobId, index = 0] = candidateId.split('.').map(Number)
    if (!jobId || !Number.isSafeInteger(jobId) || !Number.isSafeInteger(index)) return
    return this.db.transaction(async tx => {
      const [row] = await tx.select({ job: jobs, output: tasks.output, scopeType: storyAssets.scopeType, scopeId: storyAssets.scopeId })
        .from(jobs).innerJoin(tasks, and(eq(tasks.id, jobs.taskId), eq(tasks.accountId, accountId), eq(tasks.status, 'succeeded')))
        .innerJoin(storyAssets, and(eq(storyAssets.id, jobs.assetId), eq(storyAssets.accountId, accountId), isNull(storyAssets.deletedAt)))
        .where(and(eq(jobs.id, jobId), eq(jobs.accountId, accountId), eq(jobs.assetId, assetId), eq(jobs.status, 'skipped'),
          inArray(jobs.reason, [...CANDIDATE_REASONS]))).for('update', { of: jobs })
      if (!row) return
      const ids = generatedImageIds(row.output)
      if (!ids[index] || row.job.dismissed.includes(index)) return
      const attached = await tx.select({ id: storyAssetImages.mediaObjectId }).from(storyAssetImages).where(and(
        eq(storyAssetImages.storyAssetId, assetId), isNull(storyAssetImages.deletedAt), inArray(storyAssetImages.mediaObjectId, ids)))
      const taken = new Set(attached.map(item => item.id))
      if (taken.has(ids[index])) return
      const dismissed = [...row.job.dismissed, index]
      const complete = ids.every((id, i) => taken.has(id) || dismissed.includes(i))
      await tx.update(jobs).set({ dismissed, updatedAt: new Date(),
        ...(complete ? { status: taken.size ? 'done' as const : 'skipped' as const, reason: taken.size ? 'adopted' : 'dismissed' }
          : { reason: 'candidate' }) }).where(eq(jobs.id, jobId))
      return { accountId, assetId, scope: { type: row.scopeType, id: row.scopeId } }
    })
  }

  /** The person takes a candidate as the state's main image; earlier images stay. */
  async adopt(accountId: string, candidateId: string, commit?: import('../../db/client').CommitWrite): Promise<ImageSyncNotice | undefined> {
    const [jobId, index = '0'] = candidateId.split('.')
    if (!Number.isSafeInteger(Number(jobId)) || !Number.isSafeInteger(Number(index))) return undefined
    const write = async (tx: MinaDbTransaction): Promise<ImageSyncNotice | undefined> => {
      const [job] = await tx.select().from(jobs).where(and(eq(jobs.accountId, accountId), eq(jobs.id, Number(jobId)),
        eq(jobs.status, 'skipped'), inArray(jobs.reason, [...CANDIDATE_REASONS]))).limit(1).for('update')
      if (!job) return undefined
      const [task] = await tx.select().from(tasks).where(and(eq(tasks.id, job.taskId), eq(tasks.accountId, accountId))).limit(1)
      const outputs = task?.status === 'succeeded' ? generatedImageIds(task.output) : []
      const mediaObjectId = outputs[Number(index)]
      if (!mediaObjectId || job.dismissed.includes(Number(index))) return undefined
      const [asset] = await tx.select().from(storyAssets).where(and(eq(storyAssets.id, job.assetId), eq(storyAssets.accountId, accountId), isNull(storyAssets.deletedAt))).limit(1).for('update')
      const [variant] = await tx.select().from(storyAssetVariants).where(and(eq(storyAssetVariants.id, job.variantId), eq(storyAssetVariants.accountId, accountId), isNull(storyAssetVariants.deletedAt))).limit(1).for('update')
      if (!asset || !variant || variant.storyAssetId !== asset.id) return undefined
      const [ready] = await tx.select({ id: mediaObjects.id }).from(mediaObjects).where(and(eq(mediaObjects.id, mediaObjectId),
        eq(mediaObjects.accountId, accountId), eq(mediaObjects.status, 'ready'), eq(mediaObjects.kind, 'image'), isNull(mediaObjects.deletedAt))).for('share')
      if (!ready) return undefined
      const attached = await tx.select({ id: storyAssetImages.mediaObjectId }).from(storyAssetImages).where(and(
        eq(storyAssetImages.storyAssetId, asset.id), isNull(storyAssetImages.deletedAt), inArray(storyAssetImages.mediaObjectId, outputs)))
      if (attached.some(row => row.id === mediaObjectId)) return undefined
      const primary = job.isPrimary || job.candidate
      if (primary) await tx.update(storyAssetImages).set({ isPrimary: false, updatedAt: new Date() })
        .where(and(eq(storyAssetImages.variantId, variant.id), eq(storyAssetImages.accountId, accountId), eq(storyAssetImages.isPrimary, true), isNull(storyAssetImages.deletedAt)))
      await tx.insert(storyAssetImages).values({ id: `story_asset_image_${crypto.randomUUID()}`, storyAssetId: asset.id, accountId, variantId: variant.id,
        mediaObjectId, refKey: `img_${crypto.randomUUID().replaceAll('-', '')}`, profile: job.profile, isPrimary: primary,
        isAutoManaged: false, sortOrder: Math.floor(Date.now() / 1000) })
      // Adopting is the person's own choice: it is kept as theirs, like any image they pick.
      if (primary) await tx.update(storyAssetVariants).set({ primarySelectionMode: 'manual', primarySelectionVersion: sql`${storyAssetVariants.primarySelectionVersion} + 1` })
        .where(eq(storyAssetVariants.id, variant.id))
      if (outputs.every((id, i) => id === mediaObjectId || job.dismissed.includes(i) || attached.some(a => a.id === id))) await tx.update(jobs).set({ status: 'done', reason: 'adopted', updatedAt: new Date() }).where(eq(jobs.id, job.id))
      else if (job.reason === 'sync_failed') await tx.update(jobs).set({ reason: 'candidate', updatedAt: new Date() }).where(eq(jobs.id, job.id))
      return { accountId, assetId: asset.id, scope: { type: asset.scopeType, id: asset.scopeId } }
    }
    return commit ? commit(write) : this.db.transaction(write)
  }

  /** Actual receipts, scoped to the same plan and item. Failed attempts remain retryable. */
  async planReceipts(accountId: string, planId: string) {
    return (await receiptsForPlans(this.db, accountId, [planId])).get(planId) ?? new Map<string, ImageReceipt>()
  }

  /** Requeue only the original attachment, preserving its original selection fence and task. */
  async retrySync(accountId: string, assetId: string, id: number) {
    if (!Number.isSafeInteger(id)) return false
    const [row] = await this.db.update(jobs).set({ status: 'ready', reason: null, attempts: 0, availableAt: new Date(), updatedAt: new Date() })
      .where(and(eq(jobs.accountId, accountId), eq(jobs.assetId, assetId), eq(jobs.id, id), eq(jobs.status, 'skipped'),
        eq(jobs.reason, 'sync_failed'))).returning({ id: jobs.id })
    return Boolean(row)
  }

  /** How the images of these runs were (or were not) attached to their asset states. */
  async outcomesForRuns(accountId: string, runIds: readonly string[]): Promise<Array<{ id: number; variantId: string; status: string; reason: string | null;
    runId?: string; nodeId?: string; renderKey?: string; mediaObjectId?: string; errorCode?: string }>> {
    if (!runIds.length) return []
    const rows = await this.db.select({ id: jobs.id, variantId: jobs.variantId, status: jobs.status, reason: jobs.reason,
      runId: jobs.runId, nodeId: jobs.nodeId, renderKey: jobs.renderKey, output: tasks.output, errorCode: tasks.errorCode }).from(jobs)
      .leftJoin(tasks, and(eq(tasks.id, jobs.taskId), eq(tasks.accountId, jobs.accountId)))
      .where(and(eq(jobs.accountId, accountId), inArray(jobs.runId, [...runIds]))).orderBy(asc(jobs.id))
    return rows.map(({ output, errorCode, ...row }) => {
      const mediaObjectId = generatedImageIds(output)[0]
      return { ...row, ...(mediaObjectId ? { mediaObjectId } : {}), ...(errorCode ? { errorCode } : {}) }
    })
  }

  /**
   * A failure that retrying cannot fix (a constraint the attachment would break): the job ends, and
   * its image waits as a candidate the person may adopt instead of being retried for ever.
   */
  async skipConflict(id: number) {
    const ended = await this.db.update(jobs).set({ status: 'skipped', reason: 'sync_conflict', attempts: sql`${jobs.attempts} + 1`, updatedAt: new Date() })
      .where(and(eq(jobs.id, id), inArray(jobs.status, ['ready', 'retry']))).returning({ id: jobs.id })
    this.#notify(ended.map(row => row.id))
  }

  /** Where one job stands, for the agent waiting on it: ended (attached or not) or still on its way. */
  async jobState(accountId: string, id: number): Promise<'ended' | 'pending' | undefined> {
    const [row] = await this.db.select({ status: jobs.status }).from(jobs).where(and(eq(jobs.accountId, accountId), eq(jobs.id, id))).limit(1)
    if (!row) return undefined
    return row.status === 'done' || row.status === 'skipped' ? 'ended' : 'pending'
  }

  async deferFailure(id: number): Promise<ImageSyncNotice | void> {
    const exhausted = sql`${jobs.attempts} + 1 >= ${MAX_SYNC_FAILURES}`
    const [row] = await this.db.update(jobs).set({
      status: sql`case when ${exhausted} then 'skipped' else 'retry' end`,
      reason: sql`case when ${exhausted} then 'sync_failed' else 'storage_failed' end`,
      attempts: sql`${jobs.attempts} + 1`,
      availableAt: sql`clock_timestamp() + power(2, least(${jobs.attempts}, 12)) * interval '1 second'`, updatedAt: new Date() })
      .where(and(eq(jobs.id, id), inArray(jobs.status, ['ready', 'retry'])))
      .returning({ id: jobs.id, status: jobs.status, accountId: jobs.accountId, assetId: jobs.assetId })
    if (row?.status !== 'skipped') return
    this.#notify([row.id])
    const [asset] = await this.db.select({ type: storyAssets.scopeType, id: storyAssets.scopeId }).from(storyAssets)
      .where(and(eq(storyAssets.id, row.assetId), eq(storyAssets.accountId, row.accountId), isNull(storyAssets.deletedAt)))
    if (asset) return { accountId: row.accountId, assetId: row.assetId, scope: asset }
  }

  /** Keep one ordering fence per live target; never delete media or task history. */
  async cleanup(cutoff: Date, limit = 500): Promise<number> {
    const result = await this.db.execute(sql`
      WITH expired AS (
        SELECT j.id FROM story_asset_image_sync_jobs j
        WHERE j.status IN ('done', 'skipped') AND j.updated_at < ${cutoff.toISOString()}::timestamptz
          AND (NOT EXISTS (SELECT 1 FROM story_assets a JOIN story_asset_variants v ON v.story_asset_id = a.id
              WHERE a.id = j.asset_id AND v.id = j.variant_id AND a.account_id = j.account_id AND a.deleted_at IS NULL AND v.deleted_at IS NULL)
            OR ((j.reason IS NULL OR j.reason NOT IN ('candidate','manual_selection','superseded','sync_conflict','sync_failed'))
              AND (NOT j.is_primary OR NOT j.eligible OR j.reason = 'reused'
            OR EXISTS (SELECT 1 FROM story_asset_image_sync_jobs newer
              WHERE newer.account_id = j.account_id AND newer.variant_id = j.variant_id AND newer.is_primary
                AND newer.id > j.id AND newer.eligible AND newer.reason IS DISTINCT FROM 'reused'
                AND (newer.status <> 'pending' OR EXISTS (SELECT 1 FROM tasks t WHERE t.id = newer.task_id AND t.account_id = newer.account_id))))))
        ORDER BY j.updated_at, j.id LIMIT ${Math.max(1, Math.min(limit, 500))} FOR UPDATE OF j SKIP LOCKED
      ), removed AS (
        DELETE FROM story_asset_image_sync_jobs j USING expired e WHERE j.id = e.id
        RETURNING j.account_id, j.plan_id, j.identity_key, j.node_id, j.id, j.status, j.reason
      ), archived AS (
        INSERT INTO story_asset_image_receipts(account_id, plan_id, identity_key, node_id, last_job_id, status, reason)
        SELECT DISTINCT ON (account_id, plan_id, identity_key, node_id)
          account_id, plan_id, identity_key, node_id, id, status, reason FROM removed
        WHERE plan_id IS NOT NULL AND identity_key IS NOT NULL
        ORDER BY account_id, plan_id, identity_key, node_id, id DESC
        ON CONFLICT (account_id, plan_id, identity_key, node_id) DO UPDATE
        SET last_job_id = excluded.last_job_id, status = excluded.status, reason = excluded.reason
        WHERE excluded.last_job_id > story_asset_image_receipts.last_job_id
      ) SELECT id FROM removed`)
    return result.length
  }
}
