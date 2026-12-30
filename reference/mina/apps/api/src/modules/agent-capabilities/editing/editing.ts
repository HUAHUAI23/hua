import { z } from 'zod'
import { SaveEditSchema, WatchChainResultSchema, WatchTargetSchema, diffEdit, type MediaViewingFailure, type WatchObservation } from '@mina/contracts/modules/production/edit-protocol'
import { digest } from '../../agent-kernel/public/execution-identity'
import { ToolRejectedError } from '../../agent-kernel/public/capability'
import type { ToolContext } from '../../agent-kernel/public/capability'
import type { AgentTool } from '../../agent-kernel/public/capability'
import { JOB_KINDS, type ChainOutcome, type ProductionPorts, type ProductionWorkspace } from '../studio-ports'
import { watchIndex, watchReport, watchStatistics } from './watch-result'
import { firstFrameContinuationFact, seamEditFacts } from '@mina/contracts/modules/series/shot-continuity-facts'
import { attributeRequest, callerContextOf, chainFailure, chainRunOf, chainExecution, defineTool, existingWorkspaceOf, label, PACK, text, workspaceOf, writeFields } from '../studio-ports'

const waitMs = 30 * 60_000

/**
 * A viewing's observations, read from the run's full reply. When that reply is missing or does not
 * parse, the facts are not lost: every material that was watched is saved in the viewing cache, and
 * is read back from there. Only when neither holds them is the viewing a failure, with its stage.
 */
async function readObservations(ports: ProductionPorts, context: ToolContext, result: ChainOutcome): Promise<{ observations: WatchObservation[]; rebuilt?: true } | { failure: MediaViewingFailure }> {
  let issues: string[] = []
  try {
    return { observations: WatchChainResultSchema.parse(JSON.parse(result.text)).observations }
  } catch (error) {
    issues = error instanceof SyntaxError ? [`$: invalid_json (${result.text.length} characters)`]
      : error && typeof error === 'object' && 'issues' in error && Array.isArray(error.issues) ? error.issues.slice(0, 12).map((issue: { path?: unknown[]; code?: string }) => `${issue.path?.join('.') || '$'}: ${issue.code ?? 'invalid'}`)
      : [error instanceof Error ? error.message.slice(0, 200) : 'unreadable']
    ports.log?.warn({ sessionId: context.sessionId, callId: context.callId, characters: result.text.length, issues }, 'A viewing reply could not be parsed; reading its observations from the viewing cache.')
  }
  const items = result.media ?? []
  const cached = items.length && ports.editing?.observations ? await ports.editing.observations(context, items).catch(error => {
    ports.log?.warn({ sessionId: context.sessionId, callId: context.callId, error: error instanceof Error ? error.message : String(error) }, 'Viewing observations could not be read back from the cache.')
    return []
  }) : []
  if (cached.some(observation => !('error' in observation))) return { observations: cached, rebuilt: true }
  return { failure: { code: 'WATCH_RESULT_UNREADABLE', stage: 'deliver', message: 'The reply of the viewing could not be read and no saved observation of its materials was found. Watching the same materials again reads any saved observation without new model use.', issues: issues.map(issue => issue.slice(0, 200)) } }
}
/** How many single-character edits turn one string into the other. */
const editDistance = (a: string, b: string): number => {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i]
    for (let j = 1; j <= b.length; j += 1) current.push(Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)))
    previous = current
  }
  return previous[b.length]!
}

/**
 * A material id copied with a character or two wrong is read as the one rendered take it can only
 * mean (docs/design/agent-plaza/30 §E23); the correction is reported, and an id close to none or to
 * several stays as written for the service to refuse.
 */
