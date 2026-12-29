/** 分集连写范围规划与汇总估价：锁定待写步骤序列并按币种精确汇总费用上限。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ChainRequest, Chains } from '@hua/chains'
import type { DocumentScope } from '@hua/documents'
import type { CostEstimate } from '@hua/generation'
import { PlaybookError } from './errors.ts'
import { stepGuidance } from './guidance.ts'
import type { Slot } from './positions.ts'
import type { ScriptState } from './script.ts'
import { canonicalDigest, deepFreeze, mapRunError, quoteStep, type PreparedStepQuote } from './step-request.ts'
import type { AutoWriteQuote, AutoWriteRequest, Quote, QuoteId, StepDefinition } from './types.ts'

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

/** 一次分集连写规划出的待执行步骤与冻结报价。 */
export interface PlannedAutoWrite {
  readonly quote: AutoWriteQuote
  readonly firstPrepared: PreparedStepQuote
  readonly slots: readonly Slot[]
}

/**
 * 校验分集连写目标范围，冻结首步报价并估算后续各步的汇总费用上限。
 * @param work - 已加载检查点、活动运行和连写状态的作品。
 * @param request - 连写阶段、终点集号与预期修订。
 * @param chains - CHN 估价与结果查询入口。
 * @param resolveRoute - 可选的步骤模型路由解析器。
 * @returns 不可变的连写报价与首步派发快照。
 */
export function planAutoWrite(
  work: ScriptState,
  request: AutoWriteRequest,
  chains: Pick<Chains, 'estimate' | 'outcome'> & {
    estimate(req: ChainRequest, sessionId?: undefined, model?: StepDefinition['model']): CostEstimate
  },
  resolveRoute?: (scope: DocumentScope, model: StepDefinition['model']) => NonNullable<Quote['route']>,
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

  const { valid } = work.inspectState()
  const stageSlots = work.slots.filter(slot =>
    slot.position.stageId === stage.id && (slot.position.episode === null || slot.position.episode <= request.toEpisode))
  const firstIndex = stageSlots.findIndex(slot => !valid.has(slot))
  if (firstIndex < 0) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  const slots = stageSlots.slice(firstIndex).filter(slot => !valid.has(slot))
  const firstSlot = slots[0]
  if (!firstSlot) throw new PlaybookError('HUA_PLY_INVALID_POSITION')
  const fromEpisode = firstSlot.position.episode ?? 1
  if (request.toEpisode < fromEpisode) throw new PlaybookError('HUA_PLY_INVALID_POSITION')

  const firstRoute = resolveRoute?.(work.method.scope, firstSlot.definition.model)
  const firstStepInput = {
    scriptId: work.id,
    expectedRevision: work.revision,
    ...firstSlot.position,
  }
  const firstChains: Pick<Chains, 'estimate' | 'outcome'> = firstRoute?.mode === 'step'
    ? {
        estimate: req => chains.estimate(req, undefined, { provider: firstRoute.provider, model: firstRoute.model }),
        outcome: id => chains.outcome(id),
      }
    : { estimate: req => chains.estimate(req), outcome: id => chains.outcome(id) }
  const firstPrepared = quoteStep(work, firstStepInput, firstChains, firstRoute)

  const stepCeilings: CostEstimate[] = [firstPrepared.quote.ceiling]
  for (const slot of slots.slice(1)) {
    const route = resolveRoute?.(work.method.scope, slot.definition.model)
    const guidance = stepGuidance(work.method, stage, slot.definition)
    const syntheticRequest: ChainRequest<'screenplay'> = {
      chain: 'screenplay',
      scope: work.method.scope,
      locale: work.method.language,
      intent: {
        instruction: slot.definition.instruction,
        ...(work.creativeNotes && { creativeNotes: work.creativeNotes }),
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
        ? chains.estimate(syntheticRequest, undefined, { provider: route.provider, model: route.model })
        : chains.estimate(syntheticRequest)
    } catch (cause) {
      throw mapRunError(cause)
    }
    stepCeilings.push(validateCeiling(raw))
  }

  const episodeCount = new Set(slots.map(slot => slot.position.episode ?? 1)).size
  const byCurrency = new Map<string, number[]>()
  let hasUnpriced = false
  let totalCalls = 0
  let totalInputTokens = 0
  let totalOutputTokens = 0
  for (const item of stepCeilings) {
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
  const singleCurrency = !hasUnpriced && ceilings.length === 1 ? ceilings[0] : undefined
  const ceiling: CostEstimate = singleCurrency
    ? { currency: singleCurrency.currency, amount: singleCurrency.amount, metrics }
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
    slots.map(slot => slot.position),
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

  return { quote, firstPrepared, slots }
}
