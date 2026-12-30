import { z } from 'zod'

import { digest } from '../../../agent-kernel/public/execution-identity'
import { ToolRejectedError } from '../../../agent-kernel/public/capability'
import type { AgentTool, ToolContext } from '../../../agent-kernel/public/capability'
import { JOB_KINDS, type ProductionPorts, type ProductionWorkspace, type ReviewShotIntent, type ShotFact } from '../ports'
import { attributeRequest, callerContextOf, chainFailure, chainRunOf, chainExecution, defineTool, existingWorkspaceOf, label, text, workspaceOf, writeFields } from './shared'

/** At most this many shots are looked at in one call; the rest are named so the next call takes them. */
const SHOTS_PER_LOOK = 16
const REVIEW_TIMEOUT_MS = 20 * 60_000

/**
 * Looking at what was made (docs/design/agent-plaza/23 §四): rendered shots are read through cached observations and
 * described against the storyboard and the reference. Read-only; it spends no generation credits.
 */
/**
 * Each shot as the review reads it (docs/design/agent-plaza/40 §2): beside the take on show, every
 * other take of the shot with what its saved viewing found, so whether editing can repair an issue is
 * judged from footage that exists; and a continuing shot's compiled prompt.
 */
async function reviewShots(ports: ProductionPorts, context: ToolContext, workspace: ProductionWorkspace, shots: ShotFact[]): Promise<ReviewShotIntent[]> {
  return Promise.all(shots.map(async shot => {
    const others: NonNullable<ReviewShotIntent['otherTakes']> = []
    // Other takes are footage only where the edit can take ranges of them.
    if (ports.editing && context.settings?.editing === 'advanced') {
      let cursor: string | undefined
      for (let page = 0; page < 5; page += 1) {
        const taken = await ports.editing.takes(context, workspace, { shotId: shot.id, limit: 100, ...(cursor ? { cursor } : {}) }).catch(() => undefined)
        for (const take of taken?.items ?? []) if (take.shotId === shot.id && take.mediaObjectId !== shot.videoMediaObjectId && !take.missing)
          others.push({ mediaObjectId: take.mediaObjectId, label: `#${shot.index} take ${take.index}${take.stale ? ' (from an earlier prompt)' : ''}`, ...(take.observed ? { observed: { summary: take.observed.summary, usable: take.observed.usable, defects: take.observed.defects, ...(take.observed.cuts ? { cuts: take.observed.cuts } : {}) } } : {}) })
        cursor = taken?.nextCursor
        if (!cursor) break
      }
    }
    return { id: shot.id, label: `#${shot.index} ${shot.id}`, mediaObjectId: shot.videoMediaObjectId!, ...(others.length ? { otherTakes: others.slice(0, 100) } : {}),
      ...(shot.continues && shot.compiledPrompt ? { compiledPrompt: shot.compiledPrompt } : {}) }
  }))
}

