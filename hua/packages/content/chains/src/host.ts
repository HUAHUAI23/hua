/** Host 工具专用的报价与草稿入口，不注册 Remote 方法。 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Branded } from '@deepseek-ai/dsh-brand'
import type { JobToolCall } from '@deepseek-ai/dsh-jobs'
import type { TaskInitiator } from '@hua/contracts'
import type { CostEstimate } from '@hua/generation'
import type { ChainRequest } from './requests.ts'
import type { ChainRun } from './results.ts'

/** 模型报价与审批后派发共用同一份输入。 */
export interface ChainSpend {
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
  preview(input: ChainRequest<'shots_compile'>, origin: Extract<TaskInitiator, { author: 'agent' }>): {
    readonly run: ChainRun
    readonly planId: Branded<'HuaPlanId'>
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    chainSpend: ChainSpend
    chainPreview: ChainPreview
  }
}
