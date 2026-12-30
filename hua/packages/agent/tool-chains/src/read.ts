/** 把已持久化的候选和写入回执交给模型，卡片用运行 ID 读取完整内容。 */
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { ChainError, type ApplyReceipt, type ChainCandidate, type ChainRun } from '@hua/chains'
import { isPlanItemBlocked, type TaskInitiator } from '@hua/contracts'
import { assertNever, chainErrorMessage } from './errors.ts'

function json(value: object): Record<string, JsonValue> {
  return JSON.parse(JSON.stringify(value)) as Record<string, JsonValue>
}

function receiptText(receipt: ApplyReceipt) {
  // 存储解析后的字段顺序可能与首次返回不同。
  switch (receipt.kind) {
    case 'document': return `documentId=${receipt.documentId} version=${receipt.version}`
    case 'style': return `style id=${receipt.id} rev=${receipt.rev}`
    case 'plan': return JSON.stringify(receipt.result)
    case 'asset': return `assetId=${receipt.assetId} refKey=${receipt.refKey}`
    default: return assertNever(receipt)
  }
}

function resultOf(candidate: ChainCandidate, planId?: string) {
  switch (candidate.chain) {
    case 'screenplay': return { content: candidate.content }
    case 'storyboard': return { content: candidate.content, shots: candidate.shots }
    case 'style': return { profile: candidate.profile }
    case 'assets_extract': return { candidates: candidate.items }
    case 'watch': return { observations: candidate.observations }
    case 'review': return { shots: candidate.shots }
    case 'shots_compile': return {
      planId, reports: candidate.graph.items.map(({ identity, report }) => ({ shotId: identity.shotId, report })),
    }
    default: return assertNever(candidate)
  }
}

/**
 * @param ctx - 运行所属 Host。
 * @param run - 复核过会话绑定的终态运行。
 * @param origin - 本次工具调用的发起人。
 * @param planId - 本地编译产生的计划 ID。
 * @returns 可供后续工具使用的回执、结果及历史卡片字段。
 */
export function finish(ctx: Context, run: ChainRun, origin: TaskInitiator, planId?: string) {
  const outcome = ctx.chains.outcome(run.id)
  if (!outcome || outcome.status !== run.status || outcome.runId !== run.id) {
    throw new HarnessError('无法核实运行结果，请检查卡片，勿重复提交。', 'HUA_CHAIN_OUTCOME_UNKNOWN')
  }
  const { diagnostics, usage } = outcome
  const candidate = outcome.status === 'succeeded' ? outcome.candidate : undefined
  if (candidate && candidate.chain !== run.chain) throw new ChainError('HUA_CHAIN_OUTPUT_INVALID')
  const blockedShotIds = candidate?.chain === 'shots_compile'
    ? candidate.graph.items.filter(isPlanItemBlocked).map(item => item.identity.shotId) : []
  let receipt: ApplyReceipt | undefined
  let errorCode = 'errorCode' in outcome ? outcome.errorCode : undefined
  let guidance = ''
  if (blockedShotIds.length) {
    errorCode = 'HUA_CHAIN_PLAN_BLOCKED'
    if (candidate?.chain === 'shots_compile' && candidate.graph.items.some(({ report }) =>
      report.adjustments.some(item => item.code === 'duration_clamped'))) {
      guidance = '按各镜 availableDurationSeconds 核对时长。仅时长越界时，原参数附 adjustRunId=' + run.id + ' 重试 compile_shots，整批取最近秒数，保留合法镜头。'
    }
  } else if (candidate?.chain === 'assets_extract') {
    guidance = candidate.items.length ? '请用户在卡片中选择候选，之后用 asset_list 核对实际引用键。' : '没有新候选。'
  } else if (candidate && run.application === 'direct') {
    try {
      receipt = ctx.chains.apply(run.id, { kind: 'all' }, origin)
    } catch (error) {
      if (!(error instanceof ChainError) || !['HUA_CHAIN_WRITE_CONFLICT', 'HUA_CHAIN_STALE_INPUT'].includes(error.code)) throw error
      errorCode = error.code
      guidance = '未覆盖当前版本。手改已保留，本次候选保存在运行卡片中，请核对两份内容。'
    }
  }
  const result = json({
    ...(candidate && resultOf(candidate, planId)), ...(diagnostics.length && { diagnostics }),
    ...(errorCode && { errorCode }), ...(blockedShotIds.length && { blockedShotIds }),
    ...(candidate?.chain === 'assets_extract' && { selected: outcome.receipts }),
    usage: usage.metrics.unpriced ? { metrics: usage.metrics } : usage,
  })
  const status = errorCode && candidate ? 'not_applied' : run.status
  const summary = [
    `runId=${run.id} ${status}`, errorCode && chainErrorMessage(errorCode), guidance,
    receipt && receiptText(receipt), JSON.stringify(result),
  ].filter(Boolean).join('\n')
  return {
    runId: run.id, status, summary, result, ...(receipt && { receipt: json(receipt) }),
    meta: json({
      schema: 'hua.chain.read.v1', version: 1, runId: run.id, chain: run.chain, status: run.status,
      stage: run.stage, progress: run.progress, attempt: run.attempt, application: run.application,
      ...(!usage.metrics.unpriced && { usage: { currency: usage.currency, amount: usage.amount } }),
      errorCode, blockedShotIds, diagnosticCount: diagnostics.length, receiptCount: receipt ? 1 : outcome.receipts.length,
    }),
  }
}