export const reviewTools = (ports: ProductionPorts): AgentTool[] => [
  defineTool({
    name: 'review_shots',
    onAnswer: async (session, answer, tx) => {
      if (answer.optionId === 'deliver') await ports.editing?.round(session, `${session.sessionId}:${answer.callId}`, 'review', 'stop', tx)
    },
    description: text(
      'Look at rendered shots: each one\'s video is read through cached observations and described against its storyboard shot and the reference shots it follows — the place, who appears, action and expression, words in the picture, camera, and what breaks physics. What a shot actually shows can differ from what was written; looking before delivery is how a gap is found while it can still be fixed. Each shot is read beside its other takes and what watching them found, and every issue is said as one of: editing resolves it (with which take, which range or which editing operation), the shot needs rendering again, or not known yet (naming the takes not watched). It renders nothing and spends no generation credits; what to do about what it finds is your call. "all" takes every rendered shot, at most 16 per call.',
      '查看已生成的镜头：把每个镜头的视频读成缓存的画面事实，对照它的分镜和所复刻的参考镜头，描述场景、出场人物、动作与表情、画面里的文字、运镜，以及违反物理的地方。镜头实际画出来的可能和写的不同；交付前看一遍，才能在还来得及修的时候发现差距。每个镜头与它的其他版本及其观看结果一起看，每个问题给出三种结论之一：剪辑能解决（用哪个版本、哪一段或哪种剪辑操作）、需要重新生成、尚不能判断（写明没看过的版本）。它不生成任何内容，不消耗生成积分；看到问题后怎么做由你决定。all 表示所有已生成的镜头，每次至多 16 个。'),
    parameters: z.object({
      // Left out, it means every rendered shot.
      shots: z.union([z.literal('all'), z.array(z.string().min(1).max(120)).min(1).max(80)]).default('all'),
      offset: z.number().int().nonnegative().default(0).describe('For the same shot selection use nextOffset from the previous page. Each page shows at most 16 shots.'),
      confirmed: z.boolean().default(false),
      decision: z.enum(['review', 'deliver']).optional(),
      ...writeFields,
    }),
    kind: 'job', execution: chainExecution, sideEffect: 'read', requires: [], reads: ['shots', 'storyboard', 'reference'], produces: [],
    execute: async (context, args) => {
      const workspace = await workspaceOf(context)
      const overview = await ports.reader.overview(context, workspace)
      const wanted = args.shots === 'all' ? undefined : new Set(args.shots)
      const rendered = (overview?.shots ?? []).filter(shot => (!wanted || wanted.has(shot.id)) && shot.status === 'succeeded' && shot.videoMediaObjectId)
      if (!rendered.length) return { status: 'error', summary: wanted ? 'None of those shots has a rendered video yet.' : 'No shot has a rendered video yet.' }
      const offset = args.offset ?? 0
      const now = rendered.slice(offset, offset + SHOTS_PER_LOOK)
      if (!now.length) return { status: 'error', summary: 'The review offset is outside the current selection.' }
      const later = rendered.slice(offset + SHOTS_PER_LOOK)
      const page = { scope:digest({ workspace, shots:rendered.map(s => [s.id,s.videoMediaObjectId]), viewing:context.settings?.viewing,
        request:args.request, instruction:args.instruction }), offset, ids:now.map(s => s.id) }
      const subject = digest({ action: 'review', workspace, shots: now.map(s => [s.id, s.videoMediaObjectId]), viewing: context.settings?.viewing })
      const answered = await context.answeredQuestion?.(subject)
      if (answered?.optionId === 'deliver') {
        return { status: 'ok', summary: 'The person ended review. Continue editing and delivery.', data: { decision: 'deliver', actor: 'person', gateId: answered.gateId } }
      }
      if (args.decision === 'deliver' && !answered) return { status: 'ok',
        summary: 'You chose to move on. This is your decision and does not end review on behalf of the person.',
        data: { decision: 'deliver', actor: 'model' } }
      if (!ports.editing && context.autonomy !== 'auto') return { status: 'error', summary: 'Review authorization is unavailable.' }
      if (ports.editing) {
        const round = await ports.editing.round(context, context.idempotencyKey, 'review', undefined, undefined, page)
        if (!round.allowed) return { status: 'ok', summary: round.stopped ? 'The person ended review. Continue editing and delivery without modifying or regenerating shots or assets.' : `Reviewed ${round.used}/${round.limit} rounds. Continue editing and delivery; report unresolved issues in unmet.`, data: round }
        if (context.autonomy !== 'auto' && answered?.optionId !== 'review') {
          const estimate = await ports.editing.estimate(context, workspace, now.map(shot => shot.videoMediaObjectId!))
          return { status: 'ask', subject, question: label(context.locale,
            `${now.length}${later.length ? ` of ${rendered.length}` : ''} shots are ready (${estimate.cached} already observed). This review will look at ${now.length} shot${now.length === 1 ? '' : 's'} and is estimated at ${estimate.tokens.toLocaleString()} tokens${estimate.ownKey ? '; regenerating a shot runs on your own key, with no platform credits' : estimate.regenerationCredits !== undefined ? `; regenerating a shot would cost about ${estimate.regenerationCredits} credits` : '; regeneration cost is currently unavailable'}${later.length ? `; ${later.length} more remain for a later review` : ''}. Review them?`,
            `已生成 ${rendered.length} 个镜头（${estimate.cached} 个已看过）。本页会审核第 ${offset+1} 至 ${offset+now.length} 个，预计约 ${estimate.tokens.toLocaleString()} token${estimate.ownKey ? '；如需重新生成，使用你的密钥，不扣平台积分' : estimate.regenerationCredits !== undefined ? `；如需重新生成，每镜约 ${estimate.regenerationCredits} 积分` : '；暂时无法估计重新生成积分'}${later.length ? `；还有 ${later.length} 个镜头需下轮审核` : ''}。要审核吗？`),
            options: [{ id: 'review', label: label(context.locale, 'Review', '审核') }, { id: 'deliver', label: label(context.locale, 'End review and deliver', '就此结束，剪辑交付') }], allowCustom: true }
        }
        const reserve = (tx?: import('../../../../db/client').MinaDbTransaction) => ports.editing!.round(context, context.idempotencyKey, 'review', 'reserve', tx, page)
        const reserved = await (context.commit ? context.commit(reserve) : reserve())
        if (!reserved.allowed) return { status: 'ok', summary: `Reviewed ${reserved.used}/${reserved.limit} rounds; continue delivery.`, data: reserved }
      }
      const words = await attributeRequest(context, args.request, args.instruction)
      let runId: string
      const caller = await callerContextOf(context)
      try { ({ runId } = await ports.chains.invoke(context, workspace, {
        ...caller,
        chain: 'review', intent: { kind: 'review', shots: await reviewShots(ports, context, workspace, now), editing: context.settings?.editing === 'advanced' ? 'advanced' : 'simple' },
        request: words.request, idempotencyKey: context.idempotencyKey, ...(words.instruction ? { instruction: words.instruction } : {}),
      })) } catch (error) {
        if (error instanceof ToolRejectedError) {
          await ports.editing?.round(context, context.idempotencyKey, 'review', 'release')
          throw error
        }
        const accepted = await ports.chains.reconcile(context, workspace, { chain: 'review', idempotencyKey: context.idempotencyKey })
        if (!accepted) throw error
        runId = accepted.runId
      }
      return { status: 'started', summary: `Looking at ${now.length} rendered shot${now.length === 1 ? '' : 's'} (${now.map(shot => `#${shot.index}`).join(', ')}).${later.length ? ` nextOffset=${offset+now.length} for the same selection and instructions. Remaining: ${later.map(shot => shot.id).join(', ')}.` : ''}`,
        job: { title: label(context.locale, 'Review rendered shots', '查看已生成的镜头'), targets: [{ kind: JOB_KINDS.chain, refId: runId }], timeoutMs: REVIEW_TIMEOUT_MS } }
    },
    reconcile: async context => {
      const workspace = existingWorkspaceOf(context)
      if (!workspace) return undefined
      const accepted = await ports.chains.reconcile(context, workspace, { chain: 'review', idempotencyKey: context.idempotencyKey })
      if (!accepted) return undefined
      return { status: 'succeeded', receipt: { runId: accepted.runId, status: accepted.status }, result: {
        status: 'started', summary: 'The look at the rendered shots was recovered from its idempotency receipt.',
        job: { title: label(context.locale, 'Review rendered shots', '查看已生成的镜头'), targets: [{ kind: JOB_KINDS.chain, refId: accepted.runId }], timeoutMs: REVIEW_TIMEOUT_MS },
      } }
    },
    complete: async (context, _args, outcome) => {
      const run = chainRunOf(outcome)
      const result = run ? await ports.chains.outcome(context, run.refId) : undefined
      if (!result) {
        await ports.editing?.round(context, context.idempotencyKey, 'review', 'release')
        return { status: 'failed', summary: 'The review could not be found; read the workspace for the current state.' }
      }
      const failure = chainFailure(result, 'Looking at the shots')
      if (failure) {
        await ports.editing?.round(context, context.idempotencyKey, 'review', 'release')
        // What was watched on the way is kept in the viewing cache: a second call compares again without watching again.
        return { ...failure, summary: `${failure.summary} This round was not counted. Every shot it watched is saved in the viewing cache, so reviewing again runs only the comparison; until then, judge each shot against its storyboard from the observations you have.` }
      }
      // The whole review reaches the agent: its conclusions come last and are the part that matters.
      // What does not fit the agent's window is read with read_result.
      if (result.media?.length) await ports.editing?.delivered?.(context, context.idempotencyKey, result.media.map(item => item.mediaObjectId))
      return { status: 'succeeded', summary: result.text }
    },
    cancel: async (context, _args, targets) => {
      for (const target of targets) await ports.chains.cancel(context, target.refId)
      await ports.editing?.round(context, context.idempotencyKey, 'review', 'release')
    },
  }),
]

