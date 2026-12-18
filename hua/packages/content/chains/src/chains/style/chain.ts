/** style 链执行器与模块注册定义，复用共享输出修复循环与冻结风格上下文。 */
import { parseStyleProfileInput } from '@hua/style-profiles'
import { ChainError, type ChainDiagnostic } from '../../errors.ts'
import type { ChainExecution, ChainModule } from '../../registry.ts'
import { runChainOutput, toChainFailureCompletion } from '../../repair.ts'
import type { ChainRequest } from '../../requests.ts'
import type { ChainCompletion } from '../../results.ts'
import { applyStyleBindPatch, type AppliedStylePatch } from './patch.ts'
import { styleProtocols } from './prompt.ts'
import { parseStyleBindPatch, parseStyleBindResult } from './schema.ts'

const MAX_SOURCE_TEXT_CHARS = 20_000

/**
 * 执行一次单链 style 提炼或局部修订，仅产出待确认的风格候选，不直接写入风格档案服务。
 * @param input - 已通过授权与冻结报价的单链请求，必须为 `style` 链。
 * @param execution - Host 提供的运行上下文、取消信号与已审批模型流。
 * @returns 带完整风格候选、累计用量和诊断的终态结果。
 */
export async function executeStyleChain(input: ChainRequest, execution: ChainExecution): Promise<ChainCompletion> {
  if (input.chain !== 'style') throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  const model = execution.model
  if (!model) throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE')
  const { profile: current } = model.context(0)
  const expected = input.intent.current
  if (expected ? !current || current.id !== expected.id || current.rev !== expected.rev : current !== undefined) {
    throw new ChainError('HUA_CHAIN_STALE_INPUT')
  }
  let applied: AppliedStylePatch
  let outputDiagnostics: readonly ChainDiagnostic[]
  if (current) {
    const output = await runChainOutput({ unit: 0, model, signal: execution.signal, locale: input.locale, parse: parseStyleBindPatch })
    if (!output.ok) return toChainFailureCompletion(output, model.usage)
    applied = applyStyleBindPatch(current, output.value)
    outputDiagnostics = output.diagnostics
  } else {
    const output = await runChainOutput({ unit: 0, model, signal: execution.signal, locale: input.locale, parse: parseStyleBindResult })
    if (!output.ok) return toChainFailureCompletion(output, model.usage)
    applied = applyStyleBindPatch(undefined, output.value)
    outputDiagnostics = output.diagnostics
  }
  const unchanged = current !== undefined && applied.changed.length === 0
  const description = input.intent.description?.trim()
  const sourceText = unchanged
    ? current.sourceText
    : description ? description.slice(0, MAX_SOURCE_TEXT_CHARS) : current?.sourceText
  const profile = parseStyleProfileInput({
    ...applied.profile,
    ...(sourceText !== undefined && { sourceText }),
  })
  const diagnostics: ChainDiagnostic[] = [...outputDiagnostics]
  if (unchanged) {
    diagnostics.push({
      code: 'STYLE_NO_CHANGES',
      message: input.locale === 'zh-Hans'
        ? '本次调整未改变现有风格档案内容。'
        : 'This revision did not change the current style profile.',
    })
  }
  return {
    status: 'succeeded',
    candidate: { chain: 'style', profile, ...(unchanged && { unchanged: true }) },
    diagnostics,
    usage: model.usage,
  }
}

/** 供 Host 注册表装配的 style 链模块，包含双语内置协议与本地执行器。 */
export const styleChain: ChainModule = {
  key: 'style',
  protocols: styleProtocols,
  execute: executeStyleChain,
}
