/** 将方法步骤与承接材料映射为 screenplay 单链请求，并冻结可核验的报价摘要。 */
import { createHash } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ChainError, type ChainRequest, type Chains, type WrittenOpening } from '@hua/chains'
import { DocumentError } from '@hua/documents'
import type { CostEstimate } from '@hua/generation'
import { PlaybookError, type PlaybookErrorCode } from './errors.ts'
import { reviseCandidate, type CandidateNotes, type Revision } from './author-edits.ts'
import { locate, type Slot } from './positions.ts'
import type { ScriptState } from './script.ts'
import type { Material, Position, Quote, QuoteId, RunId, RunState, Step } from './types.ts'

/** 仍在占用作品活动运行名额的状态集合。 */
export const ACTIVE_RUN_STATES = ['queued', 'running', 'awaiting_checkpoint', 'applying', 'unknown'] as const

/**
 * 判断运行状态是否仍占用作品的活动运行名额。
 * @param state - 工作台单步运行状态。
 * @returns 处于队列、执行、待审、应用或未知时返回 true。
 */
export function isActiveRunState(state: RunState): boolean {
  return state === 'queued' || state === 'running' || state === 'awaiting_checkpoint' || state === 'applying' || state === 'unknown'
}

/** @param step - 明确指定的运行 ID 不可为空，否则不得退回从头写作。 */
export function checkRunIds(step: Step): void {
  if (step.syncDrafts !== undefined && (!Array.isArray(step.syncDrafts) || !step.syncDrafts.length
    || step.fromScratch !== undefined || step.candidate || step.retryFrom || step.continueFrom)) {
    throw new PlaybookError('HUA_PLY_MISSING_INPUT')
  }
  if (step.keepChanges !== undefined || (step.fromScratch !== undefined && (typeof step.fromScratch !== 'boolean'
    || step.candidate || step.retryFrom || step.continueFrom))) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
  if (step.retryFrom !== undefined && (!step.retryFrom.trim() || step.authorRequest !== undefined
    || step.continueFrom !== undefined || step.candidate !== undefined)) throw new PlaybookError('HUA_PLY_MISSING_INPUT')
  if ((step.continueFrom !== undefined && !step.continueFrom.trim()) || (step.candidate && !step.candidate.runId.trim())) {
    throw new PlaybookError('HUA_PLY_MISSING_INPUT')
  }
}

/**
 * 比较两个工作台坐标是否指向同一阶段、步骤和集号。
 * @param left - 左侧位置。
 * @param right - 右侧位置。
 * @returns 三项坐标完全一致时返回 true。
 */
export function samePosition(left: Position, right: Position): boolean {
  return left.stageId === right.stageId && left.stepId === right.stepId && left.episode === right.episode
}

/**
 * 为已登记的工作台运行生成稳定的 CHN 幂等键，重启核对时按运行 ID 重建。
 * @param runId - 已落库的工作台运行标识。
 * @returns 供 `PlaybookChains.run` 与 `Chains.findByKey` 共用的幂等键。
 */
export function runIdempotencyKey(runId: RunId): string {
  return `ply:${runId}`
}

/**
 * 移植自 mina `step-runner.ts` 的 `stableReferenceOrder`：全剧材料按原阅读顺序置前，分集材料按集号升序排列。
 * 保证同阶段各集共享稳定的全剧前缀并按时间顺序承接前序集。
 * @param materials - 非原文的上游检查点材料。
 * @returns 排序后的新材料数组。
 */
export function stableReferenceOrder<T extends Material>(materials: readonly T[]): T[] {
  const wholeWork = materials.filter(item => item.position === null || item.position.episode === null)
  const episodic = materials
    .filter((item): item is T & { readonly position: Position & { readonly episode: number } } => item.position?.episode !== null && item.position !== null)
    .sort((left, right) => left.position.episode - right.position.episode)
  return [...wholeWork, ...episodic]
}

/**
 * 将对象按键名排序后计算 SHA-256 摘要，避免字段顺序变化导致误判报价漂移。
 * @param value - 可 JSON 序列化的值。
 * @returns 64 位小写十六进制摘要。
 */
export function canonicalDigest(value: unknown): string {
  const serialized = JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    const record = item as Record<string, unknown>
    return Object.fromEntries(Object.keys(record).sort().map(key => [key, record[key]]))
  })
  return createHash('sha256').update(serialized).digest('hex')
}

