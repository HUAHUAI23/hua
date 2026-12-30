import { readOverview } from '../overview'
import { visualGaps, visualInputs, visualIssue } from '../visual-inputs'
import type { ShotFact, ProductionPorts } from '../ports'
import { digest } from '../../../agent-kernel/public/execution-identity'
import { ExecutionRefusal, type ExecutionTarget, type PlannedExecution, type PreparedTarget } from '../../../agent-kernel/public/execution'
import { JOB_KINDS } from '../ports'
import { continuationPlan, planNote, selectShots, shotList } from './shot-selection'
import { existingWorkspaceOf, label } from './shared'

type ShotArgs = { pickupPrompt?:string|undefined;pickupSeconds?:number|undefined; pickupId?:string | undefined; shots: 'all' | 'missing' | readonly string[]; visualImpact?: 'independent' | undefined }

const source = (shot: ShotFact) => digest({
  id: shot.id, target: shot.target, node: shot.node, seconds: shot.seconds, continues: shot.continues?.shot,
  input: shot.inputDigest, refs: shot.refs, bound: shot.bound, selected: shot.videoMediaObjectId, earlier: shot.earlierVideo,
})

/** The selection is evaluated once. Price validation and admission rebuild only these references. */
export const shotExecution = (ports: ProductionPorts): PlannedExecution<ShotArgs> => ({
  prepare: async (context, args, fixed) => {
    if (args.pickupId && !await ports.pickupOpen?.(context,args.pickupId)) {
      throw new ExecutionRefusal('plan_changed','The editing request is unavailable or closed.')
    }
    const workspace = existingWorkspaceOf(context)
    if (!workspace || !ports.canvas.prepareRuns) throw new ExecutionRefusal('plan_changed', 'The prepared workspace is unavailable.')
    const overview = await readOverview(ports.reader, context, workspace)
    const { shots } = overview
    const byId = new Map(shots.map(shot => [shot.id, shot]))
    if(args.pickupPrompt){
      const pickupId=args.pickupId
      const template=Array.isArray(args.shots)&&args.shots.length===1?byId.get(args.shots[0])?.node:undefined
      if(!pickupId||!template||!ports.canvas.preparePickup)throw new ExecutionRefusal('plan_changed','Choose a single compiled template and an approved pickup.')
      const id=fixed?.[0]?.key??'pickup_'+digest([pickupId,context.idempotencyKey,args.pickupPrompt]).slice(0,24)
      const item=await ports.canvas.preparePickup(context,workspace,{template,id,prompt:args.pickupPrompt,seconds:args.pickupSeconds})
      const accept=item.accept
      if(!accept||item.terms.key!==id)throw new ExecutionRefusal('plan_changed','Pickup target unavailable.')
      const selection={...item.terms.selection,pickupId,template,workspace:digest(workspace)}
      const title=label(context.locale,'Additional shot','独立补拍')
      return {title,summary:title+' · '+args.pickupPrompt,timeoutMs:2*60*60_000,targets:[{
        terms:{...item.terms,label:args.pickupPrompt.slice(0,160),selection,semanticHash:digest([selection,item.terms.semanticHash])},
        accept:async(tx,key)=>{
          if(!await ports.pickupOpen?.(context,pickupId,tx))throw new ExecutionRefusal('plan_changed','Pickup closed before admission.')
          return accept(tx,key)
        }
      }]}
    }
    const candidates: Array<{ shot: ShotFact; auto: boolean; previous?: ExecutionTarget }> = []
    const skipped = new Map<string, PreparedTarget>()
    let note = '', display = ''
    if (fixed) {
      for (const previous of fixed) {
        const shot = byId.get(String(previous.selection.shot))
        if (!shot || !shot.target || shot.stale || shot.continues && byId.get(shot.continues.shot)?.stale || shot.target !== previous.key || previous.selection.workspace !== digest(workspace)) {
          throw new ExecutionRefusal('plan_changed', 'A selected shot or its canvas target changed.')
        }
        if (shot.status === 'running' || (previous.automatic || args.shots === 'missing') && shot.videoMediaObjectId) {
          skipped.set(previous.key, { terms: previous, skip: shot.status === 'running' ? 'already_running' : 'already_satisfied' })
          continue
        }
        if (previous.selection.source !== source(shot)) {
          throw new ExecutionRefusal('plan_changed', 'The shot source, duration or continuation changed.')
        }
        candidates.push({ shot, auto: previous.automatic, previous })
      }
    } else {
      const ids = Array.isArray(args.shots) ? new Set(args.shots) : undefined
      const within = shots.filter(shot => !ids || ids.has(shot.id))
      const running = within.filter(shot => shot.status === 'running')
      const completed = args.shots === 'missing' ? within.filter(shot => shot.status === 'succeeded' && !shot.stale) : []
      const selection = selectShots(shots, args.shots)
      const plan = continuationPlan(shots, selection.chosen)
      note = planNote(plan)
        + (selection.unknown.length ? ` Not compiled or unknown: ${selection.unknown.join(', ')}.` : '')
        + (selection.skippedStale.length ? ` Out of date: ${shotList(selection.skippedStale)}.` : '')
      if (running.length) note += ` Already running: ${shotList(running)}.`
      if (completed.length) note += ` Completed: ${shotList(completed)}.`
      if (!plan.render.length) throw new ExecutionRefusal(running.length ? 'already_running' : 'nothing_to_do', `No shot can start now.${note}`)
      const waiting = plan.waiting.map(({ shot, on }) => `#${shot.index} ← #${on.index}`).join(', ')
      const omitted = [...selection.skippedStale, ...plan.blocked.map(x => x.shot)]
      display = label(context.locale,
        `Selected ${plan.render.length} shots (${shotList(plan.render)}).${note}`,
        [`共 ${plan.render.length} 镜（${shotList(plan.render)}），${plan.render.length - plan.waiting.length} 镜可先开始。`, waiting && `等待前镜尾帧（已包含）${waiting}。`,
          running.length && `生成中 ${running.length} 镜（${shotList(running)}）。`,
          completed.length && `已有 ${completed.length} 镜（${shotList(completed)}）。`,
          omitted.length && `需要重新编译或补齐依赖，已排除 ${shotList(omitted)}。`,
          selection.unknown.length && `未编译或未找到 ${selection.unknown.join('、')}。`].filter(Boolean).join(''))
      for (const shot of plan.render) candidates.push({ shot, auto: plan.brought.some(item => item.id === shot.id) })
    }
    const visuals = visualInputs(overview, context)
    const chosen = candidates.map(({ shot }) => shot)
    const issue = visualIssue(visuals, overview, 'generate_shot_videos', { ...args, shots: chosen.map(shot => shot.id) })
    if (issue) throw new ExecutionRefusal('plan_changed', issue)
    const missing = visualGaps(visuals, chosen, 'video')
    if (missing.length) {
      const labels = missing.map(item => item.label).join(context.locale === 'zh-Hans' ? '、' : ', ').slice(0, 400)
      display += label(context.locale, ` No image for ${labels}. No reference images will be generated.`,
        `缺少参考图的对象为${labels}。本批按当前镜头生成，不会额外补图。`)
    }
    const keys = [...new Set(candidates.map(({ shot }) => shot.target!))]
    const prepared = keys.length ? await ports.canvas.prepareRuns(context, workspace, keys) : []
    const byTarget = new Map(prepared.map(item => [item.terms.key, item]))
    const targets = new Map(skipped)
    for (const { shot, auto, previous } of candidates) {
      const key = shot.target!
      const item = byTarget.get(key)
      if (!item) throw new ExecutionRefusal('plan_changed', 'The canvas could not prepare every requested target.')
      if (targets.has(key)) throw new ExecutionRefusal('plan_changed', 'More than one selected shot owns the same canvas target.')
      const parent = shot.continues && byId.get(shot.continues.shot)
      const dependsOn = parent?.target && keys.includes(parent.target) && !parent.videoMediaObjectId && !parent.earlierVideo
        ? [parent.target] : []
      const selection = previous?.selection ?? { workspace: digest(workspace), source: source(shot), shot: shot.id, ...(args.pickupId ? {pickupId:args.pickupId} : {}),
        regenerate: Boolean(shot.videoMediaObjectId), continuation: parent?.id ?? null, canvas: item.terms.selection }
      const pickupId = args.pickupId, accept = item.accept
      const scoped = pickupId && accept ? { accept: async (tx:Parameters<typeof accept>[0], requestKey:string) => {
        if (!await ports.pickupOpen?.(context,pickupId,tx)) throw new ExecutionRefusal('plan_changed','Pickup closed before admission.')
        return accept(tx,requestKey)
      } } : {}
      targets.set(key, { ...item, ...scoped, terms: { ...item.terms, key, selection, automatic: auto,
        label: `#${shot.index} ${shot.title || shot.id}`.slice(0, 200), dependsOn: previous?.dependsOn ?? dependsOn,
        semanticHash: digest([selection, item.terms.semanticHash]) } })
    }
    const ordered = fixed ? fixed.map(entry => targets.get(entry.key)!) : [...targets.values()]
    return { title: label(context.locale, `Shot videos ×${ordered.length}`, `镜头视频 ×${ordered.length}`),
      summary: display || `Selected ${ordered.length} shots.${note}`, targets: ordered, timeoutMs: 2 * 60 * 60_000 }
  },
  receipt: async (context, target) => {
    const workspace = existingWorkspaceOf(context)
    if (!workspace || target.kind !== JOB_KINDS.run) return undefined
    return ports.canvas.runReceipt?.(context, workspace, target.refId)
  },
})
