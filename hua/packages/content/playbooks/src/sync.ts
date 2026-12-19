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

const DEFAULT_MAX_RECONNECT_DELAY_MS = 30_000
const NON_RECOVERABLE_RECONNECT_CODES = new Set<string>([
  'HUA_PLY_NOT_FOUND',
  'HUA_PLY_INVALID_POSITION',
  'gateway/arguments-invalid',
  'gateway/cancelled',
])

function readErrorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  return typeof error.code === 'string' ? error.code : undefined
}

function isRecoverableReconnectError(error: unknown): boolean {
  const code = readErrorCode(error)
  return code === undefined || !NON_RECOVERABLE_RECONNECT_CODES.has(code)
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
  /** 断线后自动重订初始延迟毫秒数；省略或传 null 时仅由调用方显式调用 reconnect()。 */
  readonly reconnectDelayMs?: number | null
  /** 自动重订遇到可恢复建连失败时的最大退避毫秒数；默认不低于 reconnectDelayMs 且上限 30000ms。 */
  readonly reconnectMaxDelayMs?: number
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
  private readonly reconnectMaxDelayMs: number

  private scriptId: ScriptId
  private focus: Position | undefined
  private currentView: ScriptView | undefined
  private epoch: string | undefined
  private sequence: number | undefined
  private replayFloor: number | undefined

  private disposed = false
  private focusToken = 0
  private scriptToken = 0
  private requestCounter = 0
  private appliedRequest = 0
  private watchGeneration = 0
  private watchAbort: AbortController | undefined
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined
  private reconnectAttempt = 0
  private refreshInFlight: Promise<ScriptView | undefined> | undefined
  private refreshQueued = false
  private pendingRevision = 0
  private pendingRunRefresh = false
  private lastReadError: Error | undefined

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
    this.reconnectMaxDelayMs = this.reconnectDelayMs === null
      ? DEFAULT_MAX_RECONNECT_DELAY_MS
      : Math.max(this.reconnectDelayMs, options.reconnectMaxDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS)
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
    const opened = await this.openWatch()
    if (!opened) throw new Error('PlaybookScriptSync stopped before initial read completed')
    const view = await this.refresh()
    if (!view) throw this.lastReadError ?? new Error('PlaybookScriptSync stopped before initial read completed')
    return view
  }

  /**
   * 切换焦点位置或作品；焦点切换保留当前作品订阅，作品切换重开订阅，均递增读取代次丢弃旧响应。
   * @param next - 新的作品标识或焦点位置。
   * @returns 新选择对应的作品视图（若在途被再次切换或释放则返回 undefined）。
   */
  async select(next: { readonly scriptId?: ScriptId; readonly focus?: Position }): Promise<ScriptView | undefined> {
    if (this.disposed) return undefined
    const focusToken = ++this.focusToken
    this.appliedRequest = 0
    this.refreshQueued = false
    this.pendingRunRefresh = false
    if (next.scriptId !== undefined && next.scriptId !== this.scriptId) {
      this.scriptToken++
      this.clearReconnectTimer()
      this.reconnectAttempt = 0
      this.scriptId = next.scriptId
      this.currentView = undefined
      this.pendingRevision = 0
      this.epoch = undefined
      this.sequence = undefined
      this.replayFloor = undefined
      this.focus = next.focus
      const opened = await this.openWatch()
      if (!opened || focusToken !== this.focusToken) return undefined
    } else {
      this.focus = next.focus
    }
    return this.startRead()
  }

  /**
   * 主动断线重订，携带上次游标、代际与已知修订号；重订成功后主动回查当前作品以补齐同修订运行状态变化。
   * @returns 新订阅流建立且回查完成后解析。
   */
  async reconnect(): Promise<void> {
    if (this.disposed) return
    const scriptToken = this.scriptToken
    this.clearReconnectTimer()
    this.reconnectAttempt = 0
    await this.runReconnect(scriptToken)
  }

  private async runReconnect(scriptToken: number): Promise<void> {
    const opened = await this.openWatch()
    if (!opened || scriptToken !== this.scriptToken) return
    await this.startRead()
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
    const startRevision = this.currentView?.revision
    const observedPendingRevision = this.pendingRevision
    let readFailed = false
    let appliedView: ScriptView | undefined
    const task = this.runRead().then(result => {
      readFailed = result.failed
      appliedView = result.view
      return result.view
    }).finally(() => {
      if (this.refreshInFlight === task) {
        this.refreshInFlight = undefined
        if (this.disposed) return
        if (readFailed) {
          this.refreshQueued = false
          return
        }
        const queued = this.refreshQueued
        this.refreshQueued = false
        if (queued || this.needsCatchupAfterRead(appliedView, startRevision, observedPendingRevision)) {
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
    this.focusToken++
    this.scriptToken++
    this.clearReconnectTimer()
    this.watchAbort?.abort()
    this.watchAbort = undefined
  }

  private needsCatchupAfterRead(
    appliedView: ScriptView | undefined,
    startRevision: number | undefined,
    observedPendingRevision: number,
  ): boolean {
    if (this.pendingRunRefresh) return true
    if (appliedView === undefined || this.currentView === undefined) return false
    if (this.pendingRevision <= this.currentView.revision) return false
    const pendingAdvanced = this.pendingRevision > observedPendingRevision
    const revisionAdvanced = startRevision === undefined || appliedView.revision > startRevision
    return pendingAdvanced || revisionAdvanced
  }

  private async runRead(): Promise<{ readonly failed: boolean; readonly view: ScriptView | undefined }> {
    this.lastReadError = undefined
    const focusToken = this.focusToken
    const requestToken = ++this.requestCounter
    const targetId = this.scriptId
    const targetFocus = this.focus
    this.pendingRunRefresh = false
    let view: ScriptView
    try {
      view = await this.transport.read(targetId, targetFocus)
    } catch (error) {
      this.lastReadError = error instanceof Error ? error : new Error(String(error))
      if (!this.disposed && focusToken === this.focusToken) {
        this.onError?.(error)
      }
      return { failed: true, view: undefined }
    }
    if (this.disposed || focusToken !== this.focusToken || targetId !== this.scriptId) {
      return { failed: false, view: undefined }
    }
    if (requestToken < this.appliedRequest) {
      return { failed: false, view: undefined }
    }
    if (this.currentView !== undefined && this.currentView.id === view.id && view.revision < this.currentView.revision) {
      return { failed: false, view: undefined }
    }
    this.appliedRequest = requestToken
    this.lastReadError = undefined
    this.currentView = view
    if (view.revision >= this.pendingRevision) this.pendingRevision = view.revision
    this.onView(view)
    return { failed: false, view }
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

  private async openWatch(): Promise<boolean> {
    this.watchAbort?.abort()
    const controller = new AbortController()
    this.watchAbort = controller
    const generation = ++this.watchGeneration
    const scriptToken = this.scriptToken
    const request = this.buildWatchRequest()
    const iterable = await this.transport.watch(request, controller.signal)
    if (this.disposed || generation !== this.watchGeneration || scriptToken !== this.scriptToken || controller.signal.aborted) {
      return false
    }
    void this.consumeWatch(iterable, generation, scriptToken, controller.signal)
    return true
  }

  private async consumeWatch(
    iterable: AsyncIterable<PlaybookWatchFrame>,
    generation: number,
    scriptToken: number,
    signal: AbortSignal,
  ): Promise<void> {
    let endedUnexpectedly = false
    try {
      for await (const frame of iterable) {
        if (this.disposed || generation !== this.watchGeneration || scriptToken !== this.scriptToken || signal.aborted) {
          return
        }
        this.handleFrame(frame)
      }
      endedUnexpectedly = !this.disposed && generation === this.watchGeneration && scriptToken === this.scriptToken && !signal.aborted
    } catch (error) {
      if (!this.disposed && generation === this.watchGeneration && scriptToken === this.scriptToken && !signal.aborted) {
        endedUnexpectedly = isRecoverableReconnectError(error)
        this.onError?.(error)
      }
    }
    if (endedUnexpectedly && this.reconnectDelayMs !== null) {
      this.scheduleReconnect()
    }
  }

  private handleFrame(frame: PlaybookWatchFrame): void {
    this.reconnectAttempt = 0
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
      if (frame.reason === 'cursor_expired' || frame.reason === 'epoch_changed') {
        // 缓冲淘汰或代际切换可能遗漏同修订的运行状态事件，即使修订未变也回查当前作品。
        this.pendingRunRefresh = true
        void this.refresh()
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
    const attempt = this.reconnectAttempt
    const delay = attempt === 0
      ? this.reconnectDelayMs
      : Math.min(this.reconnectMaxDelayMs, Math.max(1, this.reconnectDelayMs) * 2 ** attempt)
    const scriptToken = this.scriptToken
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      if (this.disposed || scriptToken !== this.scriptToken) return
      this.reconnectAttempt = attempt + 1
      const attemptGeneration = this.watchGeneration + 1
      void this.runReconnect(scriptToken).catch((error: unknown) => {
        if (this.disposed || scriptToken !== this.scriptToken || this.watchGeneration !== attemptGeneration) return
        this.onError?.(error)
        if (isRecoverableReconnectError(error)) {
          this.scheduleReconnect()
        }
      })
    }, delay)
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
  }
}
