import { visualImpact } from '../visual-inputs'
import { readOverview } from '../overview'
import { ExecutionRefusal } from '../../../agent-kernel/public/execution'
import { shotExecution } from './shot-execution'
import { selectShots, shotList, continuationPlan, planNote } from './shot-selection'
import { z } from 'zod'

import type { AgentTool, JobOutcome, JobResult, JobTargetStatus, ToolContext } from '../../../agent-kernel/public/capability'
import { JOB_KINDS, type ProductionPorts, type ShotFact } from '../ports'
import { PACK, defineTool, existingWorkspaceOf, label, text, workspaceOf, writeFields } from './shared'

const RENDER_TIMEOUT_MS = 2 * 60 * 60_000
const basis = { basis: writeFields.basis }

/**
 * The capabilities that render. Images and videos run as ordinary canvas runs, so what they
 * produce sits on the canvas where the person can change and rerun it; the final cut joins the
 * finished shot videos on the platform itself.
 */

/** How long a job waits, after its renders ended, for the images to reach their asset states. */
export const ATTACH_TIMEOUT_MS = 10 * 60_000

// Only a known generation failure allows another paid attempt, after review.
function imageRecovery(row: { status: string; reason?: string | undefined }) {
  const { status, reason } = row
  if (status === 'done' || reason === 'reused') return { stage: 'complete', recovery: 'none' }
  if (['pending', 'waiting', 'ready', 'retry'].includes(status)) return { stage: 'attachment', recovery: 'wait' }
  if (reason === 'generation_failed') return { stage: 'generation', recovery: 'confirm_retry' }
  if (reason === 'sync_failed') return { stage: 'attachment', recovery: 'retry_sync_or_adopt' }
  if (reason === 'requirements_changed') return { stage: 'attachment', recovery: 'replan' }
  if (['candidate', 'superseded', 'manual_selection', 'sync_conflict'].includes(reason ?? '')) {
    return { stage: 'candidate', recovery: 'review_candidate' }
  }
  return { stage: 'attachment', recovery: reason === 'output_unavailable' ? 'check_file' : 'inspect_history' }
}

/**
 * What rendered reference images became: how many states have an image, which runs failed and why,
 * and which images were attached to their states or wait as candidates. Images still on their way
 * to their states keep the job running (`continueWith` their attachments), so the result is read
 * once it is known, not while it is half done (docs/design/agent-plaza/14 §2).
 */
