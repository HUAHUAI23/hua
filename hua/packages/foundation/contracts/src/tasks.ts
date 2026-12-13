/** 生成任务的状态与来源（TSK `gen_tasks`、`hua/task/*` 事件与 UI 共用）。 */

import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { brandString } from '@deepseek-ai/dsh-brand'
import { z } from 'zod'
import { CanvasIdSchema, NodeIdSchema } from './ids.ts'

/** TSK 状态机中的全部状态，迁移规则见 TSK §6。 */
export const GenTaskStatusSchema = z.enum([
  'queued', 'submitting', 'running', 'downloading', 'succeeded', 'failed', 'cancelled', 'unknown',
])

/** 进入后会创建投递收据并发出 `hua/task/settled` 的状态。`unknown` 表示结果待用户确认，不是失败。 */
export const SETTLED_GEN_TASK_STATUSES = ['succeeded', 'failed', 'cancelled', 'unknown'] as const

/** 发起任务的主体：用户在界面中操作，或某个 Agent 的一次工具调用。 */
export const TaskInitiatorSchema = z.discriminatedUnion('author', [
  z.strictObject({ author: z.literal('person') }),
  z.strictObject({
    author: z.literal('agent'),
    sessionId: z.string().min(1).transform(value => brandString<SessionId>(value)),
    callId: z.string().min(1).transform(value => brandString<ToolCallId>(value)),
  }),
])

/** 任务来源。M1 只有画布节点；结果写回该节点的 `mediaView`。 */
export const TaskOriginSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('canvas_node'),
    canvasId: CanvasIdSchema,
    nodeId: NodeIdSchema,
    initiator: TaskInitiatorSchema,
  }),
])

/** 生成任务状态。 */
export type GenTaskStatus = z.infer<typeof GenTaskStatusSchema>
/** 任务发起主体。 */
export type TaskInitiator = z.infer<typeof TaskInitiatorSchema>
/** 任务来源。 */
export type TaskOrigin = z.infer<typeof TaskOriginSchema>

/**
 * 判断状态是否会触发 settled 通知。
 * @param status - 任务状态。
 * @returns 属于 {@link SETTLED_GEN_TASK_STATUSES} 时为 true。
 */
export function isSettledGenTaskStatus(status: GenTaskStatus): boolean {
  return (SETTLED_GEN_TASK_STATUSES as readonly GenTaskStatus[]).includes(status)
}
