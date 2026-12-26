/** Host 按实际发送的工作项冻结报价。审批信息不接受工具参数或 Remote 自报。 */
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { deepFreeze, snapshotJsonValue } from '@deepseek-ai/dsh-util-values'
import type { CostEstimate } from '@hua/generation'
import { ChainError } from './errors.ts'
import { captureChainPrompt, prepareChainMaterials, prepareScreenplayMaterial, type ChainInputServices } from './input.ts'
import type { ChainExecution } from './registry.ts'
import type { ChainModelRequest } from './replay.ts'
import type { ChainRequest } from './requests.ts'
import type { ChainInput } from './stored-input.ts'
import { workUnits } from './work-units.ts'

/** 当前路由每百万 token 的价格。无缓存差价时读写均填写普通输入价。 */
export interface ChainPrice {
  readonly currency: string
  readonly input: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly output: number
}

/** 每项各有一次初始调用和至多 maxRepairs 次修复。 */
export interface ChainLimits {
  readonly maxRepairs: number
  readonly maxInputTokens: number
  readonly maxTokens: number
}

/** Host 选定的精确模型及其计费方式。输入上界包括协议、历史和附件。 */
export interface ChainPricing {
  readonly price: (model: LlmResolvedModelInfo) => ChainPrice | undefined
  readonly inputTokens: (request: ChainModelRequest) => number
}

type Unit = Awaited<ReturnType<typeof prepareChainMaterials>>[number]

/** 仅在 Host 保留完整材料，审批展示摘要与费用、媒体范围。 */
export interface ChainQuote {
  readonly input: ChainInput
  readonly units: readonly [Unit, ...Unit[]]
  readonly limits: ChainLimits
  readonly price: ChainPrice
  readonly estimate: CostEstimate
  readonly digest: string
}

/** 授权方每次复核当前授权，拒绝或撤销时返回 undefined。 */
export interface ChainSpendPolicy extends ChainPricing {
  readonly approval: () => { readonly digest: string; readonly currency: string; readonly amount: number } | undefined
}

function checkedPrice(price: ChainPrice | undefined): ChainPrice {
  if (!price?.currency.trim() || [price.input, price.cacheRead, price.cacheWrite, price.output]
    .some(rate => !Number.isFinite(rate) || rate < 0)) throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE')
  return price
}

/**
 * @param request - 已复核资源权限的请求。
 * @param limits - Host 为每次调用设定的硬上限。
 * @param rates - 已选模型的单价。
 * @returns 按最贵输入类别和全部修复调用计算的费用上限。
 */
export function estimateChainRun(request: ChainRequest, limits: ChainLimits, rates: ChainPrice | undefined): CostEstimate {
  const price = checkedPrice(rates)
  const metrics = tokenCeiling(request, limits)
  const amount = (metrics.inputTokens * Math.max(price.input, price.cacheRead, price.cacheWrite) + metrics.outputTokens * price.output) / 1e6
  if (!Number.isFinite(amount)) throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE')
  return { currency: price.currency, amount, metrics }
}

function tokenCeiling(request: ChainRequest, limits: ChainLimits) {
  const units = workUnits(request)
  const { maxRepairs, maxInputTokens, maxTokens } = limits
  if (!Number.isSafeInteger(maxRepairs) || maxRepairs < 0
    || !Number.isSafeInteger(maxInputTokens) || maxInputTokens <= 0
    || !Number.isSafeInteger(maxTokens) || maxTokens <= 0) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  const route = request.chain === 'screenplay' && request.intent.step?.mayActivate.length
  const calls = units * (1 + maxRepairs) + (route ? 1 : 0)
  const inputTokens = calls * maxInputTokens
  const outputTokens = calls * maxTokens
  if (!Number.isSafeInteger(inputTokens + outputTokens)) throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE')
  return { units, calls, inputTokens, outputTokens }
}

function split(request: ChainRequest): ChainRequest[] {
  switch (request.chain) {
    case 'watch':
      return request.intent.segments.map(segment => ({ ...request, intent: { ...request.intent, segments: [segment] } }))
    default:
      return [request]
  }
}

/** 修复的历史消息也计入单次输入上限。 */
export function checkChainTokens(pricing: ChainPricing, request: ChainModelRequest, limits: ChainLimits): void {
  const count = pricing.inputTokens(request)
  if (!Number.isSafeInteger(count) || count < 0) throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE')
  if (count > limits.maxInputTokens) throw new ChainError('HUA_CHAIN_BUDGET_EXCEEDED')
}

type MaterialBinding = Pick<ChainExecution, 'protocols' | 'signal' | 'owner'> & ChainPricing & {
  readonly session: Session
  readonly services: ChainInputServices
  readonly model: LlmResolvedModelInfo
  readonly limits: ChainLimits
  readonly options?: Pick<ChainModelRequest, 'temperature' | 'stop' | 'reasoningEffort'>
}

