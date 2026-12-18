/** style 链执行器与模块注册定义，复用共享输出修复循环与冻结风格上下文。 */
import { parseStyleProfileInput } from '@hua/style-profiles'
import { ChainError, type ChainDiagnostic } from '../../errors.ts'
import type { ChainOutputParser } from '../../json-output.ts'
import type { ChainExecution, ChainModule } from '../../registry.ts'
import { runChainOutput, toChainFailureCompletion } from '../../repair.ts'
import type { ChainRequest } from '../../requests.ts'
import type { ChainCompletion } from '../../results.ts'
import { applyStyleBindPatch } from './patch.ts'
import { styleProtocols } from './prompt.ts'
import { parseStyleBindPatch, parseStyleBindResult, type StyleBindPatch } from './schema.ts'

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
  const parse: ChainOutputParser<StyleBindPatch> = current ? parseStyleBindPatch : parseStyleBindResult
  const output = await runChainOutput({
    unit: 0,
    model,
    signal: execution.signal,
    locale: input.locale,
    parse,
  })
  if (!output.ok) return toChainFailureCompletion(output, model.usage)
  const applied = applyStyleBindPatch(current, output.value)
  if (!applied) {
    return {
      status: 'failed',
      errorCode: 'HUA_CHAIN_OUTPUT_INVALID',
      usage: model.usage,
      diagnostics: [
        ...output.diagnostics,
        {
          code: 'STYLE_PROFILE_INCOMPLETE',
          message: input.locale === 'zh-Hans'
            ? '风格输出缺少必填字段，无法构成完整的风格档案。'
            : 'Style output is missing required fields to form a complete style profile.',
        },
      ],
    }
  }
  const description = input.intent.description?.trim()
  const sourceText = description ? description.slice(0, MAX_SOURCE_TEXT_CHARS) : current?.sourceText
  const profile = parseStyleProfileInput({
    ...applied.profile,
    ...(sourceText !== undefined && { sourceText }),
  })
  const diagnostics: ChainDiagnostic[] = [...output.diagnostics]
  if (current && applied.changed.length === 0) {
    diagnostics.push({
      code: 'STYLE_NO_CHANGES',
      message: input.locale === 'zh-Hans'
        ? '本次调整未改变现有风格档案内容。'
        : 'This revision did not change the current style profile.',
    })
  }
  return {
    status: 'succeeded',
    candidate: { chain: 'style', profile },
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
