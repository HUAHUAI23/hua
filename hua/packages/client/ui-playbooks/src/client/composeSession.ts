/** 成片清单的草稿、提交状态与回执。按画布保留到应用关闭，界面卸载不影响进行中的请求。 */
import type { ComposeDraft, ComposeReply, ComposeScope } from '@hua/compose/types'

/** 清单的一份不可变快照。 */
export interface ComposeState {
  readonly draft?: ComposeDraft | undefined
  readonly result?: ComposeReply | undefined
  /** 请求尚未返回，期间不能编辑或再次提交。 */
  readonly busy: boolean
  /** 请求没有返回结果，提交前须重新校验。 */
  readonly failed: boolean
}

/** 一张画布的清单。 */
export interface ComposeSession {
  readonly read: () => ComposeState
  readonly update: (change: Partial<ComposeState>) => void
  /** 返回取消订阅的函数。 */
  readonly subscribe: (listener: () => void) => () => void
}

/** @returns 空清单。 */
export function createComposeSession(): ComposeSession {
  let state: ComposeState = { busy: false, failed: false }
  const listeners = new Set<() => void>()
  return {
    read: () => state,
    update: change => {
      state = { ...state, ...change }
      for (const listener of listeners) listener()
    },
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

/** 取得画布的清单，同一项目和画布始终返回同一份。 */
export type ComposeSessions = (scope: ComposeScope) => ComposeSession

/** @returns 尚无清单的集合。 */
export function createComposeSessions(): ComposeSessions {
  const sessions = new Map<string, ComposeSession>()
  return ({ projectId, canvasId }) => {
    const key = `${projectId}/${canvasId}`
    const session = sessions.get(key) ?? createComposeSession()
    sessions.set(key, session)
    return session
  }
}
