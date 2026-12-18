/** 客户端先订阅再查询、断线重订、遗漏事件按修订补读与旧响应防覆盖协调器。 */
import type { DocumentScope } from '@hua/documents'
import type {
  PlaybookWatchFrame, PlaybookWatchRequest, Position, ScriptId, ScriptView,
} from './types.ts'

/** 同步协调器依赖的最小读取与订阅传输接口。 */
export interface PlaybookSyncTransport {
  readonly read: (id: ScriptId, focus?: Position) => Promise<ScriptView> | ScriptView
  readonly watch: (
    request: PlaybookWatchRequest,
    signal: AbortSignal,
  ) => Promise<AsyncIterable<PlaybookWatchFrame>> | AsyncIterable<PlaybookWatchFrame>
}

/** 订阅流最近已消费的游标快照。 */
export interface PlaybookSyncCursor {
  readonly epoch?: string
  readonly sequence?: number
  readonly replayFloor?: number
}

/** PlaybookScriptSync 构造选项。 */
export interface PlaybookScriptSyncOptions {
  readonly transport: PlaybookSyncTransport
  readonly scope?: DocumentScope
  readonly scriptId: ScriptId
  readonly focus?: Position
  readonly onView: (view: ScriptView) => void
  readonly onFrame?: (frame: PlaybookWatchFrame) => void
  readonly onError?: (error: unknown) => void
  /** 断线后自动重订延迟毫秒数；省略或传 null 时仅由调用方显式调用 reconnect()。 */
  readonly reconnectDelayMs?: number | null
}

/**
 * 协调单部作品的失效流订阅与权威视图读取：
 * 1. 先建立订阅再执行首次读取，避免建连窗口丢失事件；
 * 2. 断线重订携带上次游标、代际与已知修订号；
 * 3. 遇到 reset、修订号跳跃、运行状态事件或显式刷新时合并补读；
 * 4. 用单调选择代次与修订号阻止乱序旧响应覆盖新选择或新修订。
 */
export class PlaybookScriptSync {
  private readonly transport: PlaybookSyncTransport
  private readonly scope: DocumentScope | undefined
  private readonly onView: (view: ScriptView) => void
  private readonly onFrame: ((frame: PlaybookWatchFrame) => void) | undefined
  private readonly onError: ((error: unknown) => void) | undefined
  private readonly reconnectDelayMs: number | null

  private scriptId: ScriptId
  private focus: Position | undefined
  private currentView: ScriptView | undefined
  private epoch: string | undefined
  private sequence: number | undefined
  private replayFloor: number | undefined

  private disposed = false
  private selectionToken = 0
  private requestCounter = 0
  private appliedRequest = 0
  private watchGeneration = 0
  private watchAbort: AbortController | undefined
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private refreshInFlight: Promise<ScriptView | undefined> | undefined
  private refreshQueued = false
  private pendingRevision = 0
  private pendingRunRefresh = false

  /**
   * @param options - 传输适配、初始目标与回调。
   */
  constructor(options: PlaybookScriptSyncOptions) {
    this.transport = options.transport
    this.scope = options.scope
    this.scriptId = options.scriptId
    this.focus = options.focus
    this.onView = options.onView
    this.onFrame = options.onFrame
    this.onError = options.onError
    this.reconnectDelayMs = options.reconnectDelayMs ?? null
  }

  /** 当前已应用的最新作品视图。 */
  get view(): ScriptView | undefined {
    return this.currentView
  }

  /** 最近一次消费帧后记录的流游标。 */
  get cursor(): PlaybookSyncCursor {
    return {
      ...(this.epoch !== undefined ? { epoch: this.epoch } : {}),
      ...(this.sequence !== undefined ? { sequence: this.sequence } : {}),
      ...(this.replayFloor !== undefined ? { replayFloor: this.replayFloor } : {}),
    }
  }

  /**
   * 按“先订阅再查询”的顺序启动同步。
   * @returns 首次读取得到的作品视图。
   */
  async start(): Promise<ScriptView> {
    if (this.disposed) throw new Error('PlaybookScriptSync has been disposed')
    await this.openWatch()
    const view = await this.refresh()
    if (!view) throw new Error('PlaybookScriptSync stopped before initial read completed')
    return view
  }

  /**
   * 切换焦点位置或作品；递增选择代次以丢弃旧选择的在途响应。
   * @param next - 新的作品标识或焦点位置。
   * @returns 新选择对应的作品视图（若在途被再次切换或释放则返回 undefined）。
   */
  async select(next: { readonly scriptId?: ScriptId; readonly focus?: Position }): Promise<ScriptView | undefined> {
    if (this.disposed) return undefined
    this.selectionToken++
    this.appliedRequest = 0
    this.pendingRevision = 0
    this.pendingRunRefresh = false
    if (next.scriptId !== undefined && next.scriptId !== this.scriptId) {
      this.scriptId = next.scriptId
      this.currentView = undefined
      this.epoch = undefined
      this.sequence = undefined
      this.replayFloor = undefined
      this.focus = next.focus
      await this.openWatch()
    } else {
      this.focus = next.focus
    }
    return this.startRead()
  }

  /**
   * 主动断线重订，携带上次游标、代际与已知修订号以续传或触发按修订补读。
   * @returns 新订阅流建立完成后解析。
   */
  async reconnect(): Promise<void> {
    if (this.disposed) return
    this.clearReconnectTimer()
    await this.openWatch()
  }

  /**
   * 执行一次按修订防回退的补读（适用于重连、回到前台、DOC 保存或失效帧触发）。
   * @returns 被接受的最新视图；若响应过时或实例已释放则返回 undefined。
   */
  refresh(): Promise<ScriptView | undefined> {
    if (this.disposed) return Promise.resolve(undefined)
    if (this.refreshInFlight) {
      this.refreshQueued = true
      return this.refreshInFlight
    }
    return this.startRead()
  }