/**
 * 递归冻结对象，确保调用方无法通过修改返回值篡改已锁定报价。
 * @param value - 待冻结的对象。
 * @returns 原地冻结后的同一引用。
 */
export function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object') return value
  Object.freeze(value)
  for (const child of Object.values(value as Record<string, unknown>)) {
    if (child && typeof child === 'object' && !Object.isFrozen(child)) deepFreeze(child)
  }
  return value
}

/**
 * 将 DOC、CHN 或未知异常归类为可跨进程安全透传的 `PlaybookError`。
 * @param cause - 底层抛出的异常。
 * @returns 仅含安全错误码和原因码的工作台错误。
 */
export function mapRunError(cause: unknown): PlaybookError {
  if (cause instanceof PlaybookError) return cause
  if (cause instanceof DocumentError) {
    const code = cause.code === 'HUA_DOC_STORAGE_FAILED' ? 'HUA_PLY_STORAGE_FAILED' : 'HUA_PLY_STALE_INPUT'
    return new PlaybookError(code, { causeCode: cause.code }, { cause })
  }
  if (!(cause instanceof ChainError)) return new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN', {}, { cause })
  let code: PlaybookErrorCode
  switch (cause.code) {
    case 'HUA_CHAIN_FORBIDDEN':
    case 'HUA_CHAIN_RUN_NOT_FOUND':
      return new PlaybookError('HUA_PLY_NOT_FOUND', {}, { cause })
    case 'HUA_CHAIN_ESTIMATE_UNAVAILABLE':
    case 'HUA_CHAIN_BUDGET_EXCEEDED':
    case 'HUA_CHAIN_APPROVAL_REQUIRED':
      code = 'HUA_PLY_APPROVAL_REQUIRED'
      break
    case 'HUA_CHAIN_KEY_CONFLICT':
      code = 'HUA_PLY_REQUEST_CONFLICT'
      break
    case 'HUA_CHAIN_WRITE_CONFLICT':
    case 'HUA_CHAIN_STALE_INPUT':
      code = 'HUA_PLY_STALE_INPUT'
      break
    case 'HUA_CHAIN_OUTCOME_UNKNOWN':
      code = 'HUA_PLY_OUTCOME_UNKNOWN'
      break
    default:
      code = 'HUA_PLY_CHAIN_FAILED'
  }
  return new PlaybookError(
    code,
    {
      causeCode: cause.code,
      ...(cause.model ? { model: cause.model } : {}),
      ...(cause.priceMissing ? { priceMissing: true as const } : {}),
    },
    { cause },
  )
}

function validateCeiling(ceiling: CostEstimate | undefined): CostEstimate {
  if (!ceiling || typeof ceiling.currency !== 'string' || !ceiling.currency.trim()
    || typeof ceiling.amount !== 'number' || !Number.isFinite(ceiling.amount) || ceiling.amount < 0) {
    throw new PlaybookError('HUA_PLY_APPROVAL_REQUIRED')
  }
  return structuredClone(ceiling)
}

/** 估价结果：同时保留冻结后的报价和可派发给 CHN 的 screenplay 请求。 */
export interface PreparedStepQuote {
  readonly quote: Quote
  readonly request: ChainRequest<'screenplay'>
  readonly notes: CandidateNotes | undefined
  readonly slot: Slot
}

/**
 * 核对作品修订与位置就绪度，将方法步骤和承接材料映射为 `screenplay` 请求，并调用 `chains.estimate` 冻结报价。
 * @param script - 已加载检查点和活动运行的作品状态。
 * @param step - 调用方声明的作品修订与坐标。
 * @param chains - 提供估价能力的 CHN 服务。
 * @param route - 本次估价绑定的实际模型和选择方式。
 * @param opening - 接着写时保留的开头，由调用方按 `step.continueFrom` 读取。
 * @param stopped - 重试或续写时核对的原运行及其写作选择。
 * @returns 不可变的冻结报价及对应请求。
 */
