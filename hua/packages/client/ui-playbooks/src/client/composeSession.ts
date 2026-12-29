/** 成片清单的草稿、提交状态与回执。按画布恢复本机草稿与提交回执，界面卸载不影响进行中的请求。 */
import { z } from 'zod'
import type { ComposeDraft, ComposeReply, ComposeScope } from '@hua/compose/types'

/** 清单的一份不可变快照。 */
export interface ComposeState {
  readonly draft?: ComposeDraft | undefined
  readonly result?: ComposeReply | undefined
  /** 请求尚未返回，期间不能编辑或再次提交。 */
  readonly busy: boolean
  readonly storageFailed?: boolean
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

// 空数字框的 valueAsNumber 为 NaN，JSON 将它存为 null。恢复为空框，补齐前由 required 阻止预检。
const draftNumber = z.number().nullable().transform(value => value ?? Number.NaN)
const range = { mediaId: z.string(), inMs: draftNumber, outMs: draftNumber }
const stored = z.object({
  draft: z.object({
    version: z.literal(1),
    clips: z.array(z.object({ ...range, nodeId: z.string().min(1).optional(), title: z.string().trim().min(1).optional(), audio: z.enum(['keep', 'mute']), dissolveMs: draftNumber })),
    tracks: z.array(z.object({ ...range, atMs: draftNumber, gain: draftNumber })),
    captions: z.array(z.object({ startMs: draftNumber, endMs: draftNumber, text: z.string() })),
    output: z.object({ size: z.enum(['1920x1080', '1080x1920']), fps: z.literal(30), format: z.literal('mp4') }),
  }),
  taskId: z.string().optional(),
})

/**
 * @param local - 仅在当前设备恢复草稿及已提交任务编号。
 * @returns 不复用上次预检结论的编辑会话。
 */
export function createComposeSession(local?: { storage: Storage; key: string }): ComposeSession {
  let state: ComposeState = { busy: false, failed: false }
  if (local) {
    try {
      const raw = local.storage.getItem(local.key)
      if (raw) {
        const { draft, taskId } = stored.parse(JSON.parse(raw))
        state = { ...state, draft, ...(taskId && { result: { kind: 'submitted', taskId } }) }
      }
    } catch {
      state = { ...state, storageFailed: true }
    }
  }
  const listeners = new Set<() => void>()
  return {
    read: () => state,
    update: change => {
      state = { ...state, ...change }
      if (local && ('draft' in change || change.result?.kind === 'submitted')) {
        try {
          if (state.draft) {
            const taskId = state.result?.kind === 'submitted' ? state.result.taskId : undefined
            local.storage.setItem(local.key, JSON.stringify({ draft: state.draft, taskId }))
          } else local.storage.removeItem(local.key)
          state = { ...state, storageFailed: false }
        } catch {
          state = { ...state, storageFailed: true }
        }
      }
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

/**
 * @param storage - 本机工作台编辑记录。
 * @returns 按画布惰性恢复的清单集合。
 */
export function createComposeSessions(storage?: Storage): ComposeSessions {
  const sessions = new Map<string, ComposeSession>()
  return ({ projectId, canvasId }) => {
    const key = `hua.compose.v1/${projectId ?? 'canvas'}/${canvasId}`
    const session = sessions.get(key) ?? createComposeSession(storage && { storage, key })
    sessions.set(key, session)
    return session
  }
}
