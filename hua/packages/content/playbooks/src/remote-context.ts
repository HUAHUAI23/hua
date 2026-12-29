/** Host 为 Remote 调用与 Agent 工具调用解析并绑定的作用域、发起人与审批上下文。 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { JobToolCall } from '@deepseek-ai/dsh-jobs'
import type { TaskInitiator } from '@hua/contracts'
import type { DocumentScope } from '@hua/documents'
import type { CanvasId } from '@hua/ids'
import type { AutoWriteQuote, Quote } from './types.ts'

/** 经由桌面端 Remote 发起的操作固定归属为人工发起人。 */
export const PERSON_INITIATOR: Extract<TaskInitiator, { readonly author: 'person' }> = Object.freeze({
  author: 'person',
})

/** Host 从已连接 Peer 解析出的访问边界与可选绑定作用域。 */
export interface ResolvedPlaybookAccess {
  /** 当客户端请求省略作用域时采用的 Host 绑定作用域。 */
  readonly scope?: DocumentScope
  /** 每次读写方法、作品、运行和订阅前执行的域归属校验。 */
  readonly canAccess: (scope: DocumentScope) => boolean
  /** 可选：核验单步报价是否已在 Host 侧获得用户审批。 */
  readonly approved?: (quote: Quote) => boolean
  /** 可选：核验分集连写报价是否已在 Host 侧获得用户审批与预算放行。 */
  readonly approvedAutoWrite?: (quote: AutoWriteQuote) => boolean
}

/** 绑定到单次 Remote 调用生命周期的 Host 权威上下文。 */
export interface PlaybookRemoteContext extends ResolvedPlaybookAccess {
  /** Host 签发的发起人，客户端参数不可覆盖。 */
  readonly author: Extract<TaskInitiator, { readonly author: 'person' }>
  /** 发起本次调用的 Peer 标识。 */
  readonly peerId: string
}

/** Agent 工具在同步服务调用栈内向 Host 提供的会话绑定、所有者和花费放行凭据。 */
export interface PlaybookToolInvocationContext {
  /** Host 双向核验会话与画布后签发的 Agent 发起人。 */
  readonly author: Extract<TaskInitiator, { readonly author: 'agent' }>
  /** 会话绑定的项目或独立画布作用域。 */
  readonly scope: DocumentScope
  /** 会话绑定的画布标识。 */
  readonly canvasId?: CanvasId
  /** 可选：发起本次工具调用的 Agent 实例，用于模型选择与 job 归属。 */
  readonly owner?: Agent
  /** 可选：与本次工具执行关联的 job 调用链标识。 */
  readonly toolCall?: JobToolCall
  /** 核验给定冻结报价是否已通过本次工具调用的花费审批与预算检查。 */
  readonly approved: (quote: Quote) => boolean
  /** 可选：核验分集连写冻结报价是否已通过本次工具调用的花费审批与预算检查。 */
  readonly approvedAutoWrite?: (quote: AutoWriteQuote) => boolean
}

const remoteContextStorage = new AsyncLocalStorage<PlaybookRemoteContext>()
let currentToolInvocation: PlaybookToolInvocationContext | undefined

/**
 * 读取当前同步或异步调用链中由 PlaybooksController 绑定的 Host Remote 上下文。
 * Host 本地工具或后台任务直接调用服务时返回 undefined。
 * @returns 当前 Remote 调用的上下文；非 Remote 调用返回 undefined。
 */
export function getPlaybookRemoteContext(): PlaybookRemoteContext | undefined {
  return remoteContextStorage.getStore()
}

/**
 * 在指定的 Host Remote 上下文中执行回调，供服务与 fake 读取本次调用的作者、域权限和审批记录。
 * @param context - Host 解析出的调用上下文。
 * @param fn - 需要绑定上下文的操作。
 * @returns 回调返回值。
 */
export function runWithPlaybookRemoteContext<T>(context: PlaybookRemoteContext, fn: () => T): T {
  return remoteContextStorage.run(context, fn)
}

/**
 * 在退出当前 Remote AsyncLocalStorage 上下文后执行回调，避免后台异步 job 继承发起调用的 Peer。
 * @param fn - 需要脱离当前 Remote 上下文执行的操作。
 * @returns 回调返回值。
 */
export function exitPlaybookRemoteContext<T>(fn: () => T): T {
  return remoteContextStorage.exit(fn)
}

/**
 * 读取当前同步调用栈中由工作台 Agent 工具绑定的会话与花费凭据。
 * 异步后台任务不继承该凭据。
 * @returns 当前同步工具调用凭据；非工具调用返回 undefined。
 */
export function getPlaybookToolInvocation(): PlaybookToolInvocationContext | undefined {
  return currentToolInvocation
}

/**
 * 在同步工具调用栈内绑定工作台工具凭据，调用返回后立即恢复原栈帧。
 * @param context - 已通过会话与画布双向核验的工具调用凭据。
 * @param fn - 同步执行的 PLY 服务操作。
 * @returns 回调返回值。
 */
export function runWithPlaybookToolInvocation<T>(context: PlaybookToolInvocationContext, fn: () => T): T {
  const previous = currentToolInvocation
  currentToolInvocation = context
  try {
    return fn()
  } finally {
    currentToolInvocation = previous
  }
}