/** 会话调用与工作台报价冻结同一组模型输入，前者只在已知价格时记账。 */
export async function prepareConversation(
  input: Omit<ChainInput, 'packDigest'>,
  binding: MaterialBinding,
) {
  const { session, services, signal, owner } = binding
  const frozen = snapshotJsonValue({
    input, limits: binding.limits, model: binding.model, protocols: binding.protocols,
    options: { ...binding.options, maxTokens: binding.limits.maxTokens },
  })
  if (!frozen) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  deepFreeze(frozen)
  const { model, limits, protocols, options } = frozen
  const captured = captureChainPrompt(frozen.input.request, { protocols, signal, ...(owner && { owner }) }, services, session)
  const units: Unit[] = []
  for (const part of split(frozen.input.request)) {
    const materials = await prepareChainMaterials(part, captured, services, session, model, options, true)
    for (const unit of materials) {
      checkChainTokens(binding, unit.request, limits)
      units.push(unit)
    }
  }
  const [first, ...rest] = units
  if (!first) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  const request: Pick<ChainQuote, 'input' | 'units' | 'limits'> = {
    input: { ...frozen.input, packDigest: captured.packageVersion }, units: [first, ...rest], limits,
  }
  return deepFreeze(request)
}

/**
 * @param input - Host 已授权的请求、发起人及应用权限。
 * @param binding - 绑定会话、实际材料来源、模型、协议与预算。
 * @returns 与审批绑定的不可变工作项。登记 job 后只补运行 ID。
 */
export async function prepareChainQuote(
  input: Omit<ChainInput, 'packDigest'>,
  binding: MaterialBinding,
): Promise<ChainQuote> {
  const price = { ...checkedPrice(binding.price(binding.model)) }
  const estimate = estimateChainRun(input.request, binding.limits, price)
  const quote = { ...await prepareConversation(input, binding), price, estimate }
  return deepFreeze({ ...quote, digest: quoteDigest(quote) })
}

/**
 * 为无媒体附件的 `screenplay` 单链请求同步冻结报价与工作项快照。
 * @param input - Host 已授权的剧本请求、发起人及工作台运行归属。
 * @param binding - 绑定会话、同步材料读取服务、模型标识、协议与预算上限。
 * @returns 冻结的写作材料和调用上限。有单价时附带报价摘要。
 */
export function prepareScreenplayQuote(
  input: Omit<ChainInput, 'packDigest'> & { readonly request: ChainRequest<'screenplay'> },
  binding: Pick<ChainExecution, 'protocols' | 'owner'> & ChainPricing & {
    readonly session: Session
    readonly services: Pick<ChainInputServices, 'documents' | 'storyAssets' | 'styleProfiles' | 'promptPacks' | 'generation' | 'chains'>
    readonly model: LlmResolvedModelInfo
    readonly limits: ChainLimits
    readonly options?: Pick<ChainModelRequest, 'temperature' | 'stop' | 'reasoningEffort'>
  },
): ChainQuote | (Pick<ChainQuote, 'input' | 'units' | 'limits' | 'estimate'> & { readonly price?: never }) {
  const { session, services, owner } = binding
  const price = binding.price(binding.model)
  const estimate = price ? estimateChainRun(input.request, binding.limits, price)
    : { currency: 'UNPRICED', amount: 0, metrics: tokenCeiling(input.request, binding.limits) }
  const frozen = snapshotJsonValue({
    input, limits: binding.limits, model: binding.model, protocols: binding.protocols,
    options: { ...binding.options, maxTokens: binding.limits.maxTokens },
  })
  if (!frozen) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  deepFreeze(frozen)
  const { model, limits, protocols, options } = frozen
  const first = prepareScreenplayMaterial(
    frozen.input.request,
    { protocols, ...(owner && { owner }) },
    services,
    session,
    model,
    options,
  )
  checkChainTokens(binding, first.request, limits)
  const prepared: Pick<ChainQuote, 'input' | 'units' | 'limits' | 'estimate'> = {
    input: { ...frozen.input, packDigest: first.packageVersion },
    units: [first],
    limits,
    estimate,
  }
  if (!price) return deepFreeze(prepared)
  const quote = { ...prepared, price: { ...price } }
  return deepFreeze({ ...quote, digest: quoteDigest(quote) })
}

function quoteDigest(quote: Omit<ChainQuote, 'digest'>): string {
  return createHash('sha256').update(JSON.stringify(quote)).digest('hex')
}

/** 登记时核对快照本身，拒绝沿用旧摘要替换材料或限额。 */
export function verifyChainQuote(quote: ChainQuote): void {
  const { digest, ...body } = deepFreeze(quote)
  if (quoteDigest(body) !== digest) throw new ChainError('HUA_CHAIN_APPROVAL_REQUIRED')
}

/**
 * @param quote - 已展示的冻结估算。
 * @param policy - 当前审批和所选路由的实时报价。
 */
export function checkChainApproval(quote: ChainQuote, policy: ChainSpendPolicy): void {
  const grant = policy.approval()
  if (!grant || grant.digest !== quote.digest || grant.currency !== quote.estimate.currency
    || !isDeepStrictEqual(checkedPrice(policy.price(quote.units[0].model)), quote.price)) {
    throw new ChainError('HUA_CHAIN_APPROVAL_REQUIRED')
  }
  if (!Number.isFinite(grant.amount) || grant.amount < quote.estimate.amount) {
    throw new ChainError('HUA_CHAIN_BUDGET_EXCEEDED')
  }
}
