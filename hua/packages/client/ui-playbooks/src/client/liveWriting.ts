/** 正在写的正文、思考和进度。只由显示它的组件订阅，工作区不随每段正文重新渲染。移植 mina store/live-text 的订阅方式。 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { Material, Position, RunId, RunView, ScriptId, TextPatch, WritingFrame, WritingPhase } from '@hua/playbooks/types'
import { extractPlaybookErrorCode } from './domain.ts'
import type { PlaybooksActions } from './queries.ts'

const RETRY_MS = 1000
const MAX_RETRY_MS = 15_000

/** 一次写作的最新过程。 */
export interface LiveWriting {
  readonly runId: RunId
  readonly position: Position
  readonly phase: WritingPhase
  readonly materials: readonly Material[]
  readonly text: string
  readonly thinking: string
  /** 按本机时钟换算的开始时刻和最近一次收到模型输出的时刻。 */
  readonly startedAt: number
  readonly activeAt: number
}

/** 可订阅的写作过程。运行结束后保留最后的正文，直到界面取得候选稿或作品状态。 */
export interface LiveWritingSource {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => LiveWriting | undefined
}

function patched(text: string, { offset, append }: TextPatch): string {
  return text.slice(0, offset) + append
}

/**
 * @param previous - 已合并的过程，另一次运行的内容不沿用。
 * @param frame - Host 发来的一帧。
 * @param now - 收到该帧的本机时刻。
 * @returns 合并后的过程。
 */
export function applyWritingFrame(previous: LiveWriting | undefined, frame: WritingFrame, now: number): LiveWriting | undefined {
  if (frame.kind === 'idle') return previous
  const base = previous?.runId === frame.runId ? previous : undefined
  return {
    runId: frame.runId, position: frame.position, phase: frame.phase,
    materials: frame.materials ?? base?.materials ?? [],
    text: patched(base?.text ?? '', frame.text), thinking: patched(base?.thinking ?? '', frame.thinking),
    startedAt: now - frame.elapsedMs, activeAt: now - frame.idleMs,
  }
}

/**
 * @param watch - Host 订阅，首帧带有当前全文。
 * @returns 可订阅的过程，以及持续到取消为止的读取。断开后自动重新订阅。
 */
export function createLiveWriting(watch: (signal: AbortSignal) => AsyncIterable<WritingFrame>): LiveWritingSource & {
  readonly follow: (signal: AbortSignal) => Promise<void>
} {
  let current: LiveWriting | undefined
  const listeners = new Set<() => void>()
  return {
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot: () => current,
    follow: async signal => {
      for (let failures = 0; !signal.aborted; failures++) {
        try {
          for await (const frame of watch(signal)) {
            failures = 0
            const next = applyWritingFrame(current, frame, Date.now())
            if (next === current) continue
            current = next
            for (const listener of listeners) listener()
          }
        } catch (error) {
          // 断线由作品订阅提示，这里只需恢复。作品已删除时不再重试。
          if (extractPlaybookErrorCode(error) === 'HUA_PLY_NOT_FOUND') return
        }
        await pause(Math.min(RETRY_MS * 2 ** failures, MAX_RETRY_MS), signal)
      }
    },
  }
}

function pause(delay: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, delay)
    signal.addEventListener('abort', done, { once: true })
  })
}

/**
 * @param actions - Host 操作。
 * @param scriptId - 打开的作品，切换后只订阅新的作品。
 * @returns 该作品的写作过程。
 */
export function useLiveWritingSource(actions: PlaybooksActions, scriptId: ScriptId): LiveWritingSource {
  const source = useMemo(() => createLiveWriting(signal =>
    actions.watchWriting?.(scriptId, signal) ?? idle(signal)), [actions, scriptId])
  useEffect(() => {
    const controller = new AbortController()
    void source.follow(controller.signal)
    return () => { controller.abort() }
  }, [source])
  return source
}

async function* idle(signal: AbortSignal): AsyncGenerator<WritingFrame> {
  yield { kind: 'idle' }
  await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
}

/**
 * @param source - 作品的写作过程。
 * @param runId - 要显示的运行。
 * @returns 该运行的过程，尚未收到时为 undefined。
 */
export function useLiveWriting(source: LiveWritingSource, runId: RunId | undefined): LiveWriting | undefined {
  const read = useCallback(() => {
    const live = source.getSnapshot()
    return live?.runId === runId ? live : undefined
  }, [source, runId])
  return useSyncExternalStore(source.subscribe, read)
}

/** @returns 渲染时的本机时刻，至少每秒更新一次。 */
export function useNow(): number {
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => { tick(count => count + 1) }, 1000)
    return () => { clearInterval(timer) }
  }, [])
  return Date.now()
}

/**
 * @param run - 作品的活动运行。
 * @returns 模型正在写。待确认、采用中和结果不明的运行不算。
 */
export function isWriting(run: RunView | null | undefined): run is RunView & { readonly state: 'queued' | 'running' } {
  return run?.state === 'queued' || run?.state === 'running'
}
