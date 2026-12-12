import { and, asc, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm'
import { assetAnchorRenderKey, assetImageIsCurrent, assetReferenceRequirements, assetStyleRevision,
  StoryAssetBindingSchema, type AssetScope, type StoryAsset } from '@mina/contracts/modules/story-assets'
import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { storyAssetImageSyncJobs as jobs, storyAssets, storyAssetVariants, storyAssetImages, styleProfiles,
  projectWorkflows, projects, mediaObjects, tasks, workflowRuns } from '../../db/schema'
import type { CreateRunWithSnapshotInput } from '../workflows/repositories/workflow-run.repository'
import { taskIdForCreateInput } from '../tasks/task-identity'
import { storyAssetFromRow, storyAssetVariantFromRow } from './story-asset-mappers'

export type ImageSyncNotice = { accountId: string; assetId: string; scope: AssetScope }
export interface StoryAssetImageCandidate { id: string; assetId: string; variantId: string; renderKey: string; mediaObjectId: string; createdAt: string; reason?: 'manual_selection' | 'sync_conflict' }
type Job = typeof jobs.$inferSelect
type AssetRow = typeof storyAssets.$inferSelect

async function scopeMatches(tx: MinaDbTransaction, asset: AssetRow, workflowId: string) {
  if (asset.scopeType === 'workflow') return asset.scopeId === workflowId
  const [membership] = await tx.select({ id: projects.id }).from(projectWorkflows)
    .innerJoin(projects, eq(projectWorkflows.projectId, projects.id))
    .where(and(eq(projectWorkflows.workflowId, workflowId), eq(projects.id, asset.scopeId),
      eq(projects.accountId, asset.accountId), isNull(projects.deletedAt))).limit(1)
  return Boolean(membership)
}

/** Missing business destinations never reject generation. Only valid targets get work. */
export async function prepareStoryAssetImageSync(tx: MinaDbTransaction, input: CreateRunWithSnapshotInput) {
  const selected = new Set(input.executableNodeIds)
  const nodes = input.snapshotNodes.filter(node => selected.has(node.id) && node.data.nodeType === 'image_generation')
    .sort((a, b) => {
      const key = (node: typeof a) => node.data.nodeType === 'image_generation' ? `${node.data.config.assetBinding?.storyAssetId}:${node.id}` : node.id
      return key(a).localeCompare(key(b))
    })
  type Target = { asset: AssetRow; variants: (typeof storyAssetVariants.$inferSelect)[]; domain: StoryAsset; styleRevision: string }
  const loaded = new Map<string, Target | null>()
  for (const node of nodes) {
    if (node.data.nodeType !== 'image_generation') continue
    const parsed = StoryAssetBindingSchema.safeParse(node.data.config.assetBinding)
    if (!parsed.success) continue
    const binding = parsed.data
    if (!loaded.has(binding.storyAssetId)) {
      const [asset] = await tx.select().from(storyAssets).where(and(eq(storyAssets.id, binding.storyAssetId),
        eq(storyAssets.accountId, input.run.accountId), isNull(storyAssets.deletedAt))).limit(1).for('update')
      if (!asset || !await scopeMatches(tx, asset, input.run.workflowId)) { loaded.set(binding.storyAssetId, null); continue }
      const variants = await tx.select().from(storyAssetVariants).where(and(eq(storyAssetVariants.storyAssetId, asset.id),
        eq(storyAssetVariants.accountId, input.run.accountId), isNull(storyAssetVariants.deletedAt))).orderBy(asc(storyAssetVariants.id)).for('update')
      const [style] = await tx.select().from(styleProfiles).where(and(eq(styleProfiles.accountId, input.run.accountId),
        eq(styleProfiles.scopeType, asset.scopeType), eq(styleProfiles.scopeId, asset.scopeId))).limit(1)
      loaded.set(asset.id, { asset, variants, domain: storyAssetFromRow(asset, [], [], variants.map(storyAssetVariantFromRow)),
        styleRevision: assetStyleRevision(style?.imageProfile) })
    }
    const target = loaded.get(binding.storyAssetId)
    const variant = target?.variants.find(item => item.id === binding.variantId)
    if (!target || !variant) continue
    const renderKey = binding.profile?.renderKey ?? assetAnchorRenderKey(target.asset.assetType)
    if (!assetReferenceRequirements(target.domain, storyAssetVariantFromRow(variant)).some(ref => ref.renderKey === renderKey)) continue
    if (renderKey === assetAnchorRenderKey(target.asset.assetType) && binding.isPrimary === false) continue
    const eligible = Boolean(binding.profile?.sourceRevision && binding.profile.styleRevision) && assetImageIsCurrent(target.domain,
      storyAssetVariantFromRow(variant), { variantId: variant.id, profile: binding.profile }, { styleRevision: target.styleRevision })
    await tx.insert(jobs).values({ accountId: input.run.accountId, runId: input.run.id, nodeId: node.id,
      taskId: taskIdForCreateInput(input.run.accountId, `workflow_run:${input.run.id}:node:${node.id}`),
      assetId: target.asset.id, variantId: variant.id, renderKey, profile: binding.profile ?? null,
      selectionVersion: variant.primarySelectionVersion, eligible,
      isPrimary: binding.isPrimary !== false && renderKey === assetAnchorRenderKey(target.asset.assetType),
      replacePrimary: binding.replacePrimary === true && binding.isPrimary !== false && renderKey === assetAnchorRenderKey(target.asset.assetType) })
  }
}

/** Rendered images that were not attached and wait for the person: kept back by their choice, or blocked by a conflict. */
export const CANDIDATE_REASONS = ['manual_selection', 'sync_conflict'] as const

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
      const resource = task.output?.resources.filter(r => r.kind === 'image' && r.role === 'generated_image' && r.mediaObjectId)
        .sort((a, b) => a.index - b.index || a.id.localeCompare(b.id))[0]
      if (!resource?.mediaObjectId) { await finish('skipped', 'output_unavailable'); return null }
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
      // Pending group reuse is not a new generation request. Genuine task creation
      // or a terminal failed start activates ordering; cached reuse never does.
      const [latest] = await tx.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.accountId, job.accountId),
        eq(jobs.variantId, job.variantId), eq(jobs.renderKey, job.renderKey), eq(jobs.eligible, true),
        sql`${jobs.reason} is distinct from 'reused'`,
        sql`(${jobs.status} <> 'pending' OR EXISTS (SELECT 1 FROM tasks t WHERE t.id = ${jobs.taskId} AND t.account_id = ${jobs.accountId}))`))
        .orderBy(desc(jobs.id)).limit(1)
      if (latest?.id !== job.id) { await finish('skipped', 'superseded'); return null }
      // A choice the person made after this run started always wins. A choice made before it is
      // kept too, unless the person asked this very image to replace it.
      if (variant.primarySelectionVersion !== job.selectionVersion || (job.isPrimary && !job.replacePrimary && variant.primarySelectionMode === 'manual')) {
        await finish('skipped', 'manual_selection'); return null
      }
      const images = await tx.select().from(storyAssetImages).where(and(eq(storyAssetImages.variantId, variant.id),
        eq(storyAssetImages.accountId, job.accountId), isNull(storyAssetImages.deletedAt)))
      const existing = images.find(image => image.isAutoManaged && image.profile?.renderKey === job.renderKey)
      const manual = images.some(image => !image.isAutoManaged && (job.isPrimary ? image.isPrimary : image.profile?.renderKey === job.renderKey))
      if (manual && !job.replacePrimary && (job.isPrimary || !existing)) { await finish('skipped', 'manual_selection'); return null }
      if (images.some(image => image.mediaObjectId === resource.mediaObjectId && image.id !== existing?.id)) {
        await finish('skipped', 'manually_kept'); return null
      }
      const [media] = await tx.select({ id: mediaObjects.id }).from(mediaObjects).where(and(eq(mediaObjects.id, resource.mediaObjectId),
        eq(mediaObjects.accountId, job.accountId), eq(mediaObjects.kind, 'image'), eq(mediaObjects.status, 'ready'),
        isNull(mediaObjects.deletedAt))).limit(1).for('share')
      if (!media) { await finish('skipped', 'output_unavailable'); return null }
      if (job.replacePrimary) {
        // The new image becomes the main one; every earlier image stays, so the person can switch back.
        // A state holds one automatic image per view (story_asset_images_auto_reference_uidx): the
        // one it had for this view is kept as an ordinary image, no longer managed or main.
        if (existing) await tx.update(storyAssetImages).set({ isAutoManaged: false, isPrimary: false, updatedAt: new Date() })
          .where(eq(storyAssetImages.id, existing.id))
        await tx.update(storyAssetImages).set({ isPrimary: false, updatedAt: new Date() })
          .where(and(eq(storyAssetImages.variantId, variant.id), eq(storyAssetImages.accountId, job.accountId), eq(storyAssetImages.isPrimary, true), isNull(storyAssetImages.deletedAt)))
        await tx.insert(storyAssetImages).values({ id: `story_asset_image_${crypto.randomUUID()}`,
          storyAssetId: asset.id, accountId: job.accountId, variantId: variant.id, mediaObjectId: media.id,
          refKey: `img_${crypto.randomUUID().replaceAll('-', '')}`, profile: job.profile, isPrimary: true,
          isAutoManaged: true, sortOrder: Math.floor(Date.now() / 1000) })
        await tx.update(storyAssetVariants).set({ primarySelectionMode: 'auto', primarySelectionVersion: sql`${storyAssetVariants.primarySelectionVersion} + 1` })
          .where(eq(storyAssetVariants.id, variant.id))
        await finish('done', 'replaced')
        return { accountId: job.accountId, assetId: asset.id, scope: { type: asset.scopeType, id: asset.scopeId } }
      }
      if (existing) {
        await tx.update(storyAssetImages).set({ mediaObjectId: media.id, profile: job.profile, isPrimary: job.isPrimary, updatedAt: new Date() })
          .where(eq(storyAssetImages.id, existing.id))
      } else {
        const inserted = await tx.insert(storyAssetImages).values({ id: `story_asset_image_${crypto.randomUUID()}`,
          storyAssetId: asset.id, accountId: job.accountId, variantId: variant.id, mediaObjectId: media.id,
          refKey: `img_${crypto.randomUUID().replaceAll('-', '')}`, profile: job.profile, isPrimary: job.isPrimary,
          isAutoManaged: true, sortOrder: Math.floor(Date.now() / 1000) }).onConflictDoNothing().returning({ id: storyAssetImages.id })
        if (!inserted.length) { await finish('skipped', 'manually_kept'); return null }
      }
      await finish('done', 'updated')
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
    const rows = await this.db.select({ id: jobs.id, variantId: jobs.variantId, assetId: jobs.assetId, renderKey: jobs.renderKey, reason: jobs.reason, createdAt: jobs.createdAt, output: tasks.output })
      .from(jobs).innerJoin(tasks, and(eq(tasks.id, jobs.taskId), eq(tasks.accountId, jobs.accountId)))
      .where(and(eq(jobs.accountId, accountId), inArray(jobs.variantId, [...variantIds]), eq(jobs.status, 'skipped'),
        inArray(jobs.reason, [...CANDIDATE_REASONS]), eq(tasks.status, 'succeeded')))
      .orderBy(desc(jobs.id)).limit(limit * 2)
    const media = rows.map(row => ({ row, mediaObjectId: row.output?.resources.filter(resource => resource.kind === 'image' && resource.role === 'generated_image' && resource.mediaObjectId)
      .sort((a, b) => a.index - b.index || a.id.localeCompare(b.id))[0]?.mediaObjectId })).filter((entry): entry is typeof entry & { mediaObjectId: string } => Boolean(entry.mediaObjectId))
    if (!media.length) return []
    const [attached, ready] = await Promise.all([
      this.db.select({ mediaObjectId: storyAssetImages.mediaObjectId }).from(storyAssetImages).where(and(eq(storyAssetImages.accountId, accountId),
        inArray(storyAssetImages.variantId, [...variantIds]), isNull(storyAssetImages.deletedAt))),
      this.db.select({ id: mediaObjects.id }).from(mediaObjects).where(and(eq(mediaObjects.accountId, accountId),
        inArray(mediaObjects.id, media.map(entry => entry.mediaObjectId)), eq(mediaObjects.status, 'ready'), isNull(mediaObjects.deletedAt))),
    ])
    const taken = new Set(attached.map(row => row.mediaObjectId)), live = new Set(ready.map(row => row.id))
    return media.filter(entry => !taken.has(entry.mediaObjectId) && live.has(entry.mediaObjectId)).slice(0, limit).map(entry => ({
      id: String(entry.row.id), assetId: entry.row.assetId, variantId: entry.row.variantId, renderKey: entry.row.renderKey,
      mediaObjectId: entry.mediaObjectId, createdAt: entry.row.createdAt.toISOString(),
      ...(entry.row.reason === 'manual_selection' || entry.row.reason === 'sync_conflict' ? { reason: entry.row.reason } : {}) }))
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

  /** The person takes a candidate as the state's main image; earlier images stay. */
  async adopt(accountId: string, candidateId: string): Promise<ImageSyncNotice | undefined> {
    return this.db.transaction(async tx => {
      const [job] = await tx.select().from(jobs).where(and(eq(jobs.accountId, accountId), eq(jobs.id, Number(candidateId)),
        eq(jobs.status, 'skipped'), inArray(jobs.reason, [...CANDIDATE_REASONS]))).limit(1).for('update')
      if (!job) return undefined
      const [task] = await tx.select().from(tasks).where(and(eq(tasks.id, job.taskId), eq(tasks.accountId, accountId))).limit(1)
      const mediaObjectId = task?.status === 'succeeded' ? task.output?.resources.filter(resource => resource.kind === 'image' && resource.role === 'generated_image' && resource.mediaObjectId)
        .sort((a, b) => a.index - b.index || a.id.localeCompare(b.id))[0]?.mediaObjectId : undefined
      if (!mediaObjectId) return undefined
      const [asset] = await tx.select().from(storyAssets).where(and(eq(storyAssets.id, job.assetId), eq(storyAssets.accountId, accountId), isNull(storyAssets.deletedAt))).limit(1).for('update')
      const [variant] = await tx.select().from(storyAssetVariants).where(and(eq(storyAssetVariants.id, job.variantId), eq(storyAssetVariants.accountId, accountId), isNull(storyAssetVariants.deletedAt))).limit(1).for('update')
      if (!asset || !variant) return undefined
      if (job.isPrimary) await tx.update(storyAssetImages).set({ isPrimary: false, updatedAt: new Date() })
        .where(and(eq(storyAssetImages.variantId, variant.id), eq(storyAssetImages.accountId, accountId), eq(storyAssetImages.isPrimary, true), isNull(storyAssetImages.deletedAt)))
      await tx.insert(storyAssetImages).values({ id: `story_asset_image_${crypto.randomUUID()}`, storyAssetId: asset.id, accountId, variantId: variant.id,
        mediaObjectId, refKey: `img_${crypto.randomUUID().replaceAll('-', '')}`, profile: job.profile, isPrimary: job.isPrimary,
        isAutoManaged: false, sortOrder: Math.floor(Date.now() / 1000) })
      // Adopting is the person's own choice: it is kept as theirs, like any image they pick.
      await tx.update(storyAssetVariants).set({ ...(job.isPrimary ? { primarySelectionMode: 'manual' } : {}), primarySelectionVersion: sql`${storyAssetVariants.primarySelectionVersion} + 1` })
        .where(eq(storyAssetVariants.id, variant.id))
      await tx.update(jobs).set({ status: 'done', reason: 'adopted', updatedAt: new Date() }).where(eq(jobs.id, job.id))
      return { accountId, assetId: asset.id, scope: { type: asset.scopeType, id: asset.scopeId } }
    })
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
      const mediaObjectId = output?.resources.find(resource => resource.kind === 'image' && resource.role === 'generated_image')?.mediaObjectId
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

  async deferFailure(id: number) {
    await this.db.update(jobs).set({ status: 'retry', reason: 'storage_failed', attempts: sql`${jobs.attempts} + 1`,
      availableAt: sql`clock_timestamp() + least(3600, power(2, least(${jobs.attempts}, 12))) * interval '1 second'`, updatedAt: new Date() })
      .where(and(eq(jobs.id, id), inArray(jobs.status, ['ready', 'retry'])))
  }

  /** Keep one ordering fence per live target; never delete media or task history. */
  async cleanup(cutoff: Date, limit = 500): Promise<number> {
    const result = await this.db.execute(sql`
      WITH expired AS (
        SELECT j.id FROM story_asset_image_sync_jobs j
        WHERE j.status IN ('done', 'skipped') AND j.updated_at < ${cutoff.toISOString()}::timestamptz
          AND (NOT j.eligible OR j.reason = 'reused'
            OR NOT EXISTS (SELECT 1 FROM story_assets a JOIN story_asset_variants v ON v.story_asset_id = a.id
              WHERE a.id = j.asset_id AND v.id = j.variant_id AND a.account_id = j.account_id AND a.deleted_at IS NULL AND v.deleted_at IS NULL)
            OR EXISTS (SELECT 1 FROM story_asset_image_sync_jobs newer
              WHERE newer.account_id = j.account_id AND newer.variant_id = j.variant_id AND newer.render_key = j.render_key
                AND newer.id > j.id AND newer.eligible AND newer.reason IS DISTINCT FROM 'reused'
                AND (newer.status <> 'pending' OR EXISTS (SELECT 1 FROM tasks t WHERE t.id = newer.task_id AND t.account_id = newer.account_id))))
        ORDER BY j.updated_at, j.id LIMIT ${Math.max(1, Math.min(limit, 500))} FOR UPDATE OF j SKIP LOCKED
      ) DELETE FROM story_asset_image_sync_jobs j USING expired e WHERE j.id = e.id RETURNING j.id`)
    return result.length
  }
}