const respellMaterials = async (ports: ProductionPorts, context: ToolContext, workspace: Awaited<ReturnType<typeof workspaceOf>>,
  edit: { clips: Array<{ take: { mediaObjectId: string } }> }): Promise<string[]> => {
  if (!ports.editing) return []
  const known = new Set<string>()
  let cursor: string | undefined
  for (let page = 0; page < 10; page += 1) {
    const taken = await ports.editing.takes(context, workspace, { limit: 100, ...(cursor ? { cursor } : {}) }).catch(() => undefined)
    for (const take of taken?.items ?? []) known.add(take.mediaObjectId)
    cursor = taken?.nextCursor
    if (!cursor) break
  }
  const notes: string[] = []
  for (const [index, clip] of edit.clips.entries()) {
    const written = clip.take.mediaObjectId
    if (!known.size || known.has(written)) continue
    const near = [...known].filter(id => Math.abs(id.length - written.length) <= 2 && editDistance(id, written) <= 2)
    if (near.length !== 1) continue
    clip.take.mediaObjectId = near[0]!
    notes.push(`Clip ${index + 1}: material ${written} does not exist; read as ${near[0]}, the one rendered take it differs from by a character or two.`)
  }
  return notes
}

export const editingTools = (ports: ProductionPorts): AgentTool[] => [
  defineTool({
    name: 'read_edit', when: settings => settings.editingOwner === 'editor',
    description: text('Inspect the saved timeline, clip IDs, audio regions and revision. Follow nextOffset.', '分页读取已保存的时间线、片段 ID、音频区域和版本。'),
    parameters: z.object({ offset:z.number().int().nonnegative().default(0), limit:z.number().int().min(1).max(40).default(16) }),
    kind:'instant', sideEffect:'read', execution:{kind:'local'}, requires:[], produces:[], reads:['edit'],
    execute: async (context, {offset,limit}) => {
      if (!ports.editing) return {status:'error',summary:'Editing unavailable.'}
      const {current} = await ports.editing.get(context,await workspaceOf(context))
      if (!current) return {status:'ok',summary:'Empty timeline. baseVersion=0'}
      const {clips,audioRegions=[],...rest} = current.edit
      const end = offset+limit
      const data = { ...current,edit:{...rest,clips:clips.slice(offset,end),audioRegions:audioRegions.slice(offset,end)},
        offset,...(end<Math.max(clips.length,audioRegions.length)?{nextOffset:end}:{}) }
      return {status:'ok',summary:JSON.stringify(data),data}
    },
  }),
  defineTool({
    name: 'list_takes', when: settings => settings.editing === 'advanced',
    description: text('List a bounded page of every rendered take of the shots: which take each shot currently shows, whether it was rendered from an earlier prompt ("stale"; it is footage all the same), whether it was watched, and for a watched take what the viewing found (summary, measured hard cuts, usable spans, defects). The first page includes a draft: the current takes in storyboard order, one clip per composition where hard cuts were measured. The draft is a starting point, not a cut. Times the viewing found (cuts, usable, defects) are seconds of the take\'s own time; the edit\'s in and out, and watch rangeMs, are milliseconds of that same time. Follow nextCursor for more.',
      '分页查看各镜头生成过的所有版本：每个镜头当前显示哪个版本、是否出自较早的提示词（stale，照样是可用素材）、是否看过，看过的版本附观看所得（概要、实测硬切、可用段、瑕疵）。第一页附一份草稿：按分镜顺序取当前版本，测到硬切的按构图分段。草稿只是起点，不是剪辑结果。观看所得的时间（硬切、可用段、瑕疵）是该版本自身时间的秒数；剪辑表的 in/out 和 watch 的 rangeMs 是同一时间的毫秒数。有 nextCursor 时继续翻页。'),
    parameters: z.object({ shotId: z.string().max(200).optional(), cursor: z.string().max(400).optional(), limit: z.number().int().min(1).max(100).default(40) }),
    kind: 'instant', sideEffect: 'read', requires: [], produces: [], reads: ['shots'],
    execute: async (context, args) => {
      if (!ports.editing) return { status: 'error', summary: 'Editing is unavailable.' }
      const workspace = await workspaceOf(context)
      const page = await ports.editing.takes(context, workspace, args)
      const unwatched = page.items.filter(take => !take.viewed && !take.missing).length
      // Continuation seams (docs/design/agent-plaza/36): where a shot opens on the last frame of the one before it.
      const overview = args.cursor ? undefined : await ports.reader.overview(context, workspace).catch(() => undefined)
      const shotById = new Map((overview?.shots ?? []).map(shot => [shot.id, shot]))
      // Where on the continued shot's own timeline the seam frame sits: the continuing shot opens there (design 37 §9).
      const seams = overview?.continuity === false ? [] : (overview?.shots ?? []).flatMap(shot => {
        if (!shot.continues) return []
        const tail = shotById.get(shot.continues.shot)?.tail
        const junction = tail && tail.offsetSeconds > 0 && tail.durationSeconds ? { junctionSeconds: Number((tail.durationSeconds - tail.offsetSeconds).toFixed(3)), passedOver: tail.skipped ?? [] } : {}
        return [{ shot: shot.id, continues: shot.continues.shot, ...(shot.opensOnContinuedTail ? {} : { opensOnShownVersion: false }),
          ...(shot.renderedWithoutContinuation ? { renderedBeforeContinuing: true } : {}), ...junction }]
      })
      const seamLine = (seam: typeof seams[number]) => `${seam.shot} continues ${seam.continues}${'junctionSeconds' in seam && seam.junctionSeconds !== undefined
        ? ` from ${seam.junctionSeconds}s of it (past the ${seam.passedOver.join(' and ')} after that)` : ' from its last frame'}${'renderedBeforeContinuing' in seam ? ', rendered before it continued it, so it did not read its last frame' : seam.opensOnShownVersion === false ? ', rendered from another version of it than the one shown' : ''}`
      // The compiled prompt says what @prev is in that shot: its opening, or the basis of its state (design 40 §1.4).
      const prompts = seams.flatMap(seam => { const prompt = shotById.get(seam.shot)?.compiledPrompt; return prompt ? [`Compiled video prompt of ${seam.shot}:\n${prompt}`] : [] })
      const seamText = seams.length ? `\nContinuation seams: ${seams.map(seamLine).join('; ')}.\n${[...seamEditFacts('en'), ...(overview?.video?.firstFrameOnly ? [firstFrameContinuationFact('en')] : [])].map(line => `- ${line}`).join('\n')}${prompts.length ? `\n${prompts.join('\n\n')}` : ''}` : ''
      return { status: 'ok', summary: `${page.items.length} takes${unwatched ? `, ${unwatched} not watched yet` : ''}.${page.draft ? ' The draft joins the current takes as they are; what stays, and from which take, is decided from what the takes show.' : ''}${page.nextCursor ? ' More takes remain; follow nextCursor.' : ''}${seamText}`, data: seams.length ? { ...page, seams } : page }
    },
  }),
  defineTool({
    name: 'watch', notifyOnResult: true, observes: 'assets',
    description: text('Observe takes, ranges of a take (rangeMs: milliseconds of the take\'s own time, the unit of the edit\'s in and out), current/all takes of a shot, edit cuts (of the saved edit, or of an edit passed in "edit" before it is saved), the exported final cut, or asset states. Returns cached factual picture, defects, usable spans, measured hard cuts and measured sound. Video falls back to frames in this same viewing. Cuts use source handles without rendering. No generation credits; model usage is metered. Use small target groups so every observation fits your context.', '查看素材版本、版本里的一段（rangeMs：该版本自身时间的毫秒，与剪辑表的 in/out 同一单位）、一镜当前或全部版本、剪辑切点（已保存的剪辑表，或在 edit 里传入的尚未保存的剪辑表）、成片或资产状态图。返回缓存的画面事实、瑕疵、可用段、实测硬切和实测声音时间线；视频失败在同次观看里回退看帧。切点只读原素材，不渲染。只消耗模型额度；请分小组观看，保证所有结果都能读完。'),
    parameters: z.object({ targets: z.array(WatchTargetSchema).min(1).max(40), ...writeFields }),
    kind: 'job', execution: chainExecution, sideEffect: 'read', requires: [], produces: [], reads: ['assets', 'shots', 'edit', 'final'],
    selectedRefs: (args, kind) => kind === 'assets' ? args.targets.flatMap(target => 'asset' in target ? [target.asset] : []) : undefined,
    readsFor: args => [...new Set(args.targets.flatMap(target => 'asset' in target ? ['assets']
      : 'finalCut' in target ? ['final'] : 'cuts' in target ? target.edit ? ['shots'] : ['shots', 'edit'] : ['shots']))],
    execute: async (context, args) => {
      if (!ports.editing) return { status: 'error', summary: 'Watching is unavailable.' }
      const workspace = await workspaceOf(context)
      const resolved = await ports.editing.resolve(context, workspace, args.targets)
      if (!resolved.items.length) return { status: 'error', summary: resolved.problems.join('\n') || 'No visual material is available.' }
      const finalCheck = args.targets.some(target => 'finalCut' in target)
      if (finalCheck) {
        const reserve = (tx?: import('../../../db/client').MinaDbTransaction) => ports.editing!.round(context, context.idempotencyKey, 'final', 'reserve', tx)
        const round = await (context.commit ? context.commit(reserve) : reserve())
        if (!round.allowed) return { status: 'ok', summary: `Final checks: ${round.used}/${round.limit}. Continue delivery with the unresolved issues in unmet.`, data: round }
      }
      const words = await attributeRequest(context, args.request, args.instruction)
      try {
        const { runId } = await ports.chains.invoke(context, workspace, { ...await callerContextOf(context), chain: 'watch', intent: { kind: 'watch', items: resolved.items }, request: words.request, idempotencyKey: context.idempotencyKey, ...(words.instruction ? { instruction: words.instruction } : {}) })
        return { status: 'started', summary: `Watching ${resolved.items.length} materials.${resolved.problems.length ? '\n' + resolved.problems.join('\n') : ''}`, job: { title: label(context.locale, 'Watch materials', '查看素材'), targets: [{ kind: JOB_KINDS.chain, refId: runId }], timeoutMs: waitMs } }
      } catch (error) {
        if (error instanceof ToolRejectedError) {
          if (finalCheck) await ports.editing.round(context, context.idempotencyKey, 'final', 'release')
          throw error
        }
        const accepted = await ports.chains.reconcile(context, workspace, { chain: 'watch', idempotencyKey: context.idempotencyKey })
        if (accepted) return { status: 'started', summary: 'The viewing was accepted.', job: { title: label(context.locale, 'Watch materials', '查看素材'), targets: [{ kind: JOB_KINDS.chain, refId: accepted.runId }], timeoutMs: waitMs } }
        throw error
      }
    },
    reconcile: async context => {
      const workspace = existingWorkspaceOf(context)
      if (!workspace) return undefined
      const accepted = await ports.chains.reconcile(context, workspace, { chain: 'watch', idempotencyKey: context.idempotencyKey })
      if (accepted) return { status: 'succeeded', result: { status: 'started', summary: 'Recovered the accepted viewing.', job: { title: label(context.locale, 'Watch materials', '查看素材'), targets: [{ kind: JOB_KINDS.chain, refId: accepted.runId }], timeoutMs: waitMs } } }
      return undefined
    },
    complete: async (context, _args, outcome) => {
      const run = chainRunOf(outcome), result = run ? await ports.chains.outcome(context, run.refId) : undefined
      const finalCheck = _args.targets.some(target => 'finalCut' in target)
      const release = async () => { if (finalCheck) await ports.editing?.round(context, context.idempotencyKey, 'final', 'release') }
      if (!result) { await release(); return { status: 'failed', summary: 'The viewing result could not be found.' } }
      const failed = chainFailure(result, 'Watching')
      if (failed) { await release(); return failed }
      const read = await readObservations(ports, context, result)
      if ('failure' in read) {
        await release()
        return { status: 'failed', summary: label(context.locale,
          `The viewing finished, but its observations could not be delivered: ${read.failure.message}`,
          `观看任务已结束，但观察结果没能送达：${read.failure.message}`), data: { failure: read.failure } }
      }
      // A factual observation belongs to the pinned media, even if the selected asset
      // acquired a different primary picture while the provider was working.
      const assetTargets = _args.targets.filter(target => 'asset' in target)
      const live = assetTargets.length && result.media?.length && ports.editing
        ? await ports.editing.resolve(context, await workspaceOf(context), assetTargets) : undefined
      const obsolete = live ? result.media!.filter(item => assetTargets.some(t => t.asset === item.id)
        && !live.items.some(current => current.id === item.id && current.mediaObjectId === item.mediaObjectId
          && (!item.comparisonHash || item.comparisonHash === digest(current.comparison ?? '')))) : []
      const observations = read.observations.filter(item => !obsolete.some(old => old.id === item.id && old.mediaObjectId === item.mediaObjectId))
      const changed = label(context.locale,
        'The media or comparison basis changed during observation. Stale observations were excluded.',
        '观察期间素材或对照依据发生了变化，已排除对应的旧结论。')
      if (!observations.length && obsolete.length) { await release(); return { status: 'failed', summary: changed } }
      const stats = watchStatistics(observations)
      await ports.editing?.record(context, context.idempotencyKey, { watchCount: observations.length, watchCacheHitCount: stats.watchCacheHitCount, watchVideoCount: stats.watchVideoCount, watchFrameCount: stats.watchFrameCount, watchFallbackCount: stats.watchFallbackCount, watchTokens: stats.watchTokens })
      const observed = stats.watched.filter(observation => observation.method !== 'waveform')
      if (observed.length) await ports.editing?.delivered?.(context, context.idempotencyKey, observed.map(observation => observation.mediaObjectId))
      const status = obsolete.length && stats.status === 'succeeded' ? 'partial' : stats.status
      if (status !== 'succeeded') await release()
      const notes = read.rebuilt ? [label(context.locale, 'The run\'s reply could not be read; these observations were read back from the viewing cache.', '本次运行的回复无法读取；以下观察结果从观看缓存中读回。')] : []
      if (obsolete.length) notes.push(changed)
      return { status, summary: watchReport(observations, context.locale, notes), data: { materials: watchIndex(observations) } }
    },
    cancel: async (context, args, targets) => {
      for (const target of targets) await ports.chains.cancel(context, target.refId)
      if (args.targets.some(target => 'finalCut' in target)) await ports.editing?.round(context, context.idempotencyKey, 'final', 'release')
    },
  }),
  defineTool({
    name: 'write_edit', when: settings => settings.editing === 'advanced' && settings.editingOwner === 'editor',
    description: text('Save the shared edit in milliseconds with stable clip IDs and baseVersion. A clip may also carry reframe {zoom, x, y}, speed, holdMs, audioShiftMs and dissolveMs (what each does is in the editing facts). Independent changes merge; competing fields return both versions. Content changes invalidate finalization. state=review submits it for review. In review modes accepting the edit finalizes it. finalize=true can finalize directly only in auto mode. Preserve manually edited clips until the person approves changing them. Auto mode watches cuts before finalizing.', '按毫秒保存共同剪辑表，保留片段 ID，提供 baseVersion。片段还可以带 reframe {zoom, x, y}、speed、holdMs、audioShiftMs、dissolveMs（各自的效果见剪辑能力事实）。独立字段自动合并，同字段冲突返回双方版本；内容变化令定稿失效。state=review 提交剪辑方案。审阅模式下，用户确认这份方案时同步定稿。只有自动模式下 finalize=true 可以直接定稿。用户亲手编辑的段落先问再改；全自动定稿前先看切点。'),
    onReview: async (session, reference, subject, tx) => {
      if (!ports.editing?.acceptReview || !reference || !subject.id || !subject.version || !subject.hash || session.settings?.editing !== 'advanced') {
        throw new ToolRejectedError('This edit cannot be finalized. Check the workspace, version and editing mode.')
      }
      const { current, afterCommit } = await ports.editing.acceptReview(session, reference as ProductionWorkspace,
        { documentId: subject.id, version: subject.version, hash: subject.hash }, write => write(tx))
      if (current.documentId !== subject.id || current.hash !== subject.hash || current.state !== 'finalized') {
        throw new ToolRejectedError('The edit no longer matches the reviewed content.')
      }
      return { applied: { ...subject, version: current.version }, ...(afterCommit ? { afterCommit } : {}) }
    },
    parameters: SaveEditSchema.extend({ finalize: z.boolean().default(false), confirmedUserChanges: z.boolean().default(false), ...writeFields }),
    kind: 'instant', sideEffect: 'draft', local: true, requires: ['shots'], reviewInputs: ['shots'], reads: ['shots', 'edit'], produces: ['edit'], checkpoint: 'edit', keyCheckpoint: true,
    execute: async (context, args) => {
      if (!ports.editing) return { status: 'error', summary: 'Editing is unavailable.' }
      const workspace = await workspaceOf(context), { current } = await ports.editing.get(context, workspace)
      const personal = new Set(current?.edit.clips.filter(clip => clip.lastEditedBy === 'person').map(clip => clip.id))
      const respelled = await respellMaterials(ports, context, workspace, args.edit)
      if (current && diffEdit(current.edit, args.edit).some(change => change.clipId && personal.has(change.clipId))) {
        const subject = digest({ action: 'personal-edit', workspace, document: current.documentId, version: current.version, hash: current.hash,
          baseVersion: args.baseVersion, edit: args.edit, state: args.state, finalize: args.finalize })
        const answer = await context.answeredQuestion?.(subject)
        if (answer?.optionId === 'keep') return { status: 'ok', summary: 'The person kept their edit. It was not changed.' }
        if (answer?.optionId !== 'change') return { status: 'ask', subject, question: label(context.locale,
          `Apply these changes to your clips in edit v${current.version}?`, `要修改你在剪辑第 ${current.version} 版中亲手剪过的段落吗？`),
          options: [{ id: 'change', label: label(context.locale, 'Apply these changes', '应用修改') },
            { id: 'keep', label: label(context.locale, 'Keep my edit', '保留我的剪辑') }], allowCustom: true }
      }
      const review = context.autonomy !== 'auto' && (args.state !== 'draft' || args.finalize)
      const saved = await ports.editing.save(context, workspace, review ? { ...args, state: 'review' } : args, 'agent', context.idempotencyKey, {
        commit: context.commit, version: current?.version ?? 0, ...(current ? { hash: current.hash } : {}),
      })
      if ('conflict' in saved) return { status: 'ok', summary: 'The same fields changed in both versions. Resolve the returned conflicts; neither edit was discarded.', data: saved }
      if (respelled.length) saved.corrections = [...respelled, ...(saved.corrections ?? [])]
      // A model-supplied flag or a quoted sentence cannot authorize the current edit.
      const result = args.finalize && context.autonomy === 'auto'
        ? await ports.editing.finalize(context, workspace, saved.current.version, 'agent', saved.current.hash, context.commit) : saved
      return { status: 'ok', review: review && result.current.state === 'review', summary: `Edit v${result.current.version} · ${result.current.state} · ${result.current.edit.clips.length} clips.${saved.corrections?.length ? '\n' + saved.corrections.join('\n') : ''}`, data: result,
        artifacts: [{ pack: PACK, kind: 'edit', id: result.current.documentId, version: result.current.version, hash: result.current.hash, label: label(context.locale, 'Edit', '剪辑') }] }
    },
  }),
]
