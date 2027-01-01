/** 分集连写范围规划与汇总估价：锁定待写步骤序列并按币种精确汇总费用上限。 */
import { isDeepStrictEqual } from 'node:util'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ChainRequest, Chains } from '@hua/chains'
import { writingSessionId, type ScriptId } from './types.ts'
import type { CostEstimate } from '@hua/generation'
import { PlaybookError } from './errors.ts'
import { stepGuidance } from './guidance.ts'
import type { Slot } from './positions.ts'
import type { ScriptState } from './script.ts'
import { samePosition, canonicalDigest, deepFreeze, mapRunError, quoteStep, type PreparedStepQuote } from './step-request.ts'
import type { AutoWriteQuote, AutoWriteRequest, Position, Quote, QuoteId, StepDefinition } from './types.ts'

/**
 * 精确累加非负十进制金额，避免二进制浮点尾差。
 * @param amounts - 待累加的金额列表。
 * @returns 精确十进制和。
 */
export function addDecimalAmounts(amounts: readonly number[]): number {
  let maxDecimals = 0
  const parts = amounts.map(value => {
    if (!Number.isFinite(value) || value < 0) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
    const text = value.toString()
    if (text.includes('e') || text.includes('E')) {
      const fixed = value.toFixed(12).replace(/0+$/u, '').replace(/\.$/u, '')
      const dot = fixed.indexOf('.')
      const decimals = dot < 0 ? 0 : fixed.length - dot - 1
      if (decimals > maxDecimals) maxDecimals = decimals
      return { fixed, decimals }
    }
    const dot = text.indexOf('.')
    const decimals = dot < 0 ? 0 : text.length - dot - 1
    if (decimals > maxDecimals) maxDecimals = decimals
    return { fixed: text, decimals }
  })
  let total = 0n
  for (const { fixed, decimals } of parts) {
    const digits = fixed.replace('.', '') + '0'.repeat(maxDecimals - decimals)
    total += BigInt(digits || '0')
  }
  if (maxDecimals === 0) return Number(total)
  const padded = total.toString().padStart(maxDecimals + 1, '0')
  const whole = padded.slice(0, padded.length - maxDecimals)
  const fraction = padded.slice(padded.length - maxDecimals).replace(/0+$/u, '')
  return Number(fraction ? `${whole}.${fraction}` : whole)
}

function validateCeiling(ceiling: CostEstimate | undefined): CostEstimate {
  if (!ceiling || typeof ceiling.currency !== 'string' || !ceiling.currency.trim()
    || typeof ceiling.amount !== 'number' || !Number.isFinite(ceiling.amount) || ceiling.amount < 0) {
    throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
  }
  return structuredClone(ceiling)
}

type StepGrant = {
  readonly position: Position
  readonly episodeKey: number | null
  readonly route: Quote['route']
  readonly binding: string
  readonly ceiling: CostEstimate
}

/** 当前会话、价格与计费来源的标识，只用于核对本次授权。 */
export type AutoWriteStamp = (scriptId: ScriptId, route: Quote['route']) => string

function location(work: ScriptState, { position }: Slot) {
  const episodeKey = position.episode === null ? null : work.episodeKeys[position.episode - 1]
  if (episodeKey === undefined) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  return { position, episodeKey }
}

/**
 * 每个位置最多派发一次，各步上限之和即对应币种的授权上限。重启后必须重新报价。
 * @param work - 当前目录和有效采纳记录。
 * @param remaining - 尚未派发的授权序列。
 * @param quote - 此次实际派发的单步报价。
 * @param stamp - 当前会话和价格的快照。
 */
export function checkAutoDispatch(work: ScriptState, remaining: readonly StepGrant[], quote: Quote, stamp?: AutoWriteStamp): void {
  const first = remaining[0]
  const last = remaining.at(-1)
  if (!first || !last || !samePosition(first.position, quote.step) || !isDeepStrictEqual(first.route, quote.route)
    || first.binding !== (stamp?.(work.id, quote.route) ?? '')
    || first.ceiling.currency !== quote.ceiling.currency || quote.ceiling.amount > first.ceiling.amount) {
    throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
  }
  const { completed } = work.inspectState()
  const pending = work.slots.filter(slot => slot.position.stageId === quote.step.stageId
    && (slot.position.episode ?? 0) <= (last.position.episode ?? 0) && !completed.has(slot))
  if (pending.length !== remaining.length || pending.some((slot, index) => {
    const expected = remaining[index]
    return !expected || !isDeepStrictEqual(slot.position, expected.position) || location(work, slot).episodeKey !== expected.episodeKey
  })) throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
}

/** 一次分集连写规划出的待执行步骤与冻结报价。 */
export interface PlannedAutoWrite {
  readonly quote: AutoWriteQuote
  readonly firstPrepared: PreparedStepQuote
  readonly grants: readonly StepGrant[]
}

