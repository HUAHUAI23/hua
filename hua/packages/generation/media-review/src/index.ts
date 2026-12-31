/** Host 备案服务。任务只在自己的输入范围内共享空间中的素材副本。 */
import { setTimeout as delay } from 'node:timers/promises'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { ConnectionIdSchema } from '@hua/contracts'
import { Service, type Context } from '@deepseek-ai/cordis'
import { pluginNameKey, registrationModule, type ConnectionRecord } from '@hua/connections'
import type { SqliteSession } from '@hua/db'
import type { MediaInput } from '@hua/generation'
import type { ConnectionId, GenTaskId, MediaObjectId } from '@hua/ids'
import { createHttpTransport } from '@hua/provider-callers'
import { checkMedium, ReviewError, safeFailure, type MediaRelay, type ReviewAdapter, type ReviewOperation, type ReviewRelay } from './adapter.ts'
import { Bindings, reviewsVendor, untilAbort, type Binding, type ReviewHost } from './bindings.ts'
import { deletionRefusal, Records, type ReviewRecord } from './records.ts'
import { Config, publicUrl, Scheduler, type Upload } from './scheduler.ts'
import type { RelayCheck, RelayFailure, RelayInput, RelaySettings } from './settings.ts'
import { MEDIA_REVIEW_MIGRATIONS } from './schema.ts'

export { S3Client } from './s3.ts'
export { Config, MEDIA_REVIEW_MIGRATIONS, ReviewError }
export type { ReviewHost, RelayCheck, RelayInput, RelaySettings }
export { relayReviewUrl } from '@hua/connections'
export type { Inspection, MediaRelay, ReviewAdapter, ReviewConnection, ReviewContext, ReviewFailure, ReviewOperation, ReviewRelay, ReviewUpload } from './adapter.ts'

function supportsInputs(adapter: ReviewAdapter, model: string, requiresImage: boolean) {
  return adapter.supports.includes(model) && (!requiresImage || adapter.reviews.includes('image'))
}

/** 安全的连接设置视图，停用后仍可读取已保存的普通字段。 */
export interface ReviewSettings {
  adapters: (Pick<ReviewAdapter, 'id' | 'name' | 'helpUrl' | 'instructions' | 'settings' | 'source' | 'supports' | 'reviews' | 'limits' | 'credential'> & { dedicated?: MediaRelay['storage'] })[]
  storage?: RelaySettings
  storageFailure?: RelayFailure
  shared?: boolean
  adapterId?: string
  values?: Record<string, string>
  failure?: string | null
  available?: boolean
  canRecheck?: boolean
}

/** 支持素材备案的插件厂商。 */
export interface ReviewedVendor {
  readonly module: string
  readonly id: string
}

/** 本机管理视图。厂商引用、凭据和中转地址不离开服务。 */
export interface ReviewSummary {
  id: string
  mediaId: MediaObjectId
  provider: string
  accounts: { name: string; id: ConnectionId }[]
  state: ReviewRecord['state']
  failure: ReviewRecord['failure']
  tasks: GenTaskId[]
  cleanupAt: number | null
  canRetry: boolean
  canDelete: boolean
  deletionRefusal: 'auth_failed' | 'permission_denied' | null
  cleanupPaused: boolean
  remoteDeletion: boolean
}

/** 仅在持有任务占用期间有效。每次选线和发送前须再次检查。 */
export interface PreparedReview {
  readonly signal: AbortSignal
  readonly references: ReadonlyMap<MediaObjectId, string>
  readonly allows: (connection: ConnectionRecord) => boolean
}

/** 发起备案前，任务服务已核实媒体归属和授权范围。 */
export interface ReviewRequest {
  taskId: GenTaskId
  model: string
  media: readonly MediaInput[]
  onProgress?: (ready: number, total: number) => void
  /** 等待适配器或视频渠道重新注册，恢复后即使就绪数不变也再次报告进度。 */
  onPause?: () => void
  candidates: () => readonly ConnectionRecord[]
  signal: AbortSignal
}

