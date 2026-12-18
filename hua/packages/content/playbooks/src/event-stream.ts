/**
 * 单在途、背压合并与游标重置的剧本事件流泵。
 * 移植并精简自 `reference/mina/apps/api/src/modules/screenwriting/script-event-stream.ts`，
 * 移除服务端正文拼接和观察通道，仅保留失效通知的分页回放、合并、重置和空闲探测。
 */

/** 带顺序游标与可选重置边界的失效流帧。 */
export interface PlaybookStreamItem {
  readonly kind: string
  readonly sequence: number
  readonly epoch?: string
  readonly replayFloor?: number
}

/** 空闲探测用的轻量流基线与作品修订快照。 */
export interface PlaybookEventCursorProbe {
  readonly stream?: {
    readonly epoch: string
    readonly lastSequence: number
    readonly replayFloor: number
  }
  readonly revision?: number
}

/** 驱动单在途事件流泵的读写与背压回调。 */
export interface PlaybookEventStreamOptions<T extends PlaybookStreamItem> {
  readonly sinceSequence: number
  readonly streamEpoch?: string
  readonly replayFloor?: number
  readonly pageSize?: number
  readonly coalesceMs?: number
  readonly read: (after: number, limit: number, epoch?: string, floor?: number) => readonly T[] | Promise<readonly T[]>
  readonly project: (event: T) => T | Promise<T>
  readonly ready: () => boolean | Promise<boolean>
  readonly send: (event: T) => void
  readonly fail: (error: unknown) => void
}

const DEFAULT_PAGE_SIZE = 50
const DEFAULT_COALESCE_MS = 50

/**
 * 保证同一时间至多一页回放在途，高并发通知折叠为脏标记，并在重连、淘汰或代际切换时按 reset 帧重置游标。
 */
export class PlaybookEventStream<T extends PlaybookStreamItem> {
  #closed = false
  #dirty = false
  #pending: Promise<void> | undefined
  #sequence: number
  #epoch: string | undefined
  #floor: number
  #probed = false
  #revision: number | undefined
  #timer: ReturnType<typeof setTimeout> | undefined

  /**
   * @param options - 初始游标、分页读取、投影、背压和关闭通知回调。
   */
  constructor(private readonly options: PlaybookEventStreamOptions<T>) {
    this.#sequence = options.sinceSequence
    this.#epoch = options.streamEpoch
    this.#floor = options.replayFloor ?? 0
  }

  /**
   * 收到新提交的顺序号时折叠为待读状态。
   * @param sequence - 新提交事件的单调顺序号。
   */
  notify(sequence: number): void {
    if (this.#closed || sequence <= this.#sequence) return
    this.#dirty = true
    this.#schedule()
  }

  /**
   * 空闲兜底探测：首次仅学习基线；后续仅在代际、游标、缓冲下界或作品修订变化时触发补读。
   * @param cursor - 当前作用域的轻量基线；域失效或无权访问时传 undefined。
   */
  probe(cursor: PlaybookEventCursorProbe | undefined): void {
    if (this.#closed || !cursor) return
    const baseline = !this.#probed
    this.#probed = true
    if (cursor.revision !== this.#revision) {
      this.#revision = cursor.revision
      if (!baseline) this.#dirty = true
    }
    const stream = cursor.stream
    if (stream) {
      // 未经历过 reset 的订阅先学习当前代际，确保后续代际轮转时携带旧代际换回 reset 帧。
      if (this.#epoch === undefined) this.#epoch = stream.epoch
      else if (!baseline && this.#epoch !== stream.epoch) this.#dirty = true
      if (!baseline && (stream.lastSequence !== this.#sequence || stream.replayFloor !== this.#floor)) {
        this.#dirty = true
      }
    }
    if (this.#dirty) this.#schedule()
  }

  /**
   * 立即唤醒一次分页读取，已有在途读取时复用同一个 Promise。
   * @returns 当前在途或新启动读取循环的完成 Promise。
   */
  wake(): Promise<void> {
    if (this.#closed) return Promise.resolve()
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer)
      this.#timer = undefined
    }
    this.#dirty = true
    return this.#start()
  }

  /**
   * 关闭流并等待当前在途投影结束，阻止关闭后再投递迟到帧。
   * @returns 清理完成 Promise。
   */
  close(): Promise<void> {
    this.#closed = true
    this.#dirty = false
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer)
      this.#timer = undefined
    }
    return this.#pending ?? Promise.resolve()
  }

  #schedule(): void {
    if (this.#pending || this.#timer !== undefined) return
    const delay = this.options.coalesceMs ?? DEFAULT_COALESCE_MS
    this.#timer = setTimeout(() => {
      this.#timer = undefined
      void this.#start()
    }, delay)
  }

  #start(): Promise<void> {
    if (this.#pending) return this.#pending
    this.#pending = this.#pump().catch((error: unknown) => {
      this.#closed = true
      this.#dirty = false
      if (this.#timer !== undefined) {
        clearTimeout(this.#timer)
        this.#timer = undefined
      }
      this.options.fail(error)
    }).finally(() => {
      this.#pending = undefined
      // 通知可能落在空读取返回之后、finally 清理之前，需立即补跑一轮避免丢事件。
      if (this.#dirty && !this.#closed) void this.#start()
    })
    return this.#pending
  }

  #isClosed(): boolean {
    return this.#closed
  }

  async #pump(): Promise<void> {
    const limit = this.options.pageSize ?? DEFAULT_PAGE_SIZE
    while (this.#dirty && !this.#isClosed()) {
      if (!await this.options.ready() || this.#isClosed()) {
        this.#dirty = false
        return
      }
      this.#dirty = false
      const page = await this.options.read(this.#sequence, limit, this.#epoch, this.#floor)
      if (this.#isClosed()) return
      for (const event of page) {
        if (event.kind !== 'reset' && event.sequence <= this.#sequence) {
          throw new Error('Playbook event cursor did not advance.')
        }
        if (!await this.options.ready() || this.#isClosed()) {
          this.#dirty = false
          return
        }
        const projected = await this.options.project(event)
        if (this.#isClosed()) return
        this.options.send(projected)
        this.#sequence = event.sequence
        if (event.kind === 'reset') {
          if (typeof event.epoch === 'string') this.#epoch = event.epoch
          if (typeof event.replayFloor === 'number') this.#floor = event.replayFloor
        }
      }
      if (page.length >= limit) this.#dirty = true
    }
  }
}
