import { HttpError } from '../../lib/http/http-error'
import type { MinaDbTransaction } from '../../db/client'
import { createHash } from 'node:crypto'
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { documentShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'
import { storyboardNodeInputDigest } from '@mina/contracts/modules/series/storyboard-video-sync'
import { normalizeStoryboardText, parseStoryboardProtocol } from '@mina/contracts/modules/series/storyboard-protocol'
import { diffEdit, editDurationMs, MediaObservationSchema, type MediaObservation, type WatchObservation } from '@mina/contracts/modules/production/edit-protocol'
import type { MediaComposition } from '@mina/contracts/modules/media/composition'
import { canvasMediaReferences, agentLlmCalls, agentObjectives, agentToolCalls, mediaObjects, mediaViewings } from '../../db/schema'
import type { SessionRef } from '../../modules/agent-kernel/public/capability'
import type { ProductionEditingPort, ProductionWorkspace, ShotFact, WorkspaceOverview } from '../../modules/agent-capabilities/video-studio/ports'
import { TakesRepository, type TakeNode } from '../../modules/production-editing/takes.repository'
import type { ProductionAdapterDeps } from './production'

/**
 * About how many input tokens one shot's review costs (docs/design/agent-plaza/30 §A5): the
 * observation when not cached (two frames a second), and the stills of the rendered shot and of the
 * reference shots it follows (two a second, four to sixteen each), every one of them its own image
 * at the source's resolution with `quality`, nine to an image with `economy`.
 */
export const reviewTokens = (seconds: number, cached: boolean, quality: boolean, perImage?: number): number => {
  const watched = Math.ceil(seconds * 2), stills = Math.min(16, Math.max(4, Math.round(seconds / 0.5)))
  const watch = cached ? 0 : quality ? watched * 1_100 : Math.ceil(watched / 6) * 2_000
  // What one picture costs depends on the model and its endpoint: measured from this account's own
  // recent reviews when there are any, else the usual cost of a picture that size.
  const images = quality ? stills : Math.ceil(stills / 9)
  const pictures = 2 * images * (perImage ?? (quality ? 1_100 : 1_500))
  return watch + pictures
}

/**
 * Input tokens one picture of a review cost lately, from the account's recent review calls (their
 * text counted at about two characters a token and taken off). Undefined when none was recorded.
 */
export const measuredReviewImageTokens = (calls: ReadonlyArray<{ inputTokens: number | null; media: number | null; characters: number | null }>): number | undefined => {
  const per = calls.flatMap(call => call.inputTokens && call.media ? [Math.max(0, call.inputTokens - (call.characters ?? 0) / 2) / call.media] : [])
    .filter(value => value > 0).sort((a, b) => a - b)
  return per.length ? Math.round(per[Math.floor(per.length / 2)]!) : undefined
}

export function createProductionEditing(deps: ProductionAdapterDeps, canvasOf: (accountId: string, workflowId: string) => Promise<{ snapshot: Awaited<ReturnType<ProductionAdapterDeps['canvasRooms']['snapshotForWorkflow']>> } | undefined>) {
  const service = deps.editing!, repository = new TakesRepository(deps.db)
  const scope = (session: SessionRef, workspace: ProductionWorkspace) => ({ accountId: session.accountId, ...workspace })
  const nodes = async (session: SessionRef, workspace: ProductionWorkspace): Promise<TakeNode[]> => {
    const [canvas, storyboard, runtime] = await Promise.all([
      canvasOf(session.accountId, workspace.workflowId), deps.documents.findCurrentDocument(session.accountId, { type: 'project', id: workspace.projectId }, 'storyboard', workspace.episodeId),
      deps.workflows.listNodeRuntime(workspace.workflowId, session.accountId),
    ])
    if (!canvas || !storyboard) return []
    const bindings = documentShotBindings(canvas.snapshot.shotBindings, storyboard.id), byId = new Map(canvas.snapshot.nodes.map(node => [node.id, node])), states = new Map(runtime.map(state => [state.nodeId, state]))
    return (parseStoryboardProtocol(normalizeStoryboardText(storyboard.content)).value ?? []).flatMap(shot => {
      const binding = shot.shotId ? bindings.get(shot.shotId) : undefined, node = binding ? byId.get(binding.video) : undefined
      if (!node || node.data.nodeType !== 'video_generation') return []
      const view = node.data.mediaView, currentTaskId = view?.taskId ?? states.get(node.id)?.latestTaskId
      return [{ nodeId: node.id, shotId: shot.shotId!, order: shot.index, digest: storyboardNodeInputDigest(node), ...(currentTaskId ? { currentTaskId } : {}),
        ...(view?.outputResourceId ? { currentResourceId: view.outputResourceId } : {}), ...(view?.outputIndex !== undefined ? { currentIndex: view.outputIndex } : {}) }]
    })
  }
  const round: ProductionEditingPort['round'] = async (session, key, phase, action, transaction, page) => {
    if (!transaction) return deps.db.transaction(tx => round(session, key, phase, action, tx, page))
    const tx = transaction
    // Short transaction only: the model/ffmpeg runs after the durable reservation commits.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'production-round:' + session.sessionId}))`)
    const [call] = await tx.select().from(agentToolCalls).where(and(eq(agentToolCalls.sessionId, session.sessionId), eq(agentToolCalls.idempotencyKey, key))).limit(1)
    const [objective] = call?.objectiveId ? await tx.select().from(agentObjectives).where(eq(agentObjectives.id, call.objectiveId)).limit(1).for('update') : await tx.select().from(agentObjectives).where(and(eq(agentObjectives.sessionId, session.sessionId), inArray(agentObjectives.status, ['active', 'waiting', 'paused', 'stalled', 'blocked', 'reconciling']))).limit(1).for('update')
    if (call?.objectiveId && objective?.revision !== call.objectiveRevision) return { allowed: false, used: 0, limit: 0, stopped: false }
    const field = phase === 'review' ? 'reviewRoundCount' : 'finalCheckCount'
    const receipt = (call?.receipt ?? {}) as Record<string, unknown>
    const marker = `productionRound:${phase}`
    const [fallback] = !objective ? await tx.execute(sql`select count(*) filter(where receipt->>${marker}='true')::int as used, bool_or(receipt->>'productionReviewStopped'='true') as stopped from agent_tool_calls where session_id=${session.sessionId} and objective_id is null`) : []
    let used = objective?.metrics[field] ?? Number((fallback as { used?: number } | undefined)?.used ?? 0)
    let stopped = phase === 'review' && Boolean(objective?.metrics.reviewStopped || (fallback as { stopped?: boolean } | undefined)?.stopped)
    const limit = session.settings?.reviewRounds ?? 3
    if (action === 'stop') {
      stopped = true
      if (objective) await tx.update(agentObjectives).set({ metrics: { ...objective.metrics, reviewStopped: 1 } }).where(eq(agentObjectives.id, objective.id))
      if (call) await tx.update(agentToolCalls).set({ receipt: { ...receipt, productionReviewStopped: true } }).where(eq(agentToolCalls.id, call.id))
    }
    // A page can continue the current round only once, against the same immutable selection.
    const prior = page && phase === 'review' && objective && used > 0 && page.offset > 0
      ? await tx.select({ receipt:agentToolCalls.receipt }).from(agentToolCalls).where(and(
        eq(agentToolCalls.sessionId,session.sessionId),eq(agentToolCalls.objectiveId,objective.id),
        eq(agentToolCalls.objectiveRevision,objective.revision),eq(agentToolCalls.name,'review_shots'),
        sql`${agentToolCalls.receipt}->'reviewPage'->>'scope'=${page.scope}`,
        sql`${agentToolCalls.receipt}->'reviewPage'->>'round'=${String(used)}`,
        sql`${agentToolCalls.receipt}->>${marker}='true'`)) : []
    const continuation = Boolean(page && prior.length && !prior.some(row =>
      (row.receipt as {reviewPage:{offset:number}}).reviewPage.offset === page.offset))
    const already = receipt[marker] === true
    if (action === 'reserve' && !already && !stopped && (continuation || used < limit)) {
      if (!call) throw new Error('A review needs a durable tool call before it can start.')
      if (!continuation) used++
      if (objective) await tx.update(agentObjectives).set({ metrics: { ...objective.metrics, [field]: used } }).where(eq(agentObjectives.id, objective.id))
      await tx.update(agentToolCalls).set({ receipt: { ...receipt, [marker]: true, ...(page ? { reviewPage:{...page, round:used,continuation} } : {}) } }).where(eq(agentToolCalls.id, call.id))
      return { allowed: true, used, limit, stopped }
    }
    if (action === 'release' && already) {
      if (!(receipt.reviewPage as {continuation?:boolean} | undefined)?.continuation) used = Math.max(0, used - 1)
      if (objective) await tx.update(agentObjectives).set({ metrics: { ...objective.metrics, [field]: used } }).where(eq(agentObjectives.id, objective.id))
      await tx.update(agentToolCalls).set({ receipt: { ...receipt, [marker]: false } }).where(eq(agentToolCalls.id, call!.id))
    }
    return { allowed: !stopped && (already || continuation || used < limit), used, limit, stopped }
  }
  const record: ProductionEditingPort['record'] = async (session, key, metrics) => deps.db.transaction(tx => recordIn(tx, session, key, metrics))
  const recordIn = async (tx: MinaDbTransaction, session: SessionRef, key: string, metrics: Record<string, number>) => {
    const [call] = await tx.select().from(agentToolCalls).where(and(eq(agentToolCalls.sessionId, session.sessionId), eq(agentToolCalls.idempotencyKey, session.sessionId + ':' + key))).limit(1).for('update')
    const [actual] = call ? [call] : await tx.select().from(agentToolCalls).where(and(eq(agentToolCalls.sessionId, session.sessionId), eq(agentToolCalls.idempotencyKey, key))).limit(1).for('update')
    if (!actual?.objectiveId) return
    const receipt = (actual.receipt ?? {}) as Record<string, unknown>, mark = 'metrics:' + createHash('sha256').update(key).digest('hex').slice(0, 20)
    if (receipt[mark]) return
    await tx.update(agentToolCalls).set({ receipt: { ...receipt, [mark]: true } }).where(eq(agentToolCalls.id, actual.id))
    for (const [field, delta] of Object.entries(metrics)) if (/^[a-zA-Z]+$/.test(field) && Number.isFinite(delta)) await tx.update(agentObjectives).set({ metrics: sql`jsonb_set(${agentObjectives.metrics}, array[${field}], to_jsonb(coalesce((${agentObjectives.metrics}->>${field})::int,0) + ${Math.round(delta)}::int))` }).where(eq(agentObjectives.id, actual.objectiveId))
  }
  const observations: NonNullable<ProductionEditingPort['observations']> = async (session, items) => {
    const found: WatchObservation[] = []
    for (const item of items) {
      const range = item.range ? [eq(mediaViewings.rangeFromMs, Math.round(item.range[0])), eq(mediaViewings.rangeToMs, Math.round(item.range[1]))] : [eq(mediaViewings.rangeFromMs, 0)]
      const [row] = await deps.db.select().from(mediaViewings)
        .where(and(eq(mediaViewings.accountId, session.accountId), eq(mediaViewings.mediaObjectId, item.mediaObjectId), ...range,
          // An observation counts only at the detail the session asked for: a quality one never reuses an economy one.
          session.settings?.viewing === 'quality' ? sql`${mediaViewings.density} like '%:full'` : sql`${mediaViewings.density} not like '%:full'`))
        .orderBy(desc(mediaViewings.createdAt)).limit(1)
      const result = row ? MediaObservationSchema.safeParse(row.result) : undefined
      found.push(row && result?.success
        ? { id: item.id, mediaObjectId: item.mediaObjectId, range: [row.rangeFromMs, row.rangeToMs], method: row.method, cached: true, result: result.data, tokens: 0, ...(row.metadata?.fallbackReason ? { fallbackReason: row.metadata.fallbackReason } : {}) }
        : { id: item.id, mediaObjectId: item.mediaObjectId, error: 'No saved observation of this material was found.',
          failure: { code: 'MEDIA_VIEWING_NOT_SAVED', stage: 'deliver', message: 'No saved observation of this material was found; watching it again observes it.' } })
    }
    return found
  }
  /** Kept on the call's receipt: the facts read "viewed" only for material whose observation reached the agent. */
  const delivered: NonNullable<ProductionEditingPort['delivered']> = async (session, key, ids) => {
    if (!ids.length) return
    await deps.db.transaction(async tx => {
      const [call] = await tx.select().from(agentToolCalls).where(and(eq(agentToolCalls.sessionId, session.sessionId), eq(agentToolCalls.idempotencyKey, key))).limit(1).for('update')
      if (!call) return
      const receipt = (call.receipt ?? {}) as Record<string, unknown>
      const previous = Array.isArray(receipt.deliveredMedia) ? receipt.deliveredMedia.filter((id): id is string => typeof id === 'string') : []
      await tx.update(agentToolCalls).set({ receipt: { ...receipt, deliveredMedia: [...new Set([...previous, ...ids])].slice(0, 200) } }).where(eq(agentToolCalls.id, call.id))
    })
  }
  const requireWriter = (session:SessionRef) => {
    if (session.settings?.editingOwner !== 'editor') throw new HttpError(409, 'EDITROOM_OWNS_EDIT',
      'Open the editing room to change this timeline.')
  }
  const port: ProductionEditingPort = {
    get: (session, workspace) => service.get(scope(session, workspace)),
    history: (session, workspace, before, limit) => service.history(scope(session, workspace), before, limit),
    version: (session, workspace, version) => service.version(scope(session, workspace), version),
    save: async (session, workspace, input, by, requestId, guard) => {
      requireWriter(session)
      const ids = [...new Set([...input.edit.clips.map(clip=>clip.take.mediaObjectId),
        ...(input.edit.audioRegions??[]).map(region=>region.mediaObjectId)])]
      if (ids.length) {
        const allowed = await deps.db.select({id:canvasMediaReferences.mediaObjectId}).from(canvasMediaReferences)
          .where(and(eq(canvasMediaReferences.workflowId,workspace.workflowId),
            eq(canvasMediaReferences.nodeId,'edit:'+workspace.episodeId),inArray(canvasMediaReferences.mediaObjectId,ids)))
        if (new Set(allowed.map(row=>row.id)).size!==ids.length)
          throw new HttpError(409,'EDITROOM_MATERIAL_MISSING','Refresh the room or add the selected material to the bin first.')
      }
      const saved = await service.save(scope(session, workspace), input, by, session.userId, requestId, guard)
      if (!('conflict' in saved)) await deps.publishEdit?.(scope(session, workspace), saved.current.version)
      return saved
    },
    acceptReview: async (session, workspace, input, commit) => {
      requireWriter(session)
      const account = scope(session, workspace)
      const result = await service.finalize(account, input.version, 'person', session.userId, input.hash, commit, input.documentId)
      return { current: result.current, afterCommit: async () => { await deps.publishEdit?.(account, result.current.version) } }
    },
    finalize: async (session, workspace, version, by, expectedHash, commit) => {
      requireWriter(session)
      const result = await service.finalize(scope(session, workspace), version, by, session.userId, expectedHash, commit)
      await deps.publishEdit?.(scope(session, workspace), result.current.version)
      return result
    },
    takes: async (session, workspace, query) => {
      const spec = await nodes(session, workspace), current = scope(session, workspace)
      const [page, draft] = await Promise.all([repository.list(current, spec, query), query.cursor ? Promise.resolve(undefined) : repository.draft(current, spec)])
      if (session.settings?.editing === 'advanced') await deps.ensurePreviews?.(session.accountId, session.userId, workspace.workflowId, page.items.map(item => item.mediaObjectId))
      // What each watched take shows, so ranges are chosen from facts rather than from the take's age or prompt.
      const observed = await repository.observations(current, page.items.map(item => item.mediaObjectId), session.settings?.viewing === 'quality' ? 'quality' : 'economy').catch(() => new Map<string, MediaObservation>())
      const items = page.items.map(item => {
        const found = observed.get(item.mediaObjectId)
        return found ? { ...item, observed: { summary: found.summary, ...(found.cuts ? { cuts: found.cuts } : {}),
          usable: found.usable.map(span => ({ from: span.from, to: span.to, note: span.note })),
          defects: found.defects.map(span => ({ from: span.from, to: span.to, kind: span.kind, note: span.note })) } } : item
      })
      return { ...page, items, ...(draft ? { draft } : {}) }
    },
    resolve: async (session, workspace, targets) => {
      const spec = await nodes(session, workspace), current = scope(session, workspace)
      const items: Awaited<ReturnType<ProductionEditingPort['resolve']>>['items'] = [], problems: string[] = []
      const add = (id: string, mediaObjectId: string, range?: [number, number], comparison?: string) => { if (!items.some(i => i.mediaObjectId === mediaObjectId && JSON.stringify(i.range) === JSON.stringify(range))) items.push({ id, mediaObjectId, ...(range ? { range } : {}), ...(comparison ? { comparison } : {}) }) }
      const assetsForWatch = targets.some(target => 'asset' in target)
        ? await deps.assets.listAssets(session.accountId, { type: 'project', id: workspace.projectId }, {}) : undefined
      for (const target of targets) {
        if ('cuts' in target) {
          if (session.settings?.editing !== 'advanced') { problems.push('Cuts are available in editor mode.'); continue }
          const edit = target.edit ?? (await service.get(current)).current?.edit
          if (!edit) { problems.push('There is no edit yet; pass the edit to look at its cuts before saving it.'); continue }
          for (let i = 1; i < edit.clips.length; i++) {
            const before = edit.clips[i - 1]!, after = edit.clips[i]!, id = `${before.id}:${after.id}`
            if (target.cuts !== 'all' && !target.cuts.includes(id) && !target.cuts.includes(after.id)) continue
            // A dissolve's overlap is part of the cut: the look covers it on both sides.
            const overlap = after.dissolveMs ?? 0
            add(`${id}:before`, before.take.mediaObjectId, [Math.max(before.in, before.out - Math.max(500, Math.round(overlap * (before.speed ?? 1)))), before.out])
            add(`${id}:after`, after.take.mediaObjectId, [after.in, Math.min(after.out, after.in + Math.max(500, Math.round(overlap * (after.speed ?? 1))))])
            // What a look at the footage does not show (40 §3.3): the edit's own operations at this cut.
            const operations = [...new Set([before, after].flatMap(clip => [
              clip.reframe && clip.reframe.zoom > 1 ? 'reframe' : '', clip.speed && clip.speed !== 1 ? 'speed' : '', clip.holdMs ? 'holdMs' : '',
            ]).concat(after.audioShiftMs ? ['audioShiftMs'] : [], overlap ? ['dissolveMs'] : []).filter(Boolean))]
            if (operations.length) problems.push(`Cut ${id}: this look shows the footage of both sides as it is; the edit's ${operations.join(', ')} at this cut are not in it. The exported final cut shows them.`)
          }
          if (edit.clips.length === 1) { const clip = edit.clips[0]!; add(clip.id, clip.take.mediaObjectId, [clip.in, clip.out]) }
        } else if ('finalCut' in target) {
          const final = (await deps.compositions.list(session.accountId, `episode:${workspace.episodeId}`, 1))[0]
          if (final?.outputMediaObjectId) add(final.id, final.outputMediaObjectId); else problems.push('There is no exported final cut yet.')
        } else if ('asset' in target) {
          const asset = assetsForWatch?.items.find(a => a.refKey === target.asset || a.variants.some(v => v.refKey === target.asset))
          const state = asset?.variants.find(v => v.refKey === target.asset) ?? asset?.variants.find(v => v.isDefault) ?? asset?.variants[0]
          const image = asset?.images.find(i => i.variantId === state?.id && i.isPrimary)
          if (image?.mediaObjectId) add(target.asset, image.mediaObjectId, undefined, target.compare ? JSON.stringify({ asset: asset?.description, state: state?.description }) : undefined)
          else problems.push(`No image exists for ${target.asset}.`)
        } else {
          let cursor: string | undefined, found = false
          do {
            const page = await repository.list(current, spec, { limit: 100, ...('shot' in target ? { shotId: target.shot } : {}), ...(cursor ? { cursor } : {}), ...('shot' in target && target.takes === 'current' ? { currentOnly: true } : {}) })
            for (const take of page.items) if ('shot' in target || take.id === target.take || take.mediaObjectId === target.take || take.taskId === target.take) {
              add(take.id, take.mediaObjectId, 'rangeMs' in target && target.rangeMs ? [Math.round(target.rangeMs[0]), Math.round(target.rangeMs[1])] : undefined); found = true
            }
            cursor = page.nextCursor
            // The chain input is bounded, and the caller is told which targets need another page.
            if (items.length >= 40) { problems.push('This viewing contains 40 materials. Watch the remaining takes in a separate call.'); break }
          } while (cursor && (!found || 'shot' in target))
          if (!found && 'take' in target) {
            const [media] = await deps.db.select({ id: mediaObjects.id }).from(canvasMediaReferences)
              .innerJoin(mediaObjects,eq(mediaObjects.id,canvasMediaReferences.mediaObjectId))
              .where(and(eq(canvasMediaReferences.workflowId,workspace.workflowId),
                eq(canvasMediaReferences.nodeId,'edit:'+workspace.episodeId),eq(mediaObjects.id,target.take),
                eq(mediaObjects.accountId,session.accountId),eq(mediaObjects.status,'ready'),
                inArray(mediaObjects.kind,['image','video','audio']),sql`${mediaObjects.deletedAt} is null`)).limit(1)
            if (media) {
              add(media.id,media.id,target.rangeMs ? [Math.round(target.rangeMs[0]),Math.round(target.rangeMs[1])] : undefined)
              found = true
            }
          }
          if (!found) problems.push(`Material ${'take' in target ? target.take : target.shot} could not be found.`)
        }
      }
      return { items: items.slice(0, 40), problems }
    },
    estimate: async (session, workspace, mediaIds) => {
      if (!mediaIds.length) return { tokens: 0, cached: 0 }
      // A quality viewing is cached apart from an economy one (its density ends in ":full").
      const quality = session.settings?.viewing === 'quality'
      const density = quality ? sql`and w.density like '%:full'` : sql`and w.density not like '%:full'`
      const rows = await deps.db.select({ id: mediaObjects.id, duration: mediaObjects.durationSeconds, cached: sql<boolean>`exists(select 1 from media_viewings w where w.account_id=${session.accountId} and w.media_object_id="media_objects"."id" and w.range_from_ms=0 ${density})` }).from(mediaObjects).where(and(eq(mediaObjects.accountId, session.accountId), inArray(mediaObjects.id, mediaIds)))
      const canvas = await canvasOf(session.accountId, workspace.workflowId)
      const video = canvas?.snapshot.nodes.find(node => node.data.nodeType === 'video_generation')
      let regenerationCredits: number | undefined, ownKey = false
      if (video?.data.nodeType === 'video_generation' && video.data.config.task) {
        const estimate = await deps.tasks.estimateTaskCost({ draft: video.data.config.task, mediaCounts: { inputImages: 0, firstFrame: 0, lastFrame: 0, referenceAudios: 0, referenceImages: 0, referenceVideos: 0 } }, session.accountId).catch(() => undefined)
        regenerationCredits = estimate?.estimatedCost
        ownKey = estimate?.billingMode === 'byok'
      }
      const recent = await deps.db.select({ inputTokens: agentLlmCalls.inputTokens,
        media: sql<number | null>`nullif(${agentLlmCalls.diagnostics}->'requestComposition'->>'media','')::int`,
        characters: sql<number | null>`nullif(${agentLlmCalls.diagnostics}->'requestComposition'->>'messages','')::int` })
        .from(agentLlmCalls).where(and(eq(agentLlmCalls.accountId, session.accountId), eq(agentLlmCalls.stepId, 'review.generate'), isNull(agentLlmCalls.errorCode), sql`${agentLlmCalls.startedAt} > now() - interval '30 days'`))
        .orderBy(desc(agentLlmCalls.startedAt)).limit(5).catch(() => [])
      const perImage = measuredReviewImageTokens(recent)
      return { tokens: rows.reduce((n, row) => n + reviewTokens(Math.max(1, Number(row.duration ?? 1)), row.cached, quality, perImage), 0), cached: rows.filter(row => row.cached).length,
        ...(regenerationCredits !== undefined ? { regenerationCredits } : {}), ...(ownKey ? { ownKey } : {}) }
    },
    round, record, observations, delivered,
    async receivedMedia(session, requested) {
      if (!requested.length) return []
      const calls = await deps.db.select({ ids: sql<unknown>`${agentToolCalls.receipt}->'deliveredMedia'` })
        .from(agentToolCalls).where(and(eq(agentToolCalls.sessionId, session.sessionId),
          sql`jsonb_typeof(${agentToolCalls.receipt}->'deliveredMedia') = 'array'`))
      const seen = new Set(calls.flatMap(row => Array.isArray(row.ids) ? row.ids : []))
      return requested.filter(id => seen.has(id))
    },
  }
  const facts = async (session: SessionRef, workspace: ProductionWorkspace, shots: ShotFact[], _final?: MediaComposition): Promise<Pick<WorkspaceOverview, 'edit' | 'review'>> => {
    const advanced = session.settings?.editing === 'advanced'
    const [{ current: edit }, phase, takeCounts] = await Promise.all([service.get(scope(session, workspace)), round(session, '', 'review'),
      advanced ? nodes(session, workspace).then(spec => repository.counts(scope(session, workspace), spec)).catch(() => new Map<string, { count: number; watched: number }>()) : Promise.resolve(new Map<string, { count: number; watched: number }>())])
    // Every take is footage for the edit; the state says how many each shot has and how many were watched.
    for (const shot of shots) { const counted = takeCounts.get(shot.id); if (counted) shot.takes = counted }
    const [objective] = await deps.db.select({ metrics: agentObjectives.metrics }).from(agentObjectives).where(and(eq(agentObjectives.sessionId, session.sessionId), inArray(agentObjectives.status, ['active','waiting','paused','blocked','stalled','reconciling']))).limit(1)
    const review = { used: phase.used, limit: phase.limit, finalChecks: objective?.metrics.finalCheckCount ?? 0, stopped: phase.stopped }
    if (!edit) return { review }
    const ids = [...new Set([...edit.edit.clips.map(clip => clip.take.mediaObjectId), ...(edit.edit.audioRegions ?? []).map(r => r.mediaObjectId)])]
    const ready = new Set((ids.length ? await deps.db.select({ id: mediaObjects.id }).from(mediaObjects).where(and(eq(mediaObjects.accountId, session.accountId), inArray(mediaObjects.id, ids), sql`${mediaObjects.deletedAt} is null`)) : []).map(m => m.id))
    const used = new Set(ids), missing = ids.filter(id => !ready.has(id))
    const unusedNewTakes = shots.filter(shot => shot.videoMediaObjectId && !used.has(shot.videoMediaObjectId)).length
    const [history, previous] = await Promise.all([
      service.history(scope(session, workspace), undefined, 100).catch(() => ({ items: [] as Array<{ version: number; hash: string | null }> })),
      edit.version > 1 ? service.version(scope(session, workspace), edit.version - 1).catch(() => undefined) : Promise.resolve(undefined),
    ])
    const identicalTo = history.items.find(item => item.version !== edit.version && item.hash === edit.hash)?.version
    const recentChanges = previous ? diffEdit(previous.current.edit, edit.edit).length : undefined
    return { review, edit: { documentId: edit.documentId, ...(edit.finalizedBy ? { finalizedBy: edit.finalizedBy } : {}), version: edit.version, state: edit.state, by: edit.by, hash: edit.hash, clips: edit.edit.clips.length, durationMs: editDurationMs(edit.edit), unusedNewTakes, missing,
      ...(identicalTo !== undefined ? { identicalTo } : {}), ...(recentChanges !== undefined ? { recentChanges } : {}) } }
  }
  return { port, facts, recordIn }
}
