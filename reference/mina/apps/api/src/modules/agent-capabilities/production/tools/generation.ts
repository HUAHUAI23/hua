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
      data: { code: 'ASSET_IMAGE_RESULTS_UNAVAILABLE', stage: 'attachment_lookup', runIds: runs.map(run => run.refId) } }
  }
  const attaching = bindings.filter(row => ['pending', 'waiting', 'ready', 'retry'].includes(row.status))
  const waitOn = attaching.flatMap(row => row.id ? [row.id] : [])
  if (!waited && waitOn.length) return {
    status: 'succeeded', summary: `${waitOn.length} rendered image${waitOn.length === 1 ? ' is' : 's are'} being attached to ${waitOn.length === 1 ? 'its asset state' : 'their asset states'}.`,
    continueWith: { targets: waitOn.map(refId => ({ kind: JOB_KINDS.imageSync, refId })), timeoutMs: ATTACH_TIMEOUT_MS },
  }
  const overview = await ports.reader.overview(context, workspace)
  const states = overview.assets.flatMap(asset => asset.states.map(state => ({ asset: asset.name, ...state })))
  const without = states.filter(state => state.images === 0)
  // A failed run says why (a provider out of quota, a refused prompt): the agent tells the person the cause, not only that it failed.
  const errors = failed ? await ports.canvas.runErrors?.(context, failedRuns.map(target => target.refId)).catch(() => []) ?? [] : []
  const reasons = [...new Set(errors.map(error => error.reason))]
  const bound = bindings.filter(row => row.status === 'done')
  const unbound = bindings.filter(row => row.status === 'skipped' && row.reason !== 'reused')
  const kept = unbound.filter(row => row.reason === 'manual_selection' || row.reason === 'manually_kept' || row.reason === 'sync_conflict')
  const stale = unbound.filter(row => row.reason === 'requirements_changed')
  // A successful canvas run without any attachment rows is not proof that an
  // image reached an asset state. The sync store normally emits one outcome
  // per rendered image; an empty response means that the durable result is
  // unavailable (or the run was not connected to the sync lifecycle). Keep
  // this as an explicit partial fact so the Agent can decide whether to
  // inspect, retry, revise, or continue without us choosing for it.
  const successfulRuns = runs.filter(run => run.status === 'succeeded')
  const attachmentResultsMissing = successfulRuns.length > 0 && bindings.length === 0
  const why = (reason?: string): string => reason === 'requirements_changed' ? 'made for an earlier version of the asset description or the style'
    : reason === 'manual_selection' || reason === 'manually_kept' ? 'the person chose another image for this state'
    : reason === 'sync_conflict' ? 'it could not be attached to the state'
    : reason === 'superseded' ? 'a newer image of the same state replaced it'
    : reason === 'output_unavailable' ? 'the image file is not available'
    : reason === 'generation_failed' ? 'image generation did not succeed'
    : reason === 'storage_failed' ? 'attaching failed and is being retried' : reason ?? 'not attached'
  const bindingNote = bindings.length
    ? ` Of the ${bindings.length} images rendered, ${bound.length} were attached to their asset states.`
      + `${attaching.length ? ` ${attaching.length} rendered but not on ${attaching.length === 1 ? 'its state' : 'their states'} yet (${attaching.map(row => `${row.ref}${row.reason ? `: ${why(row.reason)}` : ''}`).join('; ')}); the image stays on the canvas and appears on its state once it is attached.` : ''}`
      + `${unbound.length ? ` Not attached: ${unbound.map(row => `${row.ref} (${why(row.reason)})`).join('; ')}.` : ''}`
      + `${kept.length ? ` The images not attached wait as candidates: the person adopts one in the asset panel${kept.some(row => row.reason !== 'sync_conflict') ? ', or asks for an edit that replaces their image (edit_asset_image with replace)' : ''}. Rendering them again changes nothing.` : ''}`
      + `${stale.length ? ` Rendering the plan again makes images for the current asset and style.` : ''}`
    : ''
  const hasSuccess = bound.length > 0 || bindings.some(row => row.reason === 'reused') || (unbound.length > 0 && successfulRuns.length > 0)
  const status = attachmentResultsMissing ? 'partial' : failed || unbound.length || attaching.length ? hasSuccess || attaching.length ? 'partial' : 'failed' : 'succeeded'
  const missingResultsNote = attachmentResultsMissing
    ? ` ${successfulRuns.length} render${successfulRuns.length === 1 ? ' run ended' : ' runs ended'}, but no attachment result was returned; completion is unknown. Inspect the asset states before deciding what to do next.`
    : ''
  return { status,
    summary: `${states.length - without.length} of ${states.length} asset states have a reference image.${failed ? ` ${failed} of ${runs.length} runs did not finish successfully${reasons.length ? `: ${reasons.join('; ')}` : ''}.` : ''}${missingResultsNote}${bindingNote}`,
    data: { ...(attachmentResultsMissing ? { code: 'ASSET_IMAGE_RESULTS_EMPTY', stage: 'attachment_lookup', runIds: runs.map(run => run.refId), successfulRunIds: successfulRuns.map(run => run.refId) } : {}),
      withoutImage: without.slice(0, 30).map(state => ({ ref: state.ref, asset: state.asset, state: state.title })),
      ...(bindings.length ? { images: bindings.slice(0, 80).map(row => ({ ...row,
        stage: row.reason === 'generation_failed' ? 'generation' : row.status === 'done' || row.reason === 'reused' ? 'complete' : 'attachment' })) } : {}),
      ...(errors.length ? { runErrors: errors } : {}),
      ...(unbound.length ? { notAttached: unbound.slice(0, 30).map(row => ({ ref: row.ref, reason: row.reason ?? 'unknown' })) } : {}) },
    // What changed, for the review to show: the states that got an image, or wait for one.
    artifacts: [{ pack: PACK, kind: 'assets', label: label(context.locale, 'Assets', '资产'),
      ...([...bound, ...attaching, ...kept].length ? { refs: [...new Set([...bound, ...attaching, ...kept].map(row => row.ref))].slice(0, 30) } : {}) }] }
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
  const selectShots = (shots: readonly ShotFact[], scope: 'all' | 'missing' | readonly string[]): { chosen: ShotFact[]; unknown: string[]; stale: ShotFact[]; skippedStale: ShotFact[] } => {
    const compiled = shots.filter(shot => shot.target)
    // Broad scopes leave out-of-date shots for a recompile and say so; naming a shot is a choice
    // to render it as it is (what it was compiled from), which is the caller's to make.
    if (scope === 'all') return { chosen: compiled.filter(shot => !shot.stale && shot.status !== 'running'), stale: [], skippedStale: compiled.filter(shot => shot.stale), unknown: [] }
    if (scope === 'missing') return { chosen: compiled.filter(shot => !shot.stale && (shot.status === 'ready' || shot.status === 'failed')), stale: [], skippedStale: compiled.filter(shot => shot.stale), unknown: [] }
    const byId = new Map(shots.map(shot => [shot.id, shot]))
    const chosen = scope.flatMap(id => { const shot = byId.get(id); return shot?.target ? [shot] : [] })
    return { chosen, stale: chosen.filter(shot => shot.stale), skippedStale: [], unknown: scope.filter(id => !byId.get(id)?.target) }
  }
  const shotList = (shots: readonly ShotFact[]) => shots.map(shot => `#${shot.index} ${shot.id}`).join(', ')
  /**
   * A shot that continues another opens on that shot's last frame. The platform holds a continuation until the
   * shot it continues has finished rendering, then reads its latest successful version, so every chosen shot is
   * started at once (docs/design/agent-plaza/38). A chosen continuation whose earlier shot has no video and is not
   * rendering brings that shot along; one whose earlier shot cannot be rendered (not compiled) is left out.
   */
  const continuationPlan = (shots: readonly ShotFact[], chosen: readonly ShotFact[]) => {
    const byId = new Map(shots.map(shot => [shot.id, shot]))
    const picked = new Map(chosen.map(shot => [shot.id, shot]))
    const brought: ShotFact[] = [], blocked: Array<{ shot: ShotFact; on: ShotFact }> = []
    const hasVideo = (shot: ShotFact) => Boolean(shot.videoMediaObjectId || shot.earlierVideo) || shot.status === 'running'
    const renderable = (shot: ShotFact, seen: Set<string>): boolean => {
      const previous = shot.continues ? byId.get(shot.continues.shot) : undefined
      if (!previous || picked.has(previous.id) || hasVideo(previous)) return true
      if (!previous.target || seen.has(previous.id) || !renderable(previous, new Set([...seen, previous.id]))) return false
      picked.set(previous.id, previous)
      brought.push(previous)
      return true
    }
    for (const shot of [...chosen].sort((a, b) => a.index - b.index)) {
      if (!picked.has(shot.id)) continue
      if (!renderable(shot, new Set([shot.id]))) {
        picked.delete(shot.id)
        blocked.push({ shot, on: byId.get(shot.continues!.shot)! })
      }
    }
    const render = [...picked.values()].sort((a, b) => a.index - b.index)
    const rendering = new Set(render.map(shot => shot.id))
    const waiting = render.flatMap(shot => {
      const previous = shot.continues ? byId.get(shot.continues.shot) : undefined
      return previous && (rendering.has(previous.id) || previous.status === 'running') ? [{ shot, on: previous }] : []
    })
    return { render, brought, blocked, waiting }
  }
  const planNote = (plan: ReturnType<typeof continuationPlan>) => [
    plan.brought.length ? ` Rendered along with the shots that continue them, having no video: ${shotList(plan.brought)}.` : '',
    plan.waiting.length ? ` Each of these starts once the shot it continues has finished rendering and reads that shot's new last frame as image 1 (its earlier version's if the new render fails): ${plan.waiting.map(({ shot, on }) => `#${shot.index} ${shot.id} (after #${on.index})`).join(', ')}.` : '',
    plan.blocked.length ? ` Not rendered, the shot they continue has no video and cannot be rendered: ${plan.blocked.map(({ shot, on }) => `#${shot.index} ${shot.id} (continues #${on.index} ${on.id}, ${on.status.replace('_', ' ')})`).join(', ')}.` : '',
  ].join('')
  const shotScope = z.union([z.enum(['all', 'missing']), z.array(z.string().min(1).max(120)).min(1).max(80)])
    .describe('"all": every compiled shot; "missing": compiled shots without a finished video, including failed ones; or the ids of the shots to render.')

  return [
    defineTool({
      name: 'generate_asset_images',
      description: text(
        'Render the reference images of an image plan (the "imagePlanId" a result of extract_assets or revise_assets named). Their nodes and prompts were put on the canvas when the plan was made; this renders them, and they are bound to their assets when they finish. This costs credits. Render reference images before compiling and rendering shots, since shots are compiled against the images that exist.',
        '生成某个图片计划中的参考图（即 extract_assets 或 revise_assets 结果里给出的 imagePlanId）。规划时节点和提示词已经放到画布上；这一步运行它们，完成后绑定到对应资产。这会消耗积分。先生成参考图，再编译和生成镜头，因为镜头是依据已有图片编译的。'),
      parameters: z.object({ planId: z.string().min(1).max(200).optional().describe('The image plan to render, from a tool result; omit it to render this workspace\'s latest plan.'),
        regenerate: z.array(z.string().min(1).max(200)).min(1).max(40).optional().describe('Refs of asset states whose existing reference image is rendered again from this plan. A state not named here keeps the image it has.'), ...basis }),
      kind: 'job', sideEffect: 'spend', requires: ['assets'], reads: ['style'], produces: ['assets'], checkpoint: 'assets', keyCheckpoint: true,
      describe: (_args, locale) => ({ title: label(locale, 'Generate reference images', '生成参考图') }),
      estimate: async (context, args) => ports.canvas.estimateAssetImages(context, await workspaceOf(context), { ...(args.planId ? { planId: args.planId } : {}), ...(args.regenerate ? { regenerate: args.regenerate } : {}) }),
      execute: async (context, args) => {
        const workspace = await workspaceOf(context)
        const placed = await ports.canvas.placeAssetImages(context, workspace, { ...(args.planId ? { planId: args.planId } : {}), ...(args.regenerate ? { regenerate: args.regenerate } : {}) })
        if (placed.unknownStates.length) return { status: 'error', summary: `These asset states do not exist: ${placed.unknownStates.join(', ')}. State refs are in the state.` }
        if (!placed.nodeIds.length) return { status: 'error', summary: `Image plan ${placed.planId ?? args.planId ?? ''} has no reference image that can be rendered${placed.skipped ? ` (${placed.skipped} items wait on something missing)` : ''}.${placed.outdated?.length ? ` Planned for an earlier description: ${placed.outdated.join(', ')}; ask revise_assets to plan their images again.` : ''}` }
        const started = await ports.canvas.runAssetImages(context, workspace, { sectionId: placed.sectionId, nodeIds: placed.nodeIds, idempotencyKey: context.idempotencyKey, again: placed.refreshedNodeIds })
        const styleNote = `${placed.restyled ? ` The prompts of ${placed.restyled} asset states were made under another style and were brought to the current style first.` : ''}`
          + `${placed.unrestyled?.length ? ` Left out, made under another style that could not be replaced: ${placed.unrestyled.join(', ')}; revise those assets to plan their images again.` : ''}`
          + `${placed.outdated?.length ? ` Left out, planned for an earlier description of the state (rendering would draw the old look): ${placed.outdated.join(', ')}; ask revise_assets to plan their images again, then render that plan.` : ''}`
          + `${placed.substitutedFor ? ` No image plan ${placed.substitutedFor} exists; rendered this workspace's latest plan ${placed.planId} instead.` : ''}`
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
      name: 'generate_shot_videos',
      description: text(
        'Render the videos of compiled shots. This is the expensive step and costs credits. A shot that failed can be rendered again as it is; when its failure names a cause in the prompt or the references, revise that shot first. Shots that are still rendering are left alone.',
        '生成已编译镜头的视频。这是最贵的一步，会消耗积分。失败的镜头可以原样重新生成；若失败原因指向提示词或参考图，先修订该镜头。仍在生成中的镜头不会被打断。'),
      parameters: z.object({ shots: shotScope, ...basis }),
      kind: 'job', sideEffect: 'spend', requires: ['shots'], produces: ['shots'], checkpoint: 'shots', direct: true,
      describe: (args, locale) => ({ title: label(locale, 'Generate shot videos', '生成镜头视频'),
        ...(Array.isArray(args.shots) ? { items: args.shots.map(id => ({ label: id })) } : { items: [{ label: args.shots === 'all' ? label(locale, 'Every compiled shot', '全部已编译镜头') : label(locale, 'Shots without a finished video', '尚无成品视频的镜头') }] }) }),
      estimate: async (context, args) => {
        const workspace = await workspaceOf(context)
        const shots = (await ports.reader.overview(context, workspace)).shots
        const { render } = continuationPlan(shots, selectShots(shots, args.shots).chosen)
        return ports.canvas.estimate(context, workspace, render.map(shot => shot.target!))
      },
      execute: async (context, args) => {
        const workspace = await workspaceOf(context)
        const overviewShots = (await ports.reader.overview(context, workspace)).shots
        const { chosen, unknown, stale, skippedStale } = selectShots(overviewShots, args.shots)
        const notCompiled = unknown.length ? ` Not compiled or unknown, left out: ${unknown.join(', ')}; compile a shot before rendering it.` : ''
        if (!chosen.length) return { status: unknown.length ? 'error' : 'ok', summary: skippedStale.length
          ? `No shot needs rendering from the current scope. Out of date and left for a recompile: ${shotList(skippedStale)}; name them to render them as they are.${notCompiled}`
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
          + `${stale.length ? ` Rendered as compiled although out of date: ${shotList(stale)}.` : ''}`
          + `${skippedStale.length ? ` Out of date and left for a recompile: ${shotList(skippedStale)}.` : ''}${notCompiled}`,
          job: { title: label(context.locale, `Shot videos ×${rendering.length}`, `镜头视频 ×${rendering.length}`), targets: runIds.map(refId => ({ kind: JOB_KINDS.run, refId })), timeoutMs: RENDER_TIMEOUT_MS } }
      },
      reconcile: reconcileRuns(context => label(context.locale, 'Shot videos', '镜头视频')),
      complete: async (context, args, outcome) => {
        const workspace = await workspaceOf(context)
        const overview = await ports.reader.overview(context, workspace)
        const byId = new Map(overview.shots.map(shot => [shot.id, shot]))
        const runOf = async (shot: ShotFact) => shot.target ? ports.canvas.findRunByIdempotencyKey(context, workspace, `${context.idempotencyKey}:node:${shot.target}`) : undefined
        const plan = continuationPlan(overview.shots, selectShots(overview.shots, args.shots).chosen)
        const runs = new Map((await Promise.all(overview.shots.map(async shot => [shot.id, await runOf(shot)] as const))).filter((entry): entry is [string, string] => Boolean(entry[1])))
        // A shot this job meant to render but never started (a job begun before every shot was started at once).
        const unstarted = plan.render.filter(shot => !runs.has(shot.id) && shot.status !== 'running')
        if (unstarted.length) {
          const { runIds } = await ports.canvas.run(context, workspace, unstarted.map(shot => shot.target!), context.idempotencyKey)
          const known = new Set(outcome.targets.map(target => target.refId))
          const fresh = runIds.filter(runId => !known.has(runId))
          if (fresh.length) return { status: 'succeeded', summary: `Rendering the shots not started yet: ${shotList(unstarted)}.`,
            continueWith: { targets: fresh.map(refId => ({ kind: JOB_KINDS.run, refId })), timeoutMs: RENDER_TIMEOUT_MS } }
        }
        const statusOf = new Map(outcome.targets.map(target => [target.refId, target.status]))
        const ranHere = (shot: ShotFact) => runs.has(shot.id) ? statusOf.get(runs.get(shot.id)!) : undefined
        // A continuation whose earlier shot's new render failed opened on that shot's version before (design 38).
        const onEarlier = overview.shots.filter(shot => shot.continues && ranHere(shot) === 'succeeded'
          && ranHere(byId.get(shot.continues.shot)!) !== undefined && ranHere(byId.get(shot.continues.shot)!) !== 'succeeded')
        const done = overview.shots.filter(shot => shot.status === 'succeeded')
        const failed = overview.shots.filter(shot => shot.status === 'failed')
        const bad = outcome.targets.filter(target => target.status !== 'succeeded').length
        return { status: bad === 0 && !plan.blocked.length ? 'succeeded' : bad === outcome.targets.length ? 'failed' : 'partial',
          summary: `${done.length} of ${overview.shots.length} shots have a video.${failed.length ? ` Failed: ${failed.map(shot => `#${shot.index} ${shot.id}`).join(', ')}.` : ''}`
            + `${onEarlier.length ? ` Opened on the earlier version of the shot they continue, whose new render failed: ${onEarlier.map(shot => `#${shot.index} ${shot.id} (continues #${byId.get(shot.continues!.shot)!.index})`).join(', ')}.` : ''}`
            + `${plan.blocked.length ? ` Not rendered, the shot they continue has no video and cannot be rendered: ${plan.blocked.map(({ shot, on }) => `#${shot.index} ${shot.id} (continues #${on.index} ${on.id})`).join(', ')}.` : ''}`,
          data: { failed: failed.slice(0, 30).map(shot => ({ id: shot.id, index: shot.index, reason: shot.error ?? 'unknown' })) },
          artifacts: [{ pack: PACK, kind: 'shots', label: label(context.locale, 'Shots', '镜头') }] }
      },
      cancel: cancelRuns,
    }),
    defineTool({
      name: 'render_final_cut',
      description: text(
        'Join the finished shot videos, in storyboard order, into the final video. It keeps each shot\'s own sound and adds nothing. Without "shots" every shot must have a finished video; pass "shots" (ids, in the order wanted) to cut a different order or leave shots out. Where a shot continues the shot placed right before it and opens on its current last frame, the earlier shot ends on that frame and the continuing shot starts one frame in. It costs no generation credits. Render it again after a shot was replaced.',
        '把已完成的镜头视频按分镜顺序拼接为成片。保留每个镜头自带的声音，不添加任何内容。不带 shots 时要求每个镜头都有成品视频；传入 shots（按所需顺序排列的镜头标识）可以调整顺序或略去某些镜头。接续镜头紧跟在它所接续的镜头之后、且以该镜头当前尾帧开场时，上一镜停在那一帧，接续镜头从第二帧开始。它不消耗生成积分。某个镜头被替换后需要重新合成。'),
      parameters: z.object({ shots: z.array(z.string().min(1).max(120)).min(1).max(120).optional().describe('Shot ids in the order to join; omit for every shot in storyboard order.'), ...basis }),
      kind: 'job', sideEffect: 'draft', requires: ['shots'], reads: ['edit'], produces: ['final'], checkpoint: 'final',
      execute: async (context, args) => {
        const workspace = await workspaceOf(context)
        const overview = await ports.reader.overview(context, workspace)
        if (context.settings?.editing === 'advanced' && ports.editing) {
          const { current } = await ports.editing.get(context, workspace)
          if (!current || current.state !== 'finalized') return { status: 'error', summary: 'Finalize the current shared edit before exporting.' }
          const { id } = await ports.compose.start(context, workspace, { clips: [], requestId: context.idempotencyKey })
          await ports.editing.record(context, context.idempotencyKey, { exportCount: 1 })
          return { status: 'started', summary: `Exporting finalized edit v${current.version}. Watch the final cut after it finishes.`, job: { title: label(context.locale, 'Final cut', '成片'), targets: [{ kind: JOB_KINDS.composition, refId: id }], timeoutMs: FINAL_CUT_WAIT_MS } }
        }
        const byId = new Map(overview.shots.map(shot => [shot.id, shot]))
        const wanted = args.shots ? args.shots.map(id => byId.get(id)) : overview.shots
        const unknown = args.shots?.filter(id => !byId.has(id)) ?? []
        if (unknown.length) return { status: 'error', summary: `Unknown shots: ${unknown.join(', ')}. Shot ids are in the state.` }
        const finished = (shot: ShotFact) => Boolean(shot.videoMediaObjectId)
        const missing = wanted.filter((shot): shot is ShotFact => Boolean(shot) && !finished(shot!))
        if (missing.length) return { status: 'error', summary: `These shots have no finished video yet: ${missing.map(shot => `#${shot.index} ${shot.id} (${shot.status.replace('_', ' ')})`).join(', ')}. Render them, or name the shots to join.` }
        const joined = wanted.filter((shot): shot is ShotFact => Boolean(shot?.videoMediaObjectId))
        const trims = junctionTrims(joined)
        const clips = joined.map((shot, i) => ({ mediaObjectId: shot.videoMediaObjectId!, shotId: shot.id, label: `#${shot.index}${shot.title ? ` ${shot.title}` : ''}`.slice(0, 200), ...trims[i] }))
        if (!clips.length) return { status: 'error', summary: 'There is no finished shot video to join.' }
        const aligned = trims.filter(trim => trim.trimStartMs !== undefined).length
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
        const overview = await ports.reader.overview(context, await workspaceOf(context))
        const succeeded = outcome.targets[0]?.status === 'succeeded' && overview.finalCut?.status === 'succeeded'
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
