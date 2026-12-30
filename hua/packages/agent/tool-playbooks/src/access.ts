/** PLY 服务是同步的。仅在服务调用栈内向 Host 提供作者、权限和已批准的报价。 */
import { isDeepStrictEqual } from 'node:util'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { JobToolCall } from '@deepseek-ai/dsh-jobs'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import type { TaskInitiator } from '@hua/contracts'
import type { DocumentScope } from '@hua/documents'
import { WRITING_SCOPE } from '@hua/documents/types'
import { PlaybookError, runWithPlaybookToolInvocation, type AutoWriteQuote, type Quote } from '@hua/playbooks'

export interface PlaybookToolAccess {
  readonly author: Extract<TaskInitiator, { author: 'agent' }>
  readonly scope: DocumentScope
}

/** 同步工具调用栈附加给 Host 的运行时所有者与调用链标识。 */
export interface PlaybookToolAccessOptions {
  readonly owner?: Agent
  readonly toolCall?: JobToolCall
}

let current: (PlaybookToolAccess & {
  approved: (quote: Quote) => boolean
  approvedAutoWrite?: (quote: AutoWriteQuote) => boolean
}) | undefined

/** @returns Host 用于 canAccess、origin 和 approved 的当前调用凭据，异步任务不继承。 */
export function getPlaybookToolAccess() {
  return current
}

/** @param exec - 本次工具调用。
 * @returns 当前调用的作者与文字创作域。
 */
export function binding(exec: ToolExecution): PlaybookToolAccess {
  exec.signal.throwIfAborted()
  if (!exec.agent) throw new PlaybookError('HUA_PLY_NOT_FOUND')
  const sessionId = exec.agent.session.id
  return { author: { author: 'agent', sessionId, callId: exec.callId }, scope: WRITING_SCOPE }
}

/** @param access - 调用者。
 * @param call - 同步 PLY 调用。
 * @param grant - 仅在付费门控放行后提供。
 * @param options - 可选的 Agent 所有者与 job 调用链标识。
 * @returns 原服务结果。
 */
export function withAccess<T>(
  access: PlaybookToolAccess,
  call: () => T,
  grant?: Quote | AutoWriteQuote,
  options?: PlaybookToolAccessOptions,
): T {
  const previous = current
  const isAutoGrant = (value: Quote | AutoWriteQuote | undefined): value is AutoWriteQuote =>
    value !== undefined && 'firstStep' in value
  const active = {
    ...access,
    approved: (quote: Quote): boolean =>
      current === active
      && grant !== undefined
      && isDeepStrictEqual(isAutoGrant(grant) ? grant.firstStep : grant, quote),
    approvedAutoWrite: (quote: AutoWriteQuote): boolean =>
      current === active
      && isAutoGrant(grant)
      && isDeepStrictEqual(grant, quote),
  }
  current = active
  try {
    return runWithPlaybookToolInvocation({
      ...active,
      ...(options?.owner ? { owner: options.owner } : {}),
      ...(options?.toolCall ? { toolCall: options.toolCall } : {}),
    }, call)
  } finally {
    current = previous
  }
}
