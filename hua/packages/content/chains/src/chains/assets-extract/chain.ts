/** assets_extract 链执行器与模块注册定义，对照剧本与冻结 AST 清单生成待逐项确认的差异候选。 */
import { ChainError, type ChainDiagnostic } from '../../errors.ts'
import type { ChainExecution, ChainModule } from '../../registry.ts'
import { runChainOutput, toChainFailureCompletion } from '../../repair.ts'
import type { ChainRequest } from '../../requests.ts'
import type { ChainCompletion } from '../../results.ts'
import { createAssetsExtractParser, inventoryFromManifest } from './delta.ts'
import { assetsExtractProtocols } from './prompt.ts'

/**
 * 执行一次 `assets_extract` 链：对照冻结剧本与 AST 清单生成角色、场景、道具的新增或更新候选及依据，不直接写入 AST。
 * @param input - 已通过授权与冻结报价的单链请求，必须为 `assets_extract` 链。
 * @param execution - Host 提供的运行上下文、取消信号与已审批模型流。
 * @returns 带待确认资产差异项、累计用量和诊断的终态结果。
 */
export async function executeAssetsExtractChain(
  input: ChainRequest,
  execution: ChainExecution,
): Promise<ChainCompletion> {
  if (input.chain !== 'assets_extract') throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  const model = execution.model
  if (!model) throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE')

  const context = model.context(0)
  const script = context.documents[0]
  if (!script || !script.content.trim()) {
    throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  }

  const inventory = context.assetInventory ?? inventoryFromManifest(context.assets)
  const parse = createAssetsExtractParser(inventory, {
    ...(input.intent.assets.type !== undefined && { filterType: input.intent.assets.type }),
  })

  const output = await runChainOutput({
    unit: 0,
    model,
    signal: execution.signal,
    locale: input.locale,
    parse,
  })
  if (!output.ok) return toChainFailureCompletion(output, model.usage)

  const diagnostics: ChainDiagnostic[] = [
    ...output.diagnostics,
    ...output.value.unresolved.map(message => ({ code: 'ASSET_UNRESOLVED', message })),
  ]
  if (output.value.items.length === 0) {
    diagnostics.push({
      code: 'ASSET_NO_CHANGES',
      message: input.locale === 'zh-Hans'
        ? '剧本中未发现需要新增或更新的资产差异。'
        : 'No new or updated story assets were found against the current manifest.',
    })
  }

  return {
    status: 'succeeded',
    candidate: {
      chain: 'assets_extract',
      items: output.value.items,
    },
    diagnostics,
    usage: model.usage,
  }
}

/** 供 Host 注册表装配的 `assets_extract` 链模块，包含双语内置协议与本地执行器。 */
export const assetsExtractChain: ChainModule = {
  key: 'assets_extract',
  protocols: assetsExtractProtocols,
  execute: executeAssetsExtractChain,
}