export const assetImageRunResult = async (ports: ProductionPorts, context: ToolContext, outcome: JobOutcome): Promise<JobResult> => {
  const workspace = await workspaceOf(context)
  const runs = outcome.targets.filter(target => target.kind === JOB_KINDS.run)
  const waited = outcome.targets.some(target => target.kind === JOB_KINDS.imageSync)
  const failedRuns = runs.filter(target => target.status !== 'succeeded')
  const failed = failedRuns.length
  // A rendered image counts only once it is attached to its asset state; say which were not, and why.
  let bindings: Awaited<ReturnType<NonNullable<ProductionPorts['canvas']['imageBindings']>>> = []
  try { bindings = await ports.canvas.imageBindings?.(context, workspace, runs.map(target => target.refId)) ?? [] }
  catch {
    return { status: 'partial', summary: 'The render wait ended, but attachment results could not be read. Completion is unknown; inspect the asset states before deciding whether another render is needed.',
      data: { code: 'ASSET_IMAGE_RESULTS_UNAVAILABLE', stage: 'attachment_lookup', recovery: 'inspect_history', runIds: runs.map(run => run.refId) } }
  }
  const attaching = bindings.filter(row => ['pending', 'waiting', 'ready', 'retry'].includes(row.status))
  const waitOn = attaching.flatMap(row => row.id ? [row.id] : [])
  if (!waited && waitOn.length) return {
    status: 'succeeded', summary: `${waitOn.length} rendered image${waitOn.length === 1 ? ' is' : 's are'} being attached to ${waitOn.length === 1 ? 'its asset state' : 'their asset states'}.`,
    continueWith: { targets: waitOn.map(refId => ({ kind: JOB_KINDS.imageSync, refId })), timeoutMs: ATTACH_TIMEOUT_MS },
  }
  const overview = await readOverview(ports.reader, context, workspace)
  const states = overview.assets.flatMap(asset => asset.states.map(state => ({ asset: asset.name, ...state })))
  const without = states.filter(state => state.images === 0)
  // A failed run says why (a provider out of quota, a refused prompt): the agent tells the person the cause, not only that it failed.
  const errors = failed ? await ports.canvas.runErrors?.(context, failedRuns.map(target => target.refId)).catch(() => []) ?? [] : []
  const reasons = [...new Set(errors.map(error => error.reason))]
  const bound = bindings.filter(row => row.status === 'done')
  const unbound = bindings.filter(row => row.status === 'skipped' && row.reason !== 'reused')
  const kept = unbound.filter(row => imageRecovery(row).stage === 'candidate')
  const syncFailed = unbound.filter(row => row.reason === 'sync_failed')
  const stale = unbound.filter(row => row.reason === 'requirements_changed')
  // A successful canvas run without any attachment rows is not proof that an
  // image reached an asset state. The sync store normally emits one outcome
  // per rendered image; an empty response means that the durable result is
  // unavailable (or the run was not connected to the sync lifecycle). Keep
  // this as an explicit partial fact so the Agent can decide whether to
  // inspect, retry, revise, or continue without us choosing for it.
  const successfulRuns = runs.filter(run => run.status === 'succeeded')
  const reported = new Set(bindings.map(row => row.runId))
  const missing = successfulRuns.filter(run => !reported.has(run.refId) && !(runs.length === 1 && reported.has(undefined)))
  const attachmentResultsMissing = missing.length > 0
  const why = (reason?: string): string => reason === 'requirements_changed' ? 'made for an earlier version of the asset description or the style'
    : reason === 'candidate' ? 'saved for adoption as requested'
    : reason === 'manual_selection' || reason === 'manually_kept' ? 'the person chose another image for this state'
    : reason === 'sync_conflict' ? 'it could not be attached to the state'
    : reason === 'superseded' ? 'a newer image of the same state replaced it'
    : reason === 'output_unavailable' ? 'the image file is not available'
    : reason === 'generation_failed' ? 'image generation did not succeed'
    : reason === 'sync_failed' ? 'attachment retries exhausted. Retry sync or adopt this file in the asset panel. Do not render again'
    : reason === 'storage_failed' ? 'attaching failed and is being retried' : reason ?? 'not attached'
  const bindingNote = bindings.length
    ? ` Of the ${bindings.length} images rendered, ${bound.length} were attached to their asset states.`
      + `${attaching.length ? ` ${attaching.length} rendered but not on ${attaching.length === 1 ? 'its state' : 'their states'} yet (${attaching.map(row => `${row.ref}${row.reason ? `: ${why(row.reason)}` : ''}`).join('; ')}); the image stays on the canvas and appears on its state once it is attached.` : ''}`
      + `${unbound.length ? ` Not attached: ${unbound.map(row => `${row.ref} (${why(row.reason)})`).join('; ')}.` : ''}`
      + `${kept.length ? ` The images not attached wait as candidates: the person adopts one in the asset panel${kept.some(row => row.reason !== 'sync_conflict') ? ', or asks for an edit that replaces their image (edit_asset_image with replace)' : ''}. Rendering them again changes nothing.` : ''}`
      + `${stale.length ? ` Plan the affected images again using the current asset description and style.` : ''}`
    : ''
  const hasSuccess = bound.length > 0 || bindings.some(row => row.reason === 'reused') || (unbound.length > 0 && successfulRuns.length > 0)
  const status = attachmentResultsMissing ? 'partial' : failed || unbound.some(row => row.reason !== 'candidate') || attaching.length ? hasSuccess || attaching.length ? 'partial' : 'failed' : 'succeeded'
  const missingResultsNote = attachmentResultsMissing
    ? ` ${missing.length} render${missing.length === 1 ? ' run ended' : ' runs ended'}, but no attachment result was returned; completion is unknown. Inspect the asset states before deciding what to do next.`
    : ''
  return { status,
    summary: `${states.length - without.length} of ${states.length} asset states have a reference image.${failed ? ` ${failed} of ${runs.length} runs did not finish successfully${reasons.length ? `: ${reasons.join('; ')}` : ''}.` : ''}${missingResultsNote}${bindingNote}`,
    data: { ...(attachmentResultsMissing ? { code: bindings.length ? 'ASSET_IMAGE_RESULTS_PARTIAL' : 'ASSET_IMAGE_RESULTS_EMPTY', missingRunIds: missing.map(run => run.refId), stage: 'attachment_lookup', recovery: 'inspect_history', runIds: runs.map(run => run.refId), successfulRunIds: successfulRuns.map(run => run.refId) } : {}),
      withoutImage: without.slice(0, 30).map(state => ({ ref: state.ref, asset: state.asset, state: state.title })),
      ...(bindings.length ? { images: bindings.slice(0, 80).map(row => ({ ...row, ...imageRecovery(row) })) } : {}),
      ...(errors.length ? { runErrors: errors } : {}),
      ...(unbound.length ? { notAttached: unbound.slice(0, 30).map(row => ({ ref: row.ref, reason: row.reason ?? 'unknown', ...imageRecovery(row) })) } : {}) },
    // What changed, for the review to show: the states that got an image, or wait for one.
    artifacts: [{ pack: PACK, kind: 'assets', label: label(context.locale, 'Reference images', '资产参考图'),
      ...([...bound, ...attaching, ...kept, ...syncFailed].length ? { refs: [...new Set([...bound, ...attaching, ...kept, ...syncFailed].map(row => row.ref))].slice(0, 30) } : {}) }] }
}