type RelayRequest = Pick<ReviewRequest, 'taskId' | 'model' | 'candidates' | 'signal' | 'onPause'>

/** 仅供选定连接的一次生成尝试使用。删除不依赖已被取消的提交信号。 */
export interface VideoRelay {
  current(): boolean
  put(key: string, mediaId: MediaObjectId, signal: AbortSignal): Promise<string>
  remove(key: string): Promise<void>
}

/** gen-tasks 依赖的唯一备案端口。 */
export interface TaskMediaReview {
  /** 服务卸载时中止，未提交的任务应保留占用并等待服务恢复。 */
  readonly lifetime: AbortSignal
  waitForVideoRelay(request: RelayRequest): Promise<void>
  videoRelay(connection: ConnectionRecord, model: string): VideoRelay | undefined
  removeVideoRelay(key: string): Promise<void>
  routes(taskId: GenTaskId, connections: readonly ConnectionRecord[]): ConnectionRecord[]
  prepare(request: ReviewRequest): Promise<PreparedReview>
  release(db: SqliteSession, taskId: GenTaskId): void
}

/** 按连接配置备案。模型请求不会拿到适配器设置或中转地址。 */
export class MediaReviewService implements TaskMediaReview {
  readonly #bindings: Bindings
  readonly #records: Records
  readonly #scheduler: Scheduler
  readonly #manualTimer: ReturnType<typeof setInterval>
  readonly #timer: ReturnType<typeof setInterval>
  readonly #lifetime = new AbortController()
  readonly lifetime: AbortSignal = this.#lifetime.signal
  #cleanup: Promise<void> | undefined
  readonly #waiting = new Set<() => void>()