/**
 * 校验分集连写目标范围，冻结首步报价并估算后续各步的汇总费用上限。
 * @param work - 已加载检查点、活动运行和连写状态的作品。
 * @param request - 连写阶段、终点集号与预期修订。
 * @param chains - CHN 估价与结果查询入口。
 * @param resolveRoute - 可选的步骤模型路由解析器。
 * @param stamp - 原会话、计价来源和模型单价的快照。
 * @returns 不可变的连写报价与首步派发快照。
 */
export function planAutoWrite(
  work: ScriptState,
  request: AutoWriteRequest,
  chains: Pick<Chains, 'estimate' | 'outcome'> & {
    estimate(req: ChainRequest, sessionId?: ReturnType<typeof writingSessionId>, model?: StepDefinition['model']): CostEstimate
  },
  resolveRoute?: (scriptId: ScriptId, model: StepDefinition['model']) => NonNullable<Quote['route']>,
  stamp?: AutoWriteStamp,
): PlannedAutoWrite {
  if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision < 1) {
    throw new PlaybookError('HUA_PLY_REVISION_CONFLICT', { scriptId: work.id, revision: work.revision })
  }
  work.check(request.expectedRevision)
  const stage = work.method.stages.find(item => item.id === request.stageId)
  const totalEpisodes = work.input.episodes.length
  if (!stage?.episodic || totalEpisodes === 0
    || !Number.isSafeInteger(request.toEpisode) || request.toEpisode < 1 || request.toEpisode > totalEpisodes) {
    throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  }

  const { completed, versions } = work.inspectState()
  const stageSlots = work.slots.filter(slot =>
    slot.position.stageId === stage.id && (slot.position.episode === null || slot.position.episode <= request.toEpisode))
  const slots = stageSlots.filter(slot => !completed.has(slot))
  const edited = stageSlots.find(slot => {
    const saved = slot.history.at(-1)
    return saved && versions.get(saved.documentId) !== saved.version
  })
  if (edited) throw new PlaybookError('HUA_PLY_STALE_INPUT', { positions: [edited.position] })
  const firstSlot = slots[0]
  if (!firstSlot) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  const fromEpisode = firstSlot.position.episode ?? 1
  if (request.toEpisode < fromEpisode) throw new PlaybookError('HUA_PLY_INVALID_POSITION')

  const firstRoute = resolveRoute?.(work.id, firstSlot.definition.model)
  const firstStepInput = {
    scriptId: work.id,
    expectedRevision: work.revision,
    ...firstSlot.position,
  }
  const firstChains: Pick<Chains, 'estimate' | 'outcome'> = firstRoute?.mode === 'step'
    ? {
        estimate: req => chains.estimate(req, writingSessionId(work.id), { provider: firstRoute.provider, model: firstRoute.model }),
        outcome: id => chains.outcome(id),
      }
    : { estimate: req => chains.estimate(req, writingSessionId(work.id)), outcome: id => chains.outcome(id) }
  const firstPrepared = quoteStep(work, firstStepInput, firstChains, firstRoute)

  const grants: StepGrant[] = []
  function grant(slot: Slot, route: Quote['route'], ceiling: CostEstimate) {
    grants.push({
      ...location(work, slot), route, ceiling, binding: stamp?.(work.id, route) ?? '',
    })
  }
  grant(firstSlot, firstRoute, firstPrepared.quote.ceiling)
  for (const slot of slots.slice(1)) {
    const route = resolveRoute?.(work.id, slot.definition.model)
    const guidance = stepGuidance(work.method, stage, slot.definition)
    const creativeNotes = work.writingNotes(slot.position)
    const syntheticRequest: ChainRequest<'screenplay'> = {
      chain: 'screenplay',
      scope: work.method.scope,
      locale: work.method.language,
      intent: {
        instruction: slot.definition.instruction,
        ...(creativeNotes && { creativeNotes }),
        ...(work.method.formatVersion === 2 && {
          step: {
            ...guidance,
            episode: slot.position.episode,
            work: { title: work.input.title, episodeCount: totalEpisodes },
            references: [],
          },
        }),
        target: {
          kind: 'create',
          title: [work.input.title, slot.position.episode, guidance.result].filter(Boolean).join(' '),
        },
      },
      idempotencyKey: `ply:auto-estimate:${work.id}`,
    }
    let raw: CostEstimate
    try {
      raw = route?.mode === 'step'
        ? chains.estimate(syntheticRequest, writingSessionId(work.id), { provider: route.provider, model: route.model })
        : chains.estimate(syntheticRequest, writingSessionId(work.id))
    } catch (cause) {
      throw mapRunError(cause)
    }
    grant(slot, route, validateCeiling(raw))
  }

  const episodeCount = new Set(slots.map(slot => slot.position.episode ?? 1)).size
  const byCurrency = new Map<string, number[]>()
  let hasUnpriced = false
  let totalCalls = 0
  let totalInputTokens = 0
  let totalOutputTokens = 0
  for (const { ceiling: item } of grants) {
    const currency = item.currency.trim()
    if (currency === 'UNPRICED') hasUnpriced = true
    else {
      const list = byCurrency.get(currency)
      if (list) list.push(item.amount)
      else byCurrency.set(currency, [item.amount])
    }
    if (typeof item.metrics.calls === 'number') totalCalls += item.metrics.calls
    if (typeof item.metrics.inputTokens === 'number') totalInputTokens += item.metrics.inputTokens
    if (typeof item.metrics.outputTokens === 'number') totalOutputTokens += item.metrics.outputTokens
  }

  const metrics: Record<string, number> = {
    episodes: episodeCount,
    steps: slots.length,
    ...(totalCalls > 0 && { calls: totalCalls }),
    ...(totalInputTokens > 0 && { inputTokens: totalInputTokens }),
    ...(totalOutputTokens > 0 && { outputTokens: totalOutputTokens }),
  }
  const ceilings: CostEstimate[] = [...byCurrency.entries()].map(([currency, amounts]) => ({
    currency,
    amount: addDecimalAmounts(amounts),
    metrics: { steps: amounts.length },
  }))
  const primary = ceilings[0]
  const ceiling: CostEstimate = primary
    ? { currency: primary.currency, amount: primary.amount, metrics: hasUnpriced ? { ...metrics, unpriced: 1 } : metrics }
    : { currency: 'UNPRICED', amount: 0, metrics }

  const normalizedRequest: AutoWriteRequest = {
    scriptId: work.id,
    expectedRevision: work.revision,
    stageId: stage.id,
    toEpisode: request.toEpisode,
  }
  const requestDigest = canonicalDigest([
    'auto-write',
    normalizedRequest,
    fromEpisode,
    episodeCount,
    grants,
    firstPrepared.quote.id,
    ceiling,
    ceilings,
  ])
  const id = brandString<QuoteId>(requestDigest)
  const quote: AutoWriteQuote = deepFreeze(structuredClone({
    id,
    request: normalizedRequest,
    fromEpisode,
    toEpisode: request.toEpisode,
    episodeCount,
    stepCount: slots.length,
    firstStep: firstPrepared.quote,
    ceiling,
    ...(ceilings.length > 0 && { ceilings }),
    requestDigest,
  }))

  return { quote, firstPrepared, grants: deepFreeze(structuredClone(grants)) }
}