const selectClips = (shots: readonly ShotFact[], requested: readonly string[] | undefined) => {
  const byId = new Map(shots.map(shot => [shot.id, shot]))
  const wanted = requested ? requested.map(id => byId.get(id)) : shots
  const unknown = requested?.filter(id => !byId.has(id)) ?? []
  if (unknown.length) return { error: `Unknown shots: ${unknown.join(', ')}. Shot ids are in the state.` }
  const finished = (shot: ShotFact) => Boolean(shot.videoMediaObjectId)
  const missing = wanted.filter((shot): shot is ShotFact => Boolean(shot) && !finished(shot!))
  if (missing.length) return { error: `These shots have no finished video yet: ${missing.map(shot => `#${shot.index} ${shot.id} (${shot.status.replace('_', ' ')})`).join(', ')}. Render them, or name the shots to join.` }
  const joined = wanted.filter((shot): shot is ShotFact => Boolean(shot?.videoMediaObjectId))
  const trims = junctionTrims(joined)
  const clips = joined.map((shot, i) => ({ mediaObjectId: shot.videoMediaObjectId!, shotId: shot.id, label: `#${shot.index}${shot.title ? ` ${shot.title}` : ''}`.slice(0, 200), ...trims[i] }))
  if (!clips.length) return { error: 'There is no finished shot video to join.' }
  const aligned = trims.filter(trim => trim.trimStartMs !== undefined).length
  return { clips, aligned }
}

export const generationTools = (ports: ProductionPorts): AgentTool[] => {
  const reconcileRuns = (title: (context: ToolContext) => string): NonNullable<AgentTool['reconcile']> => async context => {
    const workspace = existingWorkspaceOf(context)
    if (!workspace) return undefined
    const runIds = await ports.canvas.findRunsByIdempotencyPrefix(context, workspace, context.idempotencyKey)
    if (!runIds.length) return undefined
    return { status: 'succeeded', receipt: { runIds }, result: { status: 'started',
      summary: 'The existing canvas runs were recovered from their durable request identities.',
      job: { title: title(context), targets: runIds.map(refId => ({ kind: JOB_KINDS.run, refId })), timeoutMs: RENDER_TIMEOUT_MS } } }
  }
  const cancelRuns: AgentTool['cancel'] = async (context, _args, targets) => { for (const target of targets) await ports.canvas.cancelRun(context, target.refId) }
  const shotScope = z.union([z.enum(['all', 'missing']), z.array(z.string().min(1).max(120)).min(1).max(80)])
    .describe('"all": every compiled shot; "missing": compiled shots without a finished video, including failed ones; or the ids of the shots to render.')

  return [
    defineTool({
      name: 'generate_asset_images', direct: true, generation: 'image',
      execution: { kind: 'external', version: 1, plan: 'required', query: 'receipt', cancellable: true,
        targets: [JOB_KINDS.run], observations: [JOB_KINDS.imageSync] },
      planned: {
        prepare: async (context, args, fixed) => {
          const workspace = existingWorkspaceOf(context)
          if (!workspace || !ports.canvas.prepareAssetRuns) throw new ExecutionRefusal('plan_changed', 'The prepared image workspace is unavailable.')
          return ports.canvas.prepareAssetRuns(context, workspace, args, fixed)
        },
        receipt: shotExecution(ports).receipt,
      },
      description: text(
        'Render eligible reference images from a named plan. The person confirms this batch separately. An asset review alone does not start generation. The rendered images may be bound or held for adoption. Compilation uses the images available at that time.',
        '生成指定计划中满足条件的参考图。用户单独确认本批范围后才生成。确认清单不会触发出图。生成结果可能绑定到资产，也可能作为候选等待采纳。镜头编译使用编译当时可用的图片。'),
      parameters: z.object({ planId: z.string().min(1).max(200).optional().describe('The image plan to render, from a tool result; omit it to render this workspace\'s latest plan.'),
        only: z.array(z.string().min(1).max(260)).min(1).max(200).optional().describe('Restrict this batch to the listed missing state or state#view refs. Kept pictures are not regenerated.'),
        regenerate: z.array(z.string().min(1).max(200)).min(1).max(40).optional().describe('Refs of asset states whose existing reference image is rendered again from this plan. A state not named here keeps the image it has.'), ...basis }),
      kind: 'job', sideEffect: 'spend', requires: ['assets'], reads: ['style'], reviewInputs: ['script', 'style', 'assets'], produces: ['assets'], checkpoint: 'assets', reviewKey: 'images', keyCheckpoint: true,
      describe: (_args, locale) => ({ title: label(locale, 'Generate reference images', '生成参考图') }),
      estimate: async (context, args) => ports.canvas.estimateAssetImages(context, await workspaceOf(context), { ...(args.planId ? { planId: args.planId } : {}), ...(args.regenerate ? { regenerate: args.regenerate } : {}), ...(args.only ? { only: args.only } : {}) }),
      execute: async (context, args) => {
        const workspace = await workspaceOf(context)
        const placed = await ports.canvas.placeAssetImages(context, workspace, { ...(args.planId ? { planId: args.planId } : {}), ...(args.regenerate ? { regenerate: args.regenerate } : {}), ...(args.only ? { only: args.only } : {}) })
        if (args.planId && placed.planId !== args.planId) return { status: 'error', summary: 'The requested image plan is no longer available.' }
        if (placed.unknownStates.length) return { status: 'error', summary: `These asset states do not exist: ${placed.unknownStates.join(', ')}. State refs are in the state.` }
        if (!placed.nodeIds.length) return { status: 'error', summary: `Image plan ${placed.planId ?? args.planId ?? ''} has no reference image that can be rendered${placed.skipped ? ` (${placed.skipped} items wait on something missing)` : ''}.${placed.outdated?.length ? ` Planned for an earlier description: ${placed.outdated.join(', ')}; ask revise_assets to plan their images again.` : ''}` }
        const started = await ports.canvas.runAssetImages(context, workspace, { sectionId: placed.sectionId, nodeIds: placed.nodeIds, idempotencyKey: context.idempotencyKey, again: placed.refreshedNodeIds })
        const styleNote = `${placed.restyled ? ` The prompts of ${placed.restyled} asset states were made under another style and were brought to the current style first.` : ''}`
          + `${placed.unrestyled?.length ? ` Left out, made under another style that could not be replaced: ${placed.unrestyled.join(', ')}; revise those assets to plan their images again.` : ''}`
          + `${placed.outdated?.length ? ` Left out, planned for an earlier description of the state (rendering would draw the old look): ${placed.outdated.join(', ')}; ask revise_assets to plan their images again, then render that plan.` : ''}`
        if (!started.runIds.length && started.refused?.length) return { status: 'error', summary: `No image render was accepted: ${[...new Set(started.refused.map(entry => entry.reason))].join('; ')}.${styleNote}`, data: { refused: started.refused } }
        if (!started.runIds.length) return started.deferred
          ? { status: 'ok', summary: `${started.deferred} reference images are still rendering. No duplicate render was started.${styleNote}`, data: { stage: 'rendering', deferredNodeIds: started.deferredNodeIds } }
          : { status: 'ok', summary: `Every reference image of this plan already exists.${styleNote}` }
        const refusedNote = started.refused?.length ? ` ${started.refused.length} were not started, the platform refused them: ${[...new Set(started.refused.map(entry => entry.reason))].join('; ')}.` : ''
        return { status: 'started',
          summary: `${(started.rendering ?? placed.nodeIds.length) - (started.refused?.length ?? 0)} reference images are rendering.${refusedNote}${started.deferred ? ` ${started.deferred} more are made from images rendering now and need another call once those are done.` : ''}${styleNote}`,
          job: { title: label(context.locale, 'Reference images', '参考图'), targets: started.runIds.map(refId => ({ kind: JOB_KINDS.run, refId })), timeoutMs: RENDER_TIMEOUT_MS } }
      },
      reconcile: reconcileRuns(context => label(context.locale, 'Reference images', '参考图')),
      complete: async (context, _args, outcome) => assetImageRunResult(ports, context, outcome),
      cancel: cancelRuns,
    }),
    defineTool({
      name: 'generate_shot_videos', generation: 'video',
      execution: { kind: 'external', version: 1, plan: 'required', query: 'receipt', cancellable: true, targets: [JOB_KINDS.run] },
      planned: shotExecution(ports),
      description: text(
        'Render compiled shots for credits. Running shots are excluded. A retry with unchanged inputs is a new generation from the same prompt and references.',
        '使用积分生成已编译的镜头视频。正在生成的镜头会被排除。输入未变时，重试是使用同一份提示词和引用进行新的生成。'),
      parameters: z.object({ ...visualImpact, shots: shotScope, ...basis,
        pickupPrompt:z.string().trim().min(1).max(12000).optional().describe('Optional standalone pickup. Use pickupId and exactly one compiled template shot in shots. Generate a separate video node using its model and media references, with this new prompt. Does not alter the storyboard.'),
        pickupSeconds:z.number().positive().optional(),
        pickupId: z.string().min(1).max(512).optional().describe('For an editing room pickup, copy its exact event id. The same request may have several authorized batches.') }),
      kind: 'job', sideEffect: 'spend', requires: ['shots'], waitsForObservations: 'assets', reviewInputs: ['storyboard', 'compilation'], produces: ['shots'], checkpoint: 'shots', keyCheckpoint: true, direct: true,
      describe: (args, locale) => ({ title: label(locale, 'Generate shot videos', '生成镜头视频'),
        ...(Array.isArray(args.shots) ? { items: args.shots.map(id => ({ label: id })) } : { items: [{ label: args.shots === 'all' ? label(locale, 'Every compiled shot', '全部已编译镜头') : label(locale, 'Shots without a finished video', '尚无成品视频的镜头') }] }) }),
      estimate: async (context, args) => {
        const workspace = await workspaceOf(context)
        const shots = (await readOverview(ports.reader, context, workspace)).shots
        const { render } = continuationPlan(shots, selectShots(shots, args.shots).chosen)
        return ports.canvas.estimate(context, workspace, render.map(shot => shot.target!))
      },
      execute: async (context, args) => {
        const workspace = await workspaceOf(context)
        if(args.pickupId||args.pickupPrompt)return {status:'error',summary:'Pickups require a verified execution plan.'}
        const overviewShots = (await readOverview(ports.reader, context, workspace)).shots
        const { chosen, unknown, skippedStale } = selectShots(overviewShots, args.shots)
        const notCompiled = unknown.length ? ` Not compiled or unknown, left out: ${unknown.join(', ')}; compile a shot before rendering it.` : ''
        if (!chosen.length) return { status: unknown.length ? 'error' : 'ok', summary: skippedStale.length
          ? `No shot needs rendering from the current scope. Out of date and left for a recompile: ${shotList(skippedStale)}.${notCompiled}`
          : `No shot needs rendering: every compiled shot already has a video or is rendering.${notCompiled}` }
        const plan = continuationPlan(overviewShots, chosen)
        if (!plan.render.length) return { status: 'error', summary: `No shot can start now.${planNote(plan)}${notCompiled}` }
        // In storyboard order: a shot's run exists before the run of the shot that continues it.
        const { runIds, refused = [] } = await ports.canvas.run(context, workspace, plan.render.map(shot => shot.target!), context.idempotencyKey)
        const refusedTargets = new Map(refused.map(entry => [entry.target, entry.reason]))
        const rendering = plan.render.filter(shot => !refusedTargets.has(shot.target!))
        const notStarted = refused.length ? ` Not started, the platform refused them: ${plan.render.filter(shot => refusedTargets.has(shot.target!))
          .map(shot => `#${shot.index} ${shot.id} (${refusedTargets.get(shot.target!)})`).join('; ')}.` : ''
        return { status: 'started', summary: `${rendering.length} shots are rendering: ${rendering.map(shot => `#${shot.index}`).join(', ')}.${notStarted}${planNote(plan)}`
          + `${skippedStale.length ? ` Out of date and left for a recompile: ${shotList(skippedStale)}.` : ''}${notCompiled}`,
          job: { title: label(context.locale, `Shot videos ×${rendering.length}`, `镜头视频 ×${rendering.length}`), targets: runIds.map(refId => ({ kind: JOB_KINDS.run, refId })), timeoutMs: RENDER_TIMEOUT_MS } }
      },
      reconcile: reconcileRuns(context => label(context.locale, 'Shot videos', '镜头视频')),
      complete: async (context, _args, outcome) => {
        const workspace = existingWorkspaceOf(context)
        if (!workspace) return { status: 'partial', summary: 'The original workspace is unavailable.' }
        const overview = await readOverview(ports.reader, context, workspace)
        const byId = new Map(overview.shots.map(shot => [shot.id, shot]))
        const runOf = async (shot: ShotFact) => shot.target ? ports.canvas.findRunByIdempotencyKey(context, workspace, `${context.idempotencyKey}:node:${shot.target}`) : undefined
        const runs = new Map((await Promise.all(overview.shots.map(async shot => [shot.id, await runOf(shot)] as const))).filter((entry): entry is [string, string] => Boolean(entry[1])))
        // Older jobs only own their recorded runs. Any remaining work needs a new decision.
        const statusOf = new Map(outcome.targets.map(target => [target.refId, target.status]))
        const ranHere = (shot?: ShotFact) => shot && runs.has(shot.id) ? statusOf.get(runs.get(shot.id)!) : undefined
        // A continuation whose earlier shot's new render failed opened on that shot's version before (design 38).
        const onEarlier = overview.shots.filter(shot => shot.continues && ranHere(shot) === 'succeeded'
          && ranHere(byId.get(shot.continues.shot)!) !== undefined && ranHere(byId.get(shot.continues.shot)!) !== 'succeeded')
        const done = overview.shots.filter(shot => shot.status === 'succeeded')
        const failed = overview.shots.filter(shot => shot.status === 'failed')
        const bad = outcome.targets.filter(target => target.status !== 'succeeded').length
        return { status: bad === 0 ? 'succeeded' : bad === outcome.targets.length ? 'failed' : 'partial',
          summary: `${done.length} of ${overview.shots.length} shots have a video.${failed.length ? ` Failed: ${failed.map(shot => `#${shot.index} ${shot.id}`).join(', ')}.` : ''}`
            + `${onEarlier.length ? ` Opened on the earlier version of the shot they continue, whose new render failed: ${onEarlier.map(shot => `#${shot.index} ${shot.id} (continues #${byId.get(shot.continues!.shot)!.index})`).join(', ')}.` : ''}`,
          data: { failed: failed.slice(0, 30).map(shot => ({ id: shot.id, index: shot.index, reason: shot.error ?? 'unknown' })) },
          artifacts: [{ pack: PACK, kind: 'shots', label: label(context.locale, 'Generated videos', '镜头视频') }] }
      },
      cancel: cancelRuns,
    }),
    defineTool({
      name: 'render_final_cut', when: settings => settings.editing !== 'advanced' || settings.editingOwner === 'editor',
      execution: { kind: 'external', version: 1, plan: 'required', query: 'receipt', cancellable: true, targets: [JOB_KINDS.composition] },
      planned: {
        prepare: async (context, args) => {
          const workspace = existingWorkspaceOf(context)
          if (!workspace || !ports.compose?.prepare) throw new ExecutionRefusal('plan_changed', 'The composition workspace is unavailable.')
          const seen = await readOverview(ports.reader, context, workspace)
          const advanced = context.settings?.editing === 'advanced'
          const selected = advanced ? { clips: [] } : selectClips(seen.shots, args.shots)
          if ('error' in selected) throw new ExecutionRefusal('nothing_to_do', selected.error)
          const target = await ports.compose.prepare(context, workspace, seen, selected.clips)
          return { title: label(context.locale, 'Final cut', '成片'), summary: target.terms.label,
            targets: [target], timeoutMs: FINAL_CUT_WAIT_MS }
        },
        receipt: async (context, target) => {
          const workspace = existingWorkspaceOf(context)
          if (workspace && target.kind === JOB_KINDS.composition) return ports.compose.receipt?.(context, workspace, target.refId)
          return undefined
        },
      },
      description: text(
        'Join the finished shot videos, in storyboard order, into the final video. It keeps each shot\'s own sound and adds nothing. Without "shots" every shot must have a finished video; pass "shots" (ids, in the order wanted) to cut a different order or leave shots out. Where a shot continues the shot placed right before it and opens on its current last frame, the earlier shot ends on that frame and the continuing shot starts one frame in. It costs no generation credits. Render it again after a shot was replaced.',
        '把已完成的镜头视频按分镜顺序拼接为成片。保留每个镜头自带的声音，不添加任何内容。不带 shots 时要求每个镜头都有成品视频；传入 shots（按所需顺序排列的镜头标识）可以调整顺序或略去某些镜头。接续镜头紧跟在它所接续的镜头之后、且以该镜头当前尾帧开场时，上一镜停在那一帧，接续镜头从第二帧开始。它不消耗生成积分。某个镜头被替换后需要重新合成。'),
      parameters: z.object({ shots: z.array(z.string().min(1).max(120)).min(1).max(120).optional().describe('Shot ids in the order to join; omit for every shot in storyboard order.'), ...basis }),
      kind: 'job', direct:true, sideEffect: 'draft', requires: ['shots'], reads: ['edit'], reviewInputs: ['shots', 'edit'], produces: ['final'], checkpoint: 'final',
      execute: async (context, args) => {
        const workspace = await workspaceOf(context)
        const overview = await readOverview(ports.reader, context, workspace)
        if (context.settings?.editing === 'advanced' && ports.editing) {
          const { current } = await ports.editing.get(context, workspace)
          if (!current || current.state !== 'finalized') return { status: 'error', summary: 'Finalize the current shared edit before exporting.' }
          const { id } = await ports.compose.start(context, workspace, { clips: [], requestId: context.idempotencyKey })
          await ports.editing.record(context, context.idempotencyKey, { exportCount: 1 })
          return { status: 'started', summary: `Exporting finalized edit v${current.version}. Watch the final cut after it finishes.`, job: { title: label(context.locale, 'Final cut', '成片'), targets: [{ kind: JOB_KINDS.composition, refId: id }], timeoutMs: FINAL_CUT_WAIT_MS } }
        }
        const selected = selectClips(overview.shots, args.shots)
        if ('error' in selected) return { status: 'error', summary: selected.error }
        const { clips, aligned } = selected
        const { id } = await ports.compose.start(context, workspace, { clips, requestId: context.idempotencyKey })
        await ports.editing?.record(context, context.idempotencyKey, { exportCount: 1 })
        return { status: 'started', summary: `Joining ${clips.length} shots into the final cut.${aligned ? ` ${aligned} continuation${aligned === 1 ? '' : 's'} joined at the frame they open on: the earlier shot ends on that frame and the continuation starts one frame in.` : ''}`,
          job: { title: label(context.locale, 'Final cut', '成片'), targets: [{ kind: JOB_KINDS.composition, refId: id }], timeoutMs: FINAL_CUT_WAIT_MS } }
      },
      reconcile: async context => {
        const id = await ports.compose.findByRequestId(context, context.idempotencyKey)
        if (!id) return undefined
        return { status: 'succeeded', receipt: { compositionId: id }, result: { status: 'started',
          summary: 'The existing final cut request was recovered from its durable request identity.',
          job: { title: label(context.locale, 'Final cut', '成片'), targets: [{ kind: JOB_KINDS.composition, refId: id }], timeoutMs: FINAL_CUT_WAIT_MS } } }
      },
      complete: async (context, _args, outcome) => {
        const overview = await readOverview(ports.reader, context, await workspaceOf(context))
        const succeeded = outcome.targets[0]?.status === 'succeeded' && overview.finalCut?.status === 'succeeded'
          && outcome.targets[0].refId === overview.finalCut.id
        return succeeded
          ? { status: 'succeeded', summary: `The final cut is ready: ${overview.finalCut!.clips} shots joined.`,
              artifacts: [{ pack: PACK, kind: 'final', id: overview.finalCut!.id, label: label(context.locale, 'Final cut', '成片') }] }
          : { status: 'failed', summary: finalCutFailure(overview.finalCut) }
      },
      cancel: async (context, _args, targets) => { for (const target of targets) await ports.compose.cancel(context, target.refId) },
    }),
  ]
}

/**
 * Simple-mode joins at a continuation (docs/design/agent-plaza/37 §8): a continuation whose video opens on the
 * very video placed before it ends that one on the junction frame (the frames passed over after it are cut) and
 * starts one frame in (its first frame repeats the junction). A continuation rendered from another version of the
 * earlier shot, or placed after another shot, joins as it is.
 */
export const junctionTrims = (shots: readonly ShotFact[]): Array<{ trimStartMs?: number; trimEndMs?: number }> => {
  const trims: Array<{ trimStartMs?: number; trimEndMs?: number }> = shots.map(() => ({}))
  for (let i = 1; i < shots.length; i++) {
    const shot = shots[i]!, previous = shots[i - 1]!
    if (shot.continues?.shot !== previous.id || !shot.opensOnContinuedTail || !previous.tail) continue
    // Floor keeps the second frame: its timestamp is one whole frame period in.
    trims[i]!.trimStartMs = Math.max(1, Math.floor(1000 / (shot.tail?.frameRate ?? 24)))
    const { offsetSeconds, durationSeconds } = previous.tail
    if (offsetSeconds > 0 && durationSeconds && durationSeconds > offsetSeconds) {
      const end = Math.round((durationSeconds - offsetSeconds) * 1000)
      if (end > (trims[i - 1]!.trimStartMs ?? 0)) trims[i - 1]!.trimEndMs = end
    }
  }
  return trims
}

/**
 * How long the agent waits for a final cut: every attempt the composer may make, each with its lease, and a
 * margin for the queue (media-compose compositionWorstCaseMs: 2 × (20 + 2) minutes).
 */
export const FINAL_CUT_WAIT_MS = 50 * 60_000

const FAILURE_REASONS: Record<string, string> = {
  MEDIA_COMPOSITION_DOWNLOAD_FAILED: 'the shot videos could not be read from storage',
  MEDIA_COMPOSITION_ENCODE_FAILED: 'joining the videos failed',
  MEDIA_COMPOSITION_UPLOAD_FAILED: 'the result could not be saved to storage',
  MEDIA_COMPOSITION_TIMED_OUT: 'it took longer than allowed',
  MEDIA_COMPOSITION_OUT_OF_MEMORY: 'the server ran short of memory',
  MEDIA_COMPOSITION_NO_DISK: 'the server ran short of disk space',
  MEDIA_COMPOSITION_WORKER_LOST: 'the server process making it stopped',
  MEDIA_COMPOSITION_TOO_LARGE: 'the result is larger than allowed',
}

/** What the person and the agent are told about a final cut that did not come out, with the recorded reason. */
export const finalCutFailure = (cut: { status: string; errorCode?: string } | undefined): string => {
  if (cut && (cut.status === 'queued' || cut.status === 'running')) {
    return 'The final cut was still being made when the wait ended. The shot videos are unchanged; check it again later or render it again.'
  }
  const reason = cut?.errorCode ? ` (${FAILURE_REASONS[cut.errorCode] ?? 'it failed'}, ${cut.errorCode})` : ''
  return `The final cut could not be produced${reason}. The shot videos are unchanged; it can be tried again.`
}

export const targetStatus = (status: string | undefined): JobTargetStatus =>
  status === 'succeeded' ? 'succeeded' : status === 'failed' ? 'failed' : status === 'cancelled' ? 'cancelled' : 'pending'