  constructor(host: ReviewHost, config: Config = {}) {
    const options = Config.parse(config)
    this.#bindings = new Bindings(host, options.requestTimeoutMs, this.lifetime)
    this.#records = new Records(host.database)
    this.#scheduler = new Scheduler(this.#bindings, this.#records, options)
    this.#timer = setInterval(() => {
      void this.cleanup().catch(() => {
        process.emitWarning('素材备案清理暂时失败，将在下个周期重试。', { code: 'HUA_MEDIA_REVIEW_CLEANUP' })
      })
    }, options.cleanupMs)
    this.#timer.unref()
    this.#manualTimer = setInterval(() => {
      void this.#advanceManual().catch(() => {
        if (this.lifetime.aborted) return
        process.emitWarning('手动备案暂未完成，将在下个周期重试。', { code: 'HUA_MEDIA_REVIEW_RETRY' })
      })
    }, options.pollMs)
    this.#manualTimer.unref()
  }

  /**
   * @param adapter 版本 1 的适配器。
   * @param relay 仅该适配器可用的中转，使用同一连接的设置。
   * @returns 停用函数，保留配置与任务占用。
   */
  register(adapter: ReviewAdapter, relay?: MediaRelay): () => void {
    this.#lifetime.signal.throwIfAborted()
    const remove = this.#bindings.register(adapter, relay)
    this.recheckWaiting()
    this.reviewedVendors()
    this.#bindings.host.changed?.()
    return () => {
      remove()
      this.#bindings.host.changed?.()
    }
  }

  /** @param relay 仅用于声明 url 的适配器。@returns 移除该中转的函数。 */
  registerRelay(relay: ReviewRelay): () => void {
    if (this.#bindings.fallback) throw new ReviewError('space_unavailable')
    this.#bindings.fallback = relay
    return () => {
      if (this.#bindings.fallback !== relay) return
      this.#bindings.fallback = undefined
    }
  }

  /** @param input 用户填写的中转目标与密钥。@returns 已检查的非密钥配置或失败类别。 */
  async configureRelay(input: RelayInput): Promise<RelayCheck> {
    const result = await this.#bindings.storage.configure(input, this.lifetime)
    if (result.ok) {
      this.recheckWaiting()
      this.#bindings.host.changed?.()
    }
    return result
  }

  /**
   * 列出支持素材备案的插件厂商，并记下启用厂商的结果；停用的厂商沿用记录，独立适配器仍适用时也列出。
   * @returns 厂商所在模块与 ID。
   */
  reviewedVendors(): readonly ReviewedVendor[] {
    const { database, connections } = this.#bindings.host
    const vendors = connections.vendorPlugins?.() ?? []
    if (!vendors.length) return []
    const video = connections.list('video')
    return database.transaction(db => vendors.flatMap(vendor => {
      const key = [vendor.module, vendor.id]
      let reviewed = reviewsVendor(this.#bindings.registrations.values(), vendor, video, connections.selector?.vendors.get(vendor.id)?.protocol)
      if (reviewed && vendor.active) db.run('INSERT OR IGNORE INTO media_review_vendors (module,vendor_id) VALUES (?,?)', key)
      else if (vendor.active) db.run('DELETE FROM media_review_vendors WHERE module=? AND vendor_id=?', key)
      else reviewed ||= !!db.get('SELECT 1 FROM media_review_vendors WHERE module=? AND vendor_id=?', key)
      return reviewed ? [{ module: vendor.module, id: vendor.id }] : []
    }))
  }

  /** @param previous 换密钥前的连接。仅复查绑定过该连接、沿用服务凭据的备案空间。 */
  recheckKey(previous: ConnectionRecord): Promise<void> {
    return this.#bindings.replaceKey(previous)
  }

  /** @param id 连接 ID。@returns 可用声明、非密钥值和检查结果。 */
  settings(id: ConnectionId): ReviewSettings { return this.#bindings.settings(id) }

  /**
   * @param id 待配置的连接。
   * @param adapterId 适用于该连接的适配器。
   * @param values 按声明输入的完整设置。省略时仅复查同一连接和适配器已保存的设置。
   * @param createBucket 本次检查已确认新建私有桶的费用。
   * @param shared 有专属中转时，是否改用已检查的共享存储。
   * @returns 通过检查后保存的安全视图。
   */
  configure(id: ConnectionId, adapterId: string, values?: Readonly<Record<string, string>>, createBucket?: boolean, shared?: boolean): Promise<ReviewSettings> {
    return this.#bindings.configure(id, adapterId, values, createBucket, shared)
  }

  /**
   * @param model 视频模型。
   * @param candidates 当前可选的自备连接。
   * @returns 真人模式能否备案图片，或需要更换模型、配置连接。
   */
  imageStatus(model: string, candidates: readonly ConnectionRecord[]): 'ready' | 'missing' | 'unsupported' {
    const bindings = this.#bindings
    const adapters = [...bindings.registrations.values()].filter(({ adapter }) => supportsInputs(adapter, model, true))
    if (!adapters.length) return 'unsupported'
    const rows = bindings.all()
    return candidates.some(connection => rows.some(row => bindings.matches(row, connection)
      && adapters.some(({ adapter }) => adapter.id === row.adapter))) ? 'ready' : 'missing'
  }

  /** @returns 记录、使用任务与清理时间。 */
  list(): Array<ReviewRecord & { tasks: GenTaskId[] }> { return this.#records.list() }

  /** @param taskId 生成任务。@returns 已就绪数与任务持有的素材总数。 */
  progress(taskId: GenTaskId): { total: number; ready: number } {
    const items = this.#records.used(taskId)
    return { total: items.length, ready: items.filter(item => item.state === 'ready').length }
  }

  /** 连接或插件变化后，等待中的任务重新核对各自的备案空间。 */
  recheckWaiting(): void {
    void this.#bindings.resumeKeyChecks().catch(() => {
      if (!this.lifetime.aborted) process.emitWarning('换密钥后未能复查备案空间，请重新检查备案配置。', { code: 'HUA_MEDIA_REVIEW_RETRY' })
    })
    for (const wake of this.#waiting) wake()
  }

  #space(taskId: GenTaskId) {
    const used = this.#records.used(taskId)
    const pin = used[0]
    const choices = this.#bindings.all().filter(row => !pin || (row.adapter === pin.adapter && row.space === pin.space))
    return { used, pin, choices }
  }

  #waitingForPlugin(choices: readonly Binding[], model: string, requiresImage: boolean) {
    const { host, registrations } = this.#bindings
    const connections = host.connections.list('video')
    // 选线器还会排除熔断中的连接，只有插件缺席时才等待注册事件。
    return choices.some(row => {
      const entry = registrations.get(row.adapter)
      if (entry && !supportsInputs(entry.adapter, model, requiresImage)) return false
      return connections.some(connection => this.#bindings.matches(row, connection, true)
        && (!connection.models.length || connection.models.includes(model))
        && (!entry || (connection.pluginVendor && !host.connections.selector?.vendors.get(connection.vendor))))
    })
  }

  async #wait(signal: AbortSignal, onPause?: () => void) {
    const wait = Promise.withResolvers<void>()
    this.#waiting.add(wait.resolve)
    try {
      onPause?.()
      await untilAbort(signal, () => wait.promise)
    } finally {
      this.#waiting.delete(wait.resolve)
    }
  }

  /**
   * @param request 重启时待提交的模型、候选连接与任务取消信号。
   * @returns 有中转可用或无需再等适配器和渠道注册时返回，提交前仍须预检。
   */
  async waitForVideoRelay(request: RelayRequest): Promise<void> {
    const signal = AbortSignal.any([request.signal, this.#lifetime.signal])
    const bindings = this.#bindings
    while (true) {
      signal.throwIfAborted()
      const candidates = request.candidates()
      if (candidates.some(item => this.videoRelay(item, request.model))) return
      const { pin, choices } = this.#space(request.taskId)
      if (pin) {
        if (!this.#waitingForPlugin(choices, request.model, false)) return
      } else if (!choices.some(row => !bindings.registrations.has(row.adapter)
        && candidates.some(item => bindings.matches(row, item)))) return
      await this.#wait(signal, pin && request.onPause)
    }
  }

  /**
   * @param connection 目标生成连接。
   * @param model 仅允许适配器明确支持且声明了视频限制的模型。
   * @returns 不含凭据的临时中转，连接不适用时为空。
   */
  videoRelay(connection: ConnectionRecord, model: string): VideoRelay | undefined {
    const bindings = this.#bindings
    const binding = bindings.all().find(row => bindings.matches(row, connection))
    if (!binding) return
    const entry = bindings.registrations.get(binding.adapter)
    if (!entry || !entry.adapter.supports.includes(model) || !entry.adapter.limits.video) return
    const { adapter, lifetime } = entry
    const relay = bindings.relay(entry, binding)
    if (!relay) return
    const current = () => !lifetime.signal.aborted && bindings.all().some(row => row.adapter === binding.adapter
      && row.shared === binding.shared && row.space === binding.space && row.secrets === binding.secrets && row.settings === binding.settings
      && bindings.matches(row, connection)
      && bindings.host.connections.list('video').some(item => bindings.matches(row, item)))
    const execute = async <T>(signal: AbortSignal, run: (context: ReviewOperation, upload: Upload) => Promise<T>) => {
      try {
        return await this.#scheduler.timed(AbortSignal.any([signal, lifetime.signal]), async (bounded, upload) => {
          if (!current()) throw new ReviewError('space_unavailable')
          const { context } = await bindings.open(binding, adapter, bounded)
          return run(context, upload)
        })
      } catch (error) {
        throw safeFailure(error)
      }
    }
    return {
      current,
      put: (key, mediaId, signal) => execute(signal, async (context, upload) => {
        const file = await bindings.host.mediaStore.open(mediaId, undefined, context.signal)
        try {
          checkMedium(adapter, 'video', file.object)
          context.signal.throwIfAborted()
          const pinned = bindings.pin(key, entry, binding)
          if (!pinned || pinned.binding.connection_id !== binding.connection_id || pinned.binding.revision !== binding.revision) {
            throw new ReviewError('space_unavailable')
          }
          return publicUrl(await upload(() => relay.put(context, key, file)))
        } finally {
          if (!file.stream.locked) await file.stream.cancel()
        }
      }),
      remove: async key => {
        if (!current() && !bindings.route(key)) throw new ReviewError('space_unavailable')
        await this.removeVideoRelay(key)
      },
    }
  }

  /** @param key 本次生成尝试的中转键。@returns 按原配置回收，插件停用时保留待清理记录。 */
  removeVideoRelay(key: string): Promise<void> {
    const signal = AbortSignal.any([this.lifetime, AbortSignal.timeout(this.#bindings.timeoutMs)])
    return this.#bindings.removeSource(key, signal)
  }

  /** @returns 备案所属连接、状态、失败类别、占用与清理计划。 */
  registrations(): ReviewSummary[] {
    const connections = this.#bindings.host.connections.list('video')
    const bindings = this.#bindings.all()
    const records = this.list()
    return records.map(item => {
      const entry = this.#bindings.registrations.get(item.adapter)
      const accounts = connections.filter(connection => bindings.some(row => row.adapter === item.adapter
        && row.space === item.space && row.connection_id === connection.id))
        .map(({ id, upstream }) => ({ id, name: upstream }))
      const idle = item.release_at !== null && !this.#scheduler.busy(item.id)
      const available = !!entry && bindings.some(row => row.adapter === item.adapter && row.space === item.space
        && connections.some(connection => this.#bindings.matches(row, connection)))
      const refusal = deletionRefusal(item)
      const canRetry = available && idle && (item.state === 'failed' || item.state === 'rejected')
        && !records.some(row => row.media_id === item.media_id && row.adapter === item.adapter && row.space === item.space
          && row.state !== 'failed' && row.state !== 'rejected' && row.state !== 'deleting')
      return {
        id: item.id, mediaId: item.media_id, provider: entry?.adapter.name ?? item.adapter, accounts,
        state: item.state, failure: item.failure, tasks: item.tasks, cleanupAt: item.release_at, canRetry,
        canDelete: idle, deletionRefusal: refusal, cleanupPaused: !available || refusal !== null,
        remoteDeletion: available && !!entry.adapter.remove,
      }
    })
  }

  #medium(item: ReviewRecord, adapter: ReviewAdapter) {
    const file = this.#bindings.host.mediaStore.get(item.media_id)
    const kind = adapter.reviews.find(type => file?.mime.startsWith(type + '/'))
    if (!kind || !file) throw new ReviewError('rejected')
    checkMedium(adapter, kind, file)
    return kind
  }

  async #advanceManual() {
    await Promise.all(this.#records.manual().map(async item => {
      const entry = this.#bindings.registrations.get(item.adapter)
      if (!entry || this.#scheduler.busy(item.id) || this.#scheduler.dueAt(item) > Date.now()) return
      const binding = this.#scheduler.binding(item)
      if (!binding) return
      let kind: MediaInput['kind']
      try {
        kind = this.#medium(item, entry.adapter)
      } catch (error) {
        this.#records.save(item, { state: 'failed', failure: safeFailure(error).failure })
        return
      }
      await this.#scheduler.advance(item, kind, entry, binding, this.lifetime)
    }))
  }

  /** @param id 已释放的失败备案。@returns 新一轮备案 ID，不重启生成任务。 */
  retry(id: string): string {
    const item = this.#records.get(id)
    const entry = this.#bindings.registrations.get(item.adapter)
    if (!entry || this.#scheduler.busy(id) || !this.#scheduler.binding(item)) throw new ReviewError('space_unavailable')
    this.#medium(item, entry.adapter)
    return this.#records.retry(item)
  }

  /** @param id 已确认删除的备案。@param remoteDeletion 确认时是否包含厂商副本。@returns 清理完成，不删除本机原件。 */
  remove(id: string, remoteDeletion: boolean): Promise<void> {
    return this.#scheduler.remove(this.#records.get(id), remoteDeletion)
  }

  /**
   * @param taskId 任务；已占用备案空间时只认该空间。
   * @param connections 目标生成连接。
   * @returns 绑定了已注册适配器、能继续处理任务的连接。
   */
  routes(taskId: GenTaskId, connections: readonly ConnectionRecord[]): ConnectionRecord[] {
    const { choices } = this.#space(taskId)
    const bindings = this.#bindings
    return connections.filter(connection => choices.some(row =>
      bindings.registrations.has(row.adapter) && bindings.matches(row, connection)))
  }

  async prepare(request: ReviewRequest): Promise<PreparedReview> {
    const { taskId, media, model } = request
    const signal = AbortSignal.any([request.signal, this.#lifetime.signal])
    const bindings = this.#bindings
    const images = media.filter(input => input.kind === 'image')
    const imageNumber = (id: MediaObjectId) => images.findIndex(input => input.mediaObjectId === id) + 1 || undefined
    let reported = -1
    while (true) {
      signal.throwIfAborted()
      const { used, pin, choices } = this.#space(taskId)
      const candidates = request.candidates().flatMap(connection => choices.filter(row => bindings.matches(row, connection)))
      const binding = candidates.find(row => {
        const entry = bindings.registrations.get(row.adapter)
        return entry && supportsInputs(entry.adapter, model, images.length > 0)
      })
      if (!binding) {
        const paused = pin && this.#waitingForPlugin(choices, model, images.length > 0)
        if (paused || candidates.some(row => !bindings.registrations.has(row.adapter))) {
          reported = -1
          await this.#wait(signal, request.onPause)
          continue
        }
        for (const item of used) {
          const cause = item.failure
          if (cause === 'auth_failed' || cause === 'permission_denied' || cause === 'space_unavailable') {
            throw new ReviewError(cause, false, imageNumber(item.media_id))
          }
        }
        throw new ReviewError('space_unavailable')
      }
      const entry = bindings.registrations.get(binding.adapter)
      if (!entry) throw new ReviewError('space_unavailable')
      const { adapter } = entry
      const inputs = new Map<MediaObjectId, MediaInput['kind']>()
      for (const input of media) {
        if (!adapter.reviews.includes(input.kind)) continue
        const file = bindings.host.mediaStore.get(input.mediaObjectId)
        try {
          if (!file) throw new ReviewError('rejected')
          checkMedium(adapter, input.kind, file)
        } catch (error) {
          throw new ReviewError(safeFailure(error).failure, false, imageNumber(input.mediaObjectId))
        }
        inputs.set(input.mediaObjectId, input.kind)
      }
      if (!pin && inputs.size) {
        this.#records.attach(taskId, binding, [...inputs.keys()])
        continue
      }
      if (used.length !== inputs.size || used.some(item => !inputs.has(item.media_id))) throw new ReviewError('rejected')
      const failed = used.find(item => item.state === 'rejected' || item.state === 'failed')
      if (failed) {
        const reason = failed.failure ?? 'unspecified'
        throw new ReviewError(reason, false, imageNumber(failed.media_id))
      }
      const ready = used.filter(item => item.state === 'ready').length
      if (used.length && reported !== ready) {
        reported = ready
        request.onProgress?.(ready, used.length)
      }
      const pending = used.filter(item => item.state !== 'ready').sort((a, b) => this.#scheduler.dueAt(a) - this.#scheduler.dueAt(b))[0]
      if (pending) {
        const kind = inputs.get(pending.media_id)
        if (!kind) throw new ReviewError('rejected')
        const wait = this.#scheduler.dueAt(pending) - Date.now()
        if (wait > 0) await delay(wait, undefined, { signal })
        else await this.#scheduler.advance(pending, kind, entry, binding, signal)
        continue
      }
      const references = new Map<MediaObjectId, string>()
      for (const item of used) {
        if (!item.ref) throw new ReviewError('rejected')
        references.set(item.media_id, item.ref)
      }
      return {
        signal: entry.lifetime.signal, references,
        allows: connection => !entry.lifetime.signal.aborted && bindings.all().some(row =>
          row.adapter === binding.adapter && row.space === binding.space && bindings.matches(row, connection)
          && bindings.host.connections.list('video').some(item => bindings.matches(row, item))),
      }
    }
  }

  release(db: SqliteSession, taskId: GenTaskId): void { this.#records.release(db, taskId) }

  /** @returns 本批到期记录处理完成。 */
  cleanup(): Promise<void> {
    if (this.lifetime.aborted) return Promise.resolve()
    return this.#cleanup ??= this.#scheduler.cleanup(this.lifetime).finally(() => { this.#cleanup = undefined })
  }

  /** @returns 停止调度并等待在途清理结束，未完成的对象留待重启重试。 */
  async dispose(): Promise<void> {
    clearInterval(this.#timer)
    clearInterval(this.#manualTimer)
    this.#lifetime.abort()
    for (const entry of this.#bindings.registrations.values()) entry.lifetime.abort()
    this.#bindings.registrations.clear()
    await Promise.allSettled([this.#cleanup, this.#bindings.drain()])
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 本机连接的素材备案与适配器注册。 */
    mediaReview: MediaReviewService
  }
}

export const name = 'hua-media-review'
export const inject = ['huaDb', 'mediaStore', 'connections', 'credentials']

// 只有 register 需要 Cordis 的调用方上下文。其余方法保留原实例，以便访问私有字段。
function registrationHost(ctx: Context, service: MediaReviewService, reserved: NonNullable<NonNullable<Config>['reservedAdapters']>) {
  if (!reserved.length) return service
  const register = service.register.bind(service)
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(MediaReviewService.prototype))) {
    const method: unknown = descriptor.value
    if (key !== 'constructor' && key !== 'register' && typeof method === 'function') {
      Object.defineProperty(service, key, { ...descriptor, value: method.bind(service) })
    }
  }
  return Object.assign(service, {
    ctx, [Service.tracker]: { property: 'ctx' },
    register(this: { ctx: Context }, adapter: ReviewAdapter, relay?: MediaRelay) {
      const module = registrationModule(this.ctx)
      if (typeof adapter.name !== 'string' || typeof adapter.id !== 'string') throw new ReviewError('space_unavailable')
      const name = pluginNameKey(adapter.name)
      if (reserved.some(item => (item.id === adapter.id.trim() || pluginNameKey(item.name) === name)
        && (module !== item.module || item.id !== adapter.id || item.name !== adapter.name))) throw new ReviewError('space_unavailable')
      return register(adapter, relay)
    },
  })
}

/** @param ctx Host 服务。@param config 调度参数。 */
export function apply(ctx: Context, config: Config = {}) {
  ctx.effect(() => ctx.huaDb.registerMigrations('media_review', MEDIA_REVIEW_MIGRATIONS), 'media_review migrations')
  const service = new MediaReviewService({
    changed: () => { ctx.emit('hua/connections/review-changed') },
    database: ctx.huaDb, mediaStore: ctx.mediaStore, connections: ctx.connections, credentials: ctx.credentials,
    transport: createHttpTransport(process.env.HUA_MODEL_MODE === 'real' ? fetch : () => Promise.reject(new ReviewError('source_unreachable'))),
  }, config)
  ctx.effect(() => () => service.dispose(), 'hua-media-review.lifecycle')
  ctx.provide('mediaReview', registrationHost(ctx, service, config.reservedAdapters ?? []))
  ctx.on('hua/connections/vendor-changed', () => {
    service.recheckWaiting()
    // 适配器可能先于厂商注册，这里补记一次。
    service.reviewedVendors()
  })
  ctx.on('hua/connections/key-replaced', previous => service.recheckKey(previous))
  ctx.on('hua/connections/review-changed', () => { service.recheckWaiting() })
  new ReviewController(ctx)
  ctx.on('hua/generation/can-relay-video', model => {
    if (ctx.connections.sourceFor('video') !== 'byok') return
    const choices = ctx.connections.selector.candidates({ model, kind: 'video', source: 'byok' })
    return choices.some(item => service.videoRelay(item, model)) ? true : undefined
  })
}

/** 仅传递声明、非密钥值和检查结果。 */
export class ReviewController extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'mediaReview']

  constructor(ctx: Context) { super(ctx, 'mediaReviewRemote', { namespace: 'mediaReview' }) }

  /** 列出支持素材备案的插件厂商，停用的插件也在内。 */
  @Remote('reviewedVendors')
  reviewedVendors(): readonly ReviewedVendor[] { return this.ctx.mediaReview.reviewedVendors() }

  /** @returns 本机备案、失败类别与使用中的任务。 */
  @Remote('list')
  list(): ReviewSummary[] { return this.ctx.mediaReview.registrations() }

  /** @param id 已释放的失败备案。@returns 重试后的备案 ID。 */
  @Remote('retry')
  retry(id: string): string { return this.ctx.mediaReview.retry(id) }

  /** @param id 用户确认删除的备案。@param remoteDeletion 预览中是否包含厂商副本。@returns 清理完成。 */
  @Remote('deleteRegistration')
  async deleteRegistration(id: string, remoteDeletion: boolean): Promise<void> {
    await this.ctx.mediaReview.remove(id, remoteDeletion)
  }

  /** @param id 视频连接。@returns 适配器声明和当前检查状态。 */
  @Remote('settings')
  settings(id: string): ReviewSettings {
    return this.ctx.mediaReview.settings(ConnectionIdSchema.parse(id))
  }

  /** @param input 连接及适配器。relay 单独检查并保存共享存储，省略 values 则复查备案。@returns 不含密钥的检查结果。 */
  @Remote('configure')
  async configure(input: { id: string; adapterId: string; relay?: RelayInput; values?: Record<string, string>; createBucket?: boolean; shared?: boolean }): Promise<ReviewSettings> {
    if (input.relay !== undefined) {
      const id = ConnectionIdSchema.parse(input.id)
      const service = this.ctx.mediaReview
      if (!service.settings(id).adapters.some(item => item.id === input.adapterId && item.source === 'url')) {
        throw new ReviewError('space_unavailable')
      }
      const result = await service.configureRelay(input.relay)
      return { ...service.settings(id), ...(!result.ok && { storageFailure: result.failure }) }
    }
    return this.ctx.mediaReview.configure(ConnectionIdSchema.parse(input.id), input.adapterId, input.values, input.createBucket === true, input.shared)
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    HUA_MEDIA_REVIEW_BUCKET_MISSING: {}
    HUA_MEDIA_REVIEW_AUTH_FAILED: {}
    HUA_MEDIA_REVIEW_PERMISSION_DENIED: {}
    HUA_MEDIA_REVIEW_SPACE_UNAVAILABLE: {}
    HUA_MEDIA_REVIEW_REJECTED: {}
    HUA_MEDIA_REVIEW_SOURCE_UNREACHABLE: {}
    HUA_MEDIA_REVIEW_UPLOAD_TIMEOUT: {}
    HUA_MEDIA_REVIEW_TRANSIENT: {}
  }
}
