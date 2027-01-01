/** Host 工具专用的报价与草稿入口，不注册 Remote 方法。 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { JobToolCall } from '@deepseek-ai/dsh-jobs'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type { TaskInitiator } from '@hua/contracts'
import type { CostEstimate } from '@hua/generation'
import type { PlaybookRunId } from './contract.ts'
import type { ChainRequest, ChainRunId } from './requests.ts'
import type { ChainRun, DocumentReceipt } from './results.ts'
import type { ChainPreviewEvent } from './stream.ts'

/** 模型报价与审批后派发共用同一份输入。 */
export interface ChainSpend {
  /** 会话创作免审批。显式设置预算时，派发前须核对并预留本次费用上限。 */
  run(input: ChainRequest, owner: Agent, toolCall: JobToolCall, signal: AbortSignal): Promise<ChainRun>
  /** 仅供 Host 的 spend 工具。审批绑定报价摘要，派发前重新报价核对。 */
  prepareSpend(input: ChainRequest, owner: Agent, toolCall: JobToolCall, signal: AbortSignal): Promise<{
    readonly digest: string
    readonly estimate: CostEstimate
    readonly model: string
    readonly source: 'byok' | 'cloud'
    dispatch(approvedDigest: string): ChainRun
  }>
}

/** 只读已存分镜并持久化零费用草稿，禁止派发模型任务。 */
export interface ChainPreview {
  /** 以当前工具调用为发起人，返回运行和持久计划 ID。 */
  preview(input: ChainRequest<'shots_compile'>, origin: Extract<TaskInitiator, { author: 'agent' }>, adjustRunId?: ChainRunId): {
    readonly run: ChainRun
    readonly planId: Branded<'HuaPlanId'>
  }
  /** 对原会话的本地预览逐镜取最近秒数，复核后更新同一计划，不插入。 */
  adjustDurations(sessionId: SessionId, runId: ChainRunId): ChainRun
}

/** 工作台派发剧本链时的会话与发起人绑定。 */
export interface PlaybookChainBinding {
  readonly session: Session
  readonly initiator: TaskInitiator
  readonly owner?: Agent
  readonly toolCall?: JobToolCall
  readonly stepModel?: { readonly provider: string; readonly model: string }
  /** 接收正文、思考和检查进度，不得抛错或等待。 */
  readonly preview?: (event: ChainPreviewEvent) => void
}

/** 仅供 Host 的 PLY provider 调用，不注册 Remote 方法。 */
export interface PlaybookChainHost {
  /** 首次写作前读取当前模型能力，不要求该模型已定价。 */
  prepareModel(session: Session, owner?: Agent, stepModel?: PlaybookChainBinding['stepModel']): Promise<void>
  /** 按绑定会话与当前模型路由同步估算 `screenplay` 请求的费用上限。 */
  estimate(input: ChainRequest<'screenplay'>, session: Session, owner?: Agent, stepModel?: PlaybookChainBinding['stepModel']): CostEstimate
  /** 以工作台运行标识登记并派发 `screenplay` 单链 job。 */
  run(playbookRunId: PlaybookRunId, input: ChainRequest<'screenplay'>, binding: PlaybookChainBinding): ChainRun
  /** 仅允许原工作台运行确认其剧本候选，返回唯一文档版本回执。 */
  apply(playbookRunId: PlaybookRunId, runId: ChainRunId, origin: TaskInitiator, reviewedContent?: string): DocumentReceipt
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    chainSpend: ChainSpend
    chainPreview: ChainPreview
    playbookChains: PlaybookChainHost
  }
}