/**
 * @param grants - 本次连写的步骤。
 * @param previous - 继续前已纳入进度的步骤使用永久集键，删集后不会指向别的集。
 * @returns 可持久化的步骤键，仅供进度核对。
 */
export function progressKeys(grants: PlannedAutoWrite['grants'], previous: readonly string[] = []): string[] {
  return [...new Set([...previous, ...grants.map(item => JSON.stringify([item.episodeKey, item.position.stepId]))])]
}

/**
 * @param work - 已应用目录变更或采纳记录的作品。
 * @param stageId - 连写阶段。
 * @param keys - 原范围内需要写的步骤。
 * @param end - 调整后的目标显示集号。
 * @returns 仍有效的已写步骤及下一个实际缺口。
 */
export function pausedProgress(work: ScriptState, stageId: Position['stageId'], keys: readonly string[], end: number) {
  const toEpisode = Math.min(work.episodeKeys.length, end)
  if (toEpisode < 1) return undefined
  const { completed } = work.inspectState()
  const planned = new Set(keys)
  const slots = work.slots.filter(slot => slot.position.stageId === stageId && (slot.position.episode ?? 1) <= toEpisode)
  const pending = slots.filter(slot => !completed.has(slot))
  const next = pending[0]
  const done = slots.filter(slot => completed.has(slot)
    && planned.has(JSON.stringify([location(work, slot).episodeKey, slot.position.stepId])))
  const partial = new Set(pending.map(slot => slot.position.episode))
  const writtenEpisodeKeys = [...new Set(done.flatMap(slot => {
    const { position, episodeKey } = location(work, slot)
    return episodeKey !== null && !partial.has(position.episode) ? [episodeKey] : []
  }))]
  const missing = next?.required.find(required => !completed.has(required))?.position
  const position = next?.position ?? slots.at(-1)?.position
  if (!position) return undefined
  return {
    fromEpisode: Math.min(done[0]?.position.episode ?? toEpisode, position.episode ?? 1),
    toEpisode, position, writtenEpisodeKeys, completedSteps: done.length, totalSteps: done.length + pending.length,
    state: next ? 'paused' as const : 'completed' as const,
    missing: missing ?? null,
  }
}
