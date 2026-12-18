/** 按 mina 的 ChainModule 组织协议与执行器，目录和派发共用一份注册记录。 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { CostEstimate } from '@hua/generation'
import { promptLocales, type PromptLocale, type PromptProtocols } from '@hua/prompt-packs'
import type { ChainDefinition, ChainDescriptor } from './contract.ts'
import { ChainError, type ChainErrorCode } from './errors.ts'
import type { ChainKey, ChainRequest, ChainRunId } from './requests.ts'
import type { ChainModelStream } from './stream.ts'
import type { ChainCompletion } from './results.ts'

/** 业务键与提示词入口之间的唯一映射。 */
export const chainDefinitions = [
  { key: 'screenplay', promptKey: 'writing.screenplay', inputs: ['instruction', 'target'], resultKind: 'script' },
  { key: 'style', promptKey: 'style.bind', inputs: ['description|script'], resultKind: 'style' },
  { key: 'assets_extract', promptKey: 'assets.extract', inputs: ['script', 'assets'], resultKind: 'assets' },
  { key: 'storyboard', promptKey: 'writing.storyboard', inputs: ['script', 'assets', 'target'], resultKind: 'storyboard' },
  {
    key: 'shots_compile', promptKey: 'production.storyboard_to_video',
    inputs: ['storyboard', 'shotIds', 'assets', 'video', 'canvasId'], resultKind: 'plan',
  },
  { key: 'review', promptKey: 'production.review', inputs: ['storyboard', 'shotIds', 'subject'], resultKind: 'report' },
  { key: 'watch', promptKey: 'production.watch', inputs: ['segments'], resultKind: 'report' },
] as const satisfies readonly ChainDefinition[]

/** 执行器只处理一次已登记请求，不能通过返回值写入应用回执。 */
export interface ChainExecution {
  readonly runId: ChainRunId
  readonly owner?: Agent
  /** 仅绑定已审批模型的 Host job 提供。 */
  readonly model?: Pick<ChainModelStream, 'streamChainText' | 'usage' | 'limits' | 'context'>
  readonly signal: AbortSignal
  /** 进度和截至当前已发生的累计用量，取消时保留。 */
  readonly progress: (completed: number, usage: CostEstimate, attempt?: number) => void
  readonly protocols: PromptProtocols
  /** Compiler revision frozen by the Host for deterministic plan fingerprints. */
  readonly compilerVersion?: string
}

/** 可由本地实现或离线录制替换。 */
export type ChainExecutor = (input: ChainRequest, execution: ChainExecution) => Promise<ChainCompletion>

/** 一条链的内置协议和执行器，缺少任一语言的协议时拒绝加载。 */
export interface ChainModule {
  readonly key: ChainKey
  readonly protocols: Readonly<Record<PromptLocale, PromptProtocols>>
  readonly execute: ChainExecutor
  readonly unavailableReason?: ChainErrorCode
}

interface RegisteredChain {
  readonly descriptor: ChainDescriptor
  readonly execute: ChainExecutor
  readonly protocols: ChainModule['protocols']
}

function checkProtocols(key: ChainKey, protocols?: Partial<Record<PromptLocale, Partial<PromptProtocols>>>): void {
  for (const locale of promptLocales) {
    const pair = protocols?.[locale]
    if (!pair?.system?.trim() || !pair.output?.trim()) {
      throw new ChainError('HUA_CHAIN_PACK_INVALID', { cause: { key, locale } })
    }
  }
}

/** 在 Host 装配时一次注册七个模块，后续查询均返回独立快照。 */
export class ChainRegistry {
  readonly #entries = new Map<ChainKey, RegisteredChain>()

  constructor(modules: readonly ChainModule[]) {
    for (const { key, protocols, execute, unavailableReason } of modules) {
      const definition = chainDefinitions.find(item => item.key === key)
      if (!definition || this.#entries.has(key) || typeof execute !== 'function') {
        throw new ChainError('HUA_CHAIN_INVALID_INPUT')
      }
      checkProtocols(key, protocols)
      const descriptor: ChainDescriptor = unavailableReason
        ? { ...definition, available: false, reason: unavailableReason }
        : { ...definition, available: true }
      this.#entries.set(key, { descriptor, execute, protocols: structuredClone(protocols) })
    }
    if (this.#entries.size !== chainDefinitions.length) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  }

  /** @returns 仅含业务元数据和可用性的有序目录。 */
  list(): readonly ChainDescriptor[] {
    return Array.from(this.#entries.values(), entry => structuredClone(entry.descriptor))
  }

  /**
   * @param key - 请求中的业务键。
   * @param locale - 请求指定的提示词语言。
   * @returns 同一模块的执行器与两段内置协议，不可用时抛出目录中的原因。
   */
  resolve(key: ChainKey, locale: PromptLocale): { execute: ChainExecutor; protocols: PromptProtocols } {
    const entry = this.#entries.get(key)
    if (!entry) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    if (!entry.descriptor.available) throw new ChainError(entry.descriptor.reason)
    return { execute: entry.execute, protocols: structuredClone(entry.protocols[locale]) }
  }
}
