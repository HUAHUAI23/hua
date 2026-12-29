/**
 * 正在写的正文、思考与进度，只保存在 Host 内存，供工作区边写边读。
 * 逐段推送、合并发送和「客户端按顺序只收到每个字一次」移植自 mina 的 `services/script-live-text.ts`。
 * hua 只有一个 Host 进程，由订阅直接读取最新正文，不需要 mina 跨副本补包的整段重发。
 */
import type { ChainPreviewEvent } from '@hua/chains'
import type { Material, Position, RunId, RunProgress, ScriptId, TextPatch, WritingFrame, WritingPhase } from './types.ts'

/** 向界面合并发送的间隔。 */
const FRAME_INTERVAL_MS = 100
/** 写作中把已写正文存入运行记录的间隔，进程异常退出时最多丢失这段时间的内容。 */
const SAVE_INTERVAL_MS = 5000

interface LiveRun {
  readonly id: RunId
  readonly scriptId: ScriptId
  readonly position: Position
  readonly materials: readonly Material[]
}

interface LiveWriting extends LiveRun {
  readonly startedAt: number
  /** 接着写时的开头，每次重写正文都从它开始。 */
  readonly opening: string
  phase: WritingPhase
  activeAt: number
  savedAt: number
  text: string
  /** 正文从头重来的次数，订阅据此整段重发。 */
  restarts: number
  /** 收到下一次尝试的首段正文前，保留上一次的正文。 */
  restarting: boolean
  /** 上一次已完整收到、未通过检查的正文。 */
  checked: string | undefined
  thinking: string
}

interface Sent {
  readonly runId: RunId
  readonly restarts: number
  readonly text: number
  readonly thinking: number
}

/** 每部作品最多一个活动运行，因此按作品记录。 */
export class LiveWritings {
  readonly #writings = new Map<ScriptId, LiveWriting>()
  readonly #listeners = new Map<ScriptId, Set<() => void>>()

  /**
   * @param save - 合并保存已写正文。失败只影响异常退出后的恢复，由调用方记录，不得抛错。
   */
  constructor(private readonly save: (id: RunId, text: string) => void) {}

  /**
   * @param run - 已登记的运行。
   * @param opening - 接着写时的开头，从头写时为空串。
   */
  open({ id, scriptId, position, materials }: LiveRun, opening: string): void {
    const now = Date.now()
    this.#writings.set(scriptId, {
      id, scriptId, position, materials, opening, phase: 'reading', startedAt: now, activeAt: now, savedAt: now,
      text: opening, restarts: 0, restarting: false, checked: undefined, thinking: '',
    })
    this.#notify(scriptId)
  }

  /**
   * @param run - 产生通知的运行。运行已结束时忽略迟到的通知。
   * @param event - 模型调用过程。
   */
  push(run: Pick<LiveRun, 'id' | 'scriptId'>, event: ChainPreviewEvent): void {
    const live = this.#find(run)
    if (!live) return
    live.activeAt = Date.now()
    const repairing = event.attempt > 1
    switch (event.kind) {
      case 'request':
        live.phase = repairing ? 'repairing' : 'waiting'
        live.restarting = repairing
        break
      case 'thinking':
        if (!repairing && live.phase === 'waiting') live.phase = 'thinking'
        live.thinking += event.delta
        break
      case 'text':
        if (live.restarting) {
          live.restarting = false
          live.restarts++
          live.text = live.opening
        }
        live.phase = repairing ? 'repairing' : 'writing'
        live.text += event.delta
        if (live.activeAt - live.savedAt >= SAVE_INTERVAL_MS) {
          live.savedAt = live.activeAt
          this.save(live.id, writtenText(live))
        }
        break
      case 'received':
        live.phase = 'checking'
        live.checked = live.text
        break
    }
    this.#notify(live.scriptId)
  }

  /**
   * @param run - 任一运行。
   * @returns 已写出的正文，不在写或还没有正文时为 undefined。
   */
  text(run: Pick<LiveRun, 'id' | 'scriptId'>): string | undefined {
    const live = this.#find(run)
    return live && writtenText(live) || undefined
  }

  /**
   * @param run - 任一运行。
   * @returns 此刻的进度，不在写时为 undefined。
   */
  progress(run: Pick<LiveRun, 'id' | 'scriptId'>): RunProgress | undefined {
    const live = this.#find(run)
    return live && { phase: live.phase, characters: live.text.length }
  }

  /** @param run - 已写好或停下的运行。 */
  close(run: Pick<LiveRun, 'id' | 'scriptId'>): void {
    if (!this.#find(run)) return
    this.#writings.delete(run.scriptId)
    this.#notify(run.scriptId)
  }

  /**
   * 首帧为当前全文，之后只发送新增部分。消费者来不及读取时合并为一帧。
   * @param scriptId - 已授权的作品。
   * @param signal - 取消订阅。
   * @returns 该作品先后各次写作的过程。
   */
  async *watch(scriptId: ScriptId, signal: AbortSignal): AsyncGenerator<WritingFrame> {
    let wake = Promise.withResolvers<undefined>()
    const notify = () => { wake.resolve(undefined) }
    const listeners = this.#listeners.get(scriptId) ?? new Set()
    this.#listeners.set(scriptId, listeners)
    listeners.add(notify)
    signal.addEventListener('abort', notify, { once: true })
    let sent: Sent | undefined
    let started = false
    try {
      while (!signal.aborted) {
        wake = Promise.withResolvers<undefined>()
        const live = this.#writings.get(scriptId)
        if (live) {
          const frame = nextFrame(live, sent)
          sent = { runId: live.id, restarts: live.restarts, text: live.text.length, thinking: live.thinking.length }
          yield frame
        } else if (sent || !started) {
          sent = undefined
          yield { kind: 'idle' }
        }
        started = true
        await wake.promise
        await new Promise(resolve => { setTimeout(resolve, FRAME_INTERVAL_MS) })
      }
    } finally {
      signal.removeEventListener('abort', notify)
      listeners.delete(notify)
      if (!listeners.size && this.#listeners.get(scriptId) === listeners) this.#listeners.delete(scriptId)
    }
  }

  #find({ id, scriptId }: Pick<LiveRun, 'id' | 'scriptId'>): LiveWriting | undefined {
    const live = this.#writings.get(scriptId)
    return live?.id === id ? live : undefined
  }

  #notify(scriptId: ScriptId): void {
    for (const listener of this.#listeners.get(scriptId) ?? []) listener()
  }
}

/** 修正途中停下时，上一次的完整正文比刚开头的修正稿更有用。 */
function writtenText({ phase, checked, text }: LiveWriting): string {
  return phase === 'repairing' && checked !== undefined ? checked : text
}

function patch(text: string, sent: number): TextPatch {
  return { offset: sent, append: text.slice(sent) }
}

function nextFrame(live: LiveWriting, sent: Sent | undefined): WritingFrame {
  const previous = sent?.runId === live.id ? sent : undefined
  const now = Date.now()
  return {
    kind: 'writing', runId: live.id, position: live.position, phase: live.phase,
    elapsedMs: now - live.startedAt, idleMs: now - live.activeAt,
    text: patch(live.text, previous?.restarts === live.restarts ? previous.text : 0),
    thinking: patch(live.thinking, previous?.thinking ?? 0),
    ...(!previous && { materials: live.materials }),
  }
}