  private startRead(): Promise<ScriptView | undefined> {
    const task = this.runRead().finally(() => {
      if (this.refreshInFlight === task) {
        this.refreshInFlight = undefined
        if (!this.disposed && (this.refreshQueued || this.needsCatchupAfterRead())) {
          this.refreshQueued = false
          void this.refresh()
        }
      }
    })
    this.refreshInFlight = task
    return task
  }

  /** 停止订阅流、取消重连定时器并阻止后续迟到响应覆盖状态。 */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.selectionToken++
    this.clearReconnectTimer()
    this.watchAbort?.abort()
    this.watchAbort = undefined
  }

  private needsCatchupAfterRead(): boolean {
    if (this.pendingRunRefresh) return true
    if (this.currentView !== undefined && this.pendingRevision > this.currentView.revision) return true
    return false
  }

  private async runRead(): Promise<ScriptView | undefined> {
    const selection = this.selectionToken
    const requestToken = ++this.requestCounter
    const targetId = this.scriptId
    const targetFocus = this.focus
    this.pendingRunRefresh = false
    let view: ScriptView
    try {
      view = await this.transport.read(targetId, targetFocus)
    } catch (error) {
      if (!this.disposed && selection === this.selectionToken) {
        this.onError?.(error)
      }
      return undefined
    }
    if (this.disposed || selection !== this.selectionToken || targetId !== this.scriptId) {
      return undefined
    }
    if (requestToken < this.appliedRequest) {
      return undefined
    }
    if (this.currentView !== undefined && this.currentView.id === view.id && view.revision < this.currentView.revision) {
      return undefined
    }
    this.appliedRequest = requestToken
    this.currentView = view
    if (view.revision >= this.pendingRevision) this.pendingRevision = view.revision
    this.onView(view)
    return view
  }

  private buildWatchRequest(): PlaybookWatchRequest {
    return {
      ...(this.scope ? { scope: this.scope } : {}),
      scriptId: this.scriptId,
      ...(this.sequence !== undefined ? { sinceSequence: this.sequence } : {}),
      ...(this.epoch !== undefined ? { epoch: this.epoch } : {}),
      ...(this.replayFloor !== undefined ? { replayFloor: this.replayFloor } : {}),
      ...(this.currentView !== undefined
        ? { knownRevisions: [{ scriptId: this.scriptId, revision: this.currentView.revision }] }
        : {}),
    }
  }

  private async openWatch(): Promise<void> {
    this.watchAbort?.abort()
    const controller = new AbortController()
    this.watchAbort = controller
    const generation = ++this.watchGeneration
    const selection = this.selectionToken
    const request = this.buildWatchRequest()
    const iterable = await this.transport.watch(request, controller.signal)
    if (this.disposed || generation !== this.watchGeneration || controller.signal.aborted) {
      return
    }
    void this.consumeWatch(iterable, generation, selection, controller.signal)
  }

  private async consumeWatch(
    iterable: AsyncIterable<PlaybookWatchFrame>,
    generation: number,
    selection: number,
    signal: AbortSignal,
  ): Promise<void> {
    let endedUnexpectedly = false
    try {
      for await (const frame of iterable) {
        if (this.disposed || generation !== this.watchGeneration || selection !== this.selectionToken || signal.aborted) {
          return
        }
        this.handleFrame(frame)
      }
      endedUnexpectedly = !this.disposed && generation === this.watchGeneration && !signal.aborted
    } catch (error) {
      if (!this.disposed && generation === this.watchGeneration && !signal.aborted) {
        endedUnexpectedly = true
        this.onError?.(error)
      }
    }
    if (endedUnexpectedly && this.reconnectDelayMs !== null) {
      this.scheduleReconnect()
    }
  }

  private handleFrame(frame: PlaybookWatchFrame): void {
    this.epoch = frame.epoch
    this.sequence = frame.sequence
    if (frame.kind === 'reset') this.replayFloor = frame.replayFloor
    this.onFrame?.(frame)

    if (frame.kind === 'reset') {
      const targetMarker = frame.staleScripts.find(item => item.scriptId === this.scriptId)
      if (targetMarker !== undefined && targetMarker.revision > this.pendingRevision) {
        this.pendingRevision = targetMarker.revision
      }
      if (frame.reason === 'initial') {
        if (this.currentView !== undefined && targetMarker !== undefined && targetMarker.revision !== this.currentView.revision) {
          void this.refresh()
        }
        return
      }
      if (this.currentView === undefined || targetMarker === undefined || targetMarker.revision !== this.currentView.revision) {
        void this.refresh()
      }
      return
    }

    if (frame.kind === 'changed') {
      if (frame.event.scriptId !== this.scriptId) return
      const revision = frame.event.revision
      if (revision !== undefined && revision > this.pendingRevision) this.pendingRevision = revision
      if (this.currentView === undefined || revision === undefined || revision > this.currentView.revision) {
        void this.refresh()
      }
      return
    }

    if (frame.kind === 'checkpoint') {
      if (frame.event.scriptId !== this.scriptId) return
      if (frame.event.revision > this.pendingRevision) this.pendingRevision = frame.event.revision
      if (this.currentView === undefined || frame.event.revision > this.currentView.revision) {
        void this.refresh()
      }
      return
    }

    if (frame.event.scriptId === this.scriptId) {
      this.pendingRunRefresh = true
      void this.refresh()
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== undefined || this.reconnectDelayMs === null) return
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      void this.reconnect().catch((error: unknown) => {
        if (!this.disposed) this.onError?.(error)
      })
    }, this.reconnectDelayMs)
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
  }
}
