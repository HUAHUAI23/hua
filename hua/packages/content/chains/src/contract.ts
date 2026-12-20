/** Host 绑定访问域和授权后向工具、面板与工作台提供的单链服务。 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { JobToolCall } from '@deepseek-ai/dsh-jobs'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { TaskInitiator } from '@hua/contracts'
import type { CostEstimate } from '@hua/generation'
import type { PromptChainKey } from '@hua/prompt-packs'
import type { ChainErrorCode } from './errors.ts'
import type { ChainKey, ChainRequest, ChainRunId, ChainScope } from './requests.ts'
import type { ApplyReceipt, ChainOutcome, ChainRun, DocumentReceipt, Selection } from './results.ts'

/** 输入需求是目录提示，具体字段由对应的 ChainRequest 规定。 */
export interface ChainDefinition {
  readonly key: ChainKey
  readonly promptKey: PromptChainKey
  readonly inputs: readonly string[]
  readonly resultKind: 'script' | 'style' | 'assets' | 'storyboard' | 'plan' | 'report'
}

/** 暂时不可用的链仍可列出，包含可本地化的原因。 */
export type ChainDescriptor = ChainDefinition & (
  | { readonly available: true }
  | { readonly available: false; readonly reason: ChainErrorCode }
)

/** 所有查询均复核当前访问权。只读查询不启动 job。 */
export interface Chains {
  /** 仅供 Host 的 spend 工具。审批绑定报价摘要，派发前重新报价核对。 */
  prepareSpend?(input: ChainRequest, owner: Agent, toolCall: JobToolCall, signal: AbortSignal): Promise<{
    readonly digest: string
    readonly estimate: CostEstimate
    readonly model: string
    readonly source: 'byok' | 'cloud'
    dispatch(approvedDigest: string): ChainRun
  }>
  /** 仅供本地草稿工具。没有该能力的服务不能通过 run 代替。 */
  preview?(input: ChainRequest<'shots_compile'>, origin: Extract<TaskInitiator, { author: 'agent' }>): {
    readonly run: ChainRun
    readonly planId: Branded<'HuaPlanId'>
  }
  /** @returns 按注册顺序排列的七链目录。 */
  list(): readonly ChainDescriptor[]
  /**
   * @param input - 待校验的单链请求。
   * @param uiSession - Host 核实画布绑定的 UI 会话。
   * @returns 覆盖修复预算的费用上限，缺价报 HUA_CHAIN_ESTIMATE_UNAVAILABLE。
   */
  estimate(input: ChainRequest, uiSession?: SessionId): CostEstimate
  /**
   * @param input - Host 已核对的请求，域内同键异参报 HUA_CHAIN_KEY_CONFLICT。
   * @param owner - Host 绑定的 job 所有者。
   * @param uiSession - 来自已认证界面的会话，用于审批与 Session 日志。
   * @returns 已登记的新运行或原运行快照。
   */
  run(input: ChainRequest, owner?: Agent, uiSession?: SessionId): ChainRun
  /**
   * @param scope - 项目或独立画布。
   * @param idempotencyKey - 原请求幂等键。
   * @returns 已登记的运行，未登记时为 undefined。
   */
  findByKey(scope: ChainScope, idempotencyKey: string): ChainRun | undefined
  /**
   * @param runId - 已登记的运行。
   * @returns 当前运行快照。
   */
  get(runId: ChainRunId): ChainRun
  /**
   * @param runId - 已登记的运行。
   * @returns 终态及回执，运行中为 undefined。
   */
  outcome(runId: ChainRunId): ChainOutcome | undefined
  /**
   * @param runId - 需停止的运行。
   * @returns 请求取消后的快照，已有终态保持不变。
   */
  cancel(runId: ChainRunId): ChainRun
  /**
   * @param runId - 已成功且允许直接应用的运行。
   * @param selection - 整份候选或单个资产项。同一运行的同项写入中再次确认报 HUA_CHAIN_WRITE_CONFLICT。
   * @param origin - Host 从已认证的上下文确定的发起人。
   * @returns 已提交的唯一回执，工作台候选和报告禁止直接应用。
   */
  apply(runId: ChainRunId, selection: Selection, origin: TaskInitiator): ApplyReceipt
}

/** 由 PLY 分配的运行标识，重启核对时沿用。 */
export type PlaybookRunId = Branded<'HuaPlaybookRunId'>

/** 仅交给 Host 的 PLY provider，普通链服务和 Remote 不暴露此入口。 */
export interface PlaybookChains {
  /**
   * @param playbookRunId - 负责采纳的工作台运行。
   * @param input - 单步剧本请求。
   * @param owner - Host 绑定的 job 所有者。
   * @returns 只有原工作台运行可以采纳的链运行。
   */
  run(playbookRunId: PlaybookRunId, input: ChainRequest<'screenplay'>, owner?: Agent): ChainRun
  /**
   * @param playbookRunId - PLY 已复核的活动运行。
   * @param runId - 该步骤登记的链运行。
   * @param origin - Host 确定的采纳发起人。
   * @returns 用于恢复检查点的唯一文档版本回执。
   */
  apply(playbookRunId: PlaybookRunId, runId: ChainRunId, origin: TaskInitiator): DocumentReceipt
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 单次链运行与普通候选应用。 */
    chains: Chains
  }
}
