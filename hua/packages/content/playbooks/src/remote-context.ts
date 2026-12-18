/** Host 为 Remote 调用解析并绑定的作用域、发起人与审批上下文。 */
import { AsyncLocalStorage } from 'node:async_hooks'
import type { TaskInitiator } from '@hua/contracts'
import type { DocumentScope } from '@hua/documents'
import type { Quote } from './types.ts'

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
}

/** 绑定到单次 Remote 调用生命周期的 Host 权威上下文。 */
export interface PlaybookRemoteContext extends ResolvedPlaybookAccess {
  /** Host 签发的发起人，客户端参数不可覆盖。 */
  readonly author: Extract<TaskInitiator, { readonly author: 'person' }>
  /** 发起本次调用的 Peer 标识。 */
  readonly peerId: string
}

const remoteContextStorage = new AsyncLocalStorage<PlaybookRemoteContext>()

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