export function quoteStep(
  script: ScriptState,
  step: Step,
  chains: Pick<Chains, 'estimate' | 'outcome'>,
  route?: Quote['route'],
  opening?: WrittenOpening,
  stopped?: { readonly notes?: CandidateNotes | undefined; readonly id: RunId; readonly state: RunState; readonly authorRequest: string | null; readonly partialText: string | null },
): PreparedStepQuote {
  const retry = step.retryFrom !== undefined ? stopped : undefined
  if (step.retryFrom !== undefined && (!retry || retry.id !== step.retryFrom || retry.partialText
    || (retry.state !== 'failed' && retry.state !== 'interrupted'))) throw new PlaybookError('HUA_PLY_NOT_FOUND')
  script.checkStep(step)
  const slot = locate(script.slots, step)
  const previous = stopped?.notes ?? (step.candidate ? script.active?.notes : undefined)
  const syncDrafts = step.syncDrafts ?? previous?.syncDrafts
  const referenceKey = step.referenceKey ?? previous?.referenceKey
  const fromScratch = step.fromScratch ?? stopped?.notes?.fromScratch
  let prepared: ReturnType<ScriptState['prepare']>
  try {
    let candidate: Revision | null | undefined
    if (step.candidate) {
      candidate = syncDrafts ? undefined : null
      if (step.authorRequest?.trim()) {
        const active = script.active
        const chainId = active?.view.chainRunId
        const outcome = chainId && chains.outcome(chainId)
        if (!outcome || outcome.runId !== chainId || outcome.status !== 'succeeded' || outcome.receipts.length
          || outcome.candidate.chain !== 'screenplay') throw new PlaybookError('HUA_PLY_OUTCOME_UNKNOWN')
        const original = outcome.candidate.content
        candidate = reviseCandidate(original, step.candidate.text ?? original, active.notes, active.request)
      }
    }
    prepared = script.prepare(slot, retry ? retry.authorRequest ?? undefined : step.authorRequest, fromScratch ? null : candidate, opening, referenceKey, syncDrafts)
  } catch (cause) {
    throw mapRunError(cause)
  }
  const { intent, materials } = prepared
  const { scope, language: locale } = script.method
  const request: ChainRequest<'screenplay'> = {
    chain: 'screenplay',
    scope,
    locale,
    intent,
    idempotencyKey: `ply:estimate:${script.id}`,
  }
  let rawCeiling: CostEstimate
  try {
    rawCeiling = chains.estimate(request)
  } catch (cause) {
    throw mapRunError(cause)
  }
  const ceiling = validateCeiling(rawCeiling)
  const edit: Step = {
    scriptId: script.id,
    expectedRevision: script.revision,
    stageId: slot.position.stageId,
    stepId: slot.position.stepId,
    episode: slot.position.episode,
    ...(step.syncDrafts && { syncDrafts: step.syncDrafts }),
    ...(step.referenceKey !== undefined && { referenceKey: step.referenceKey }),
    ...(step.fromScratch !== undefined && { fromScratch: step.fromScratch }),
    ...(step.authorRequest !== undefined && { authorRequest: step.authorRequest }),
    ...(step.candidate && { candidate: step.candidate }),
    ...(step.continueFrom !== undefined && { continueFrom: step.continueFrom }),
    ...(step.retryFrom !== undefined && { retryFrom: step.retryFrom }),
  }
  const checkpoint = step.candidate || slot.history.length ? 'required' : slot.definition.checkpoint ?? 'required'
  const requestDigest = canonicalDigest([edit, request, materials, ceiling, checkpoint, ...(route ? [route] : [])])
  const id = brandString<QuoteId>(requestDigest)
  const quote: Quote = deepFreeze(structuredClone({
    id,
    step: edit,
    ...(route && { route }),
    checkpoint,
    requestDigest,
    materials,
    target: intent.target,
    ceiling,
  }))
  const { current, written } = intent.step ?? {}
  return {
    quote,
    // 无意见重写保留空记录，采纳后不再沿用被替换稿的要求和手改。
    notes: current || written || step.candidate || fromScratch || referenceKey || syncDrafts ? {
      ...(syncDrafts && { syncDrafts }),
      ...(referenceKey && { referenceKey }),
      ...(fromScratch && { fromScratch }),
      previousRequests: [...current?.previousRequests ?? [], ...written?.requests ?? []], authorEdits: current?.authorEdits ?? [],
    } : undefined,
    request: deepFreeze(structuredClone(request)),
    slot,
  }
}
