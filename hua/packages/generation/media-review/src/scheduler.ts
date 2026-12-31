/** 单机 Host 共享每份备案的在途请求。重启后的工作依据 SQLite 中的状态继续。 */
import { z } from 'zod'
import { ReservedIdentity } from '@hua/connections'
import { type MediaInput } from '@hua/generation'
import { failures, ReviewError, safeFailure, type ReviewAdapter, type ReviewFailure, type ReviewOperation } from './adapter.ts'
import { Bindings, checkedId, untilAbort, type Binding, type Registration } from './bindings.ts'
import { deletionRefusal, Records, type ReviewRecord } from './records.ts'

const delay = z.int().min(1).max(2_147_483_647)
/** Host 调度参数，时间单位为毫秒。 */
export const Config = z.strictObject({
  reservedAdapters: z.array(ReservedIdentity).optional(),
  pollMs: delay.default(5000), retryMs: delay.default(60_000), throttleMs: delay.default(15_000),
  requestTimeoutMs: delay.default(60_000), uploadTimeoutMs: delay.default(600_000),
  cleanupMs: delay.default(30_000), maxAttempts: z.int().positive().default(5),
}).prefault({})
export type Config = z.input<typeof Config>

/** @param value 中转返回的临时地址。@returns 可提交给厂商的 HTTPS 地址。 */
export function publicUrl(value: string) {
  const parsed = URL.parse(value)
  if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new ReviewError('source_unreachable')
  return value
}

function warnRelay() {
  process.emitWarning('素材中转副本未清理，请检查中转存储的自动清理规则。', { code: 'HUA_MEDIA_REVIEW_RELAY' })
}

export type Upload = <T>(run: () => Promise<T>) => Promise<T>

export class Scheduler {
  readonly #pending = new Map<string, { work: Promise<void>; controller: AbortController; users: number }>()
  readonly #cooldown = new Map<string, number>()

  constructor(readonly bindings: Bindings, readonly records: Records, readonly config: z.output<typeof Config>) {}

  async #once(id: string, run: (signal: AbortSignal) => Promise<void>, waiter?: AbortSignal) {
    waiter?.throwIfAborted()
    let pending = this.#pending.get(id)
    if (!pending) {
      const controller = new AbortController()
      const work = run(controller.signal).finally(() => { this.#pending.delete(id) })
      pending = { work, controller, users: 0 }
      this.#pending.set(id, pending)
    }
    const { work, controller } = pending
    if (!waiter) return work
    pending.users++
    const release = () => {
      if (--pending.users === 0 && waiter.aborted) controller.abort()
    }
    waiter.addEventListener('abort', release, { once: true })
    try {
      await untilAbort(waiter, () => work)
    } finally {
      waiter.removeEventListener('abort', release)
      if (!waiter.aborted) release()
    }
  }

  // 凭据和传输层持有同一个信号。上传期间切换计时，后续备案请求重新计时。
  async timed<T>(parent: AbortSignal, run: (signal: AbortSignal, upload: Upload) => Promise<T>): Promise<T> {
    const timeout = new AbortController()
    const signal = AbortSignal.any([parent, timeout.signal])
    const requestTimer = () => setTimeout(() => { timeout.abort() }, this.config.requestTimeoutMs)
    let timer = requestTimer()
    const upload: Upload = async send => {
      signal.throwIfAborted()
      clearTimeout(timer)
      timer = setTimeout(() => { timeout.abort(new ReviewError('upload_timeout')) }, this.config.uploadTimeoutMs)
      try {
        return await send()
      } finally {
        clearTimeout(timer)
        if (!signal.aborted) timer = requestTimer()
      }
    }
    try {
      return await untilAbort(signal, () => run(signal, upload))
    } catch (error) {
      if (timeout.signal.reason instanceof ReviewError) throw timeout.signal.reason
      throw error
    } finally {
      clearTimeout(timer)
    }
  }

  dueAt(item: ReviewRecord) {
    return Math.max(item.next_at, this.#cooldown.get(item.adapter) ?? 0)
  }

  advance(item: ReviewRecord, kind: MediaInput['kind'], entry: Registration, binding: Binding, waiter: AbortSignal) {
    return this.#once(item.id, async active => {
      const { adapter, lifetime } = entry
      const parent = AbortSignal.any([lifetime.signal, active])
      let current = item
      const name = 'hua-' + item.id
      try {
        await this.timed(parent, async (signal, upload) => {
          const { context, secrets } = await this.bindings.open(binding, adapter, signal)
          if (!this.records.active(item.id)) return
          const removeSource = () => this.bindings.removeReviewSource(item.id, signal).catch(warnRelay)
          if (item.remote_id) {
            const result = await adapter.inspect(context, item.remote_id)
            signal.throwIfAborted()
            if (result.state === 'rejected') {
              // 审核已结束，即使原因是网络错误，也不能继续轮询或自动重提。
              const failure = failures.safeParse(result.failure).data ?? 'unspecified'
              this.records.save(item, { state: 'rejected', failure })
              await removeSource()
              return
            }
            if (result.state === 'processing') {
              this.records.save(item, { failure: null, next_at: Date.now() + this.config.pollMs })
              return
            }
            const ref = checkedId(result.ref, secrets)
            if (!/^asset:\/\/[\w.-]+$/u.test(ref)) publicUrl(ref)
            this.records.save(item, { state: 'ready', ref, failure: null })
            await removeSource()
            return
          }
          const found = item.attempts > 0 || item.state === 'submitting' ? await adapter.find(context, name) : undefined
          signal.throwIfAborted()
          let remote = found
          if (found === undefined) {
            if (!this.records.active(item.id)) return
            if (item.attempts >= this.config.maxAttempts) {
              this.records.save(item, { state: 'failed', failure: item.failure ?? 'transient' })
              return
            }
            const route = this.bindings.pin(name, entry, binding, item.id)
            const scoped = route && !route.fallback && this.bindings.relay(entry, route.binding)
            if (route && !route.fallback && !scoped) {
              this.records.save(item, { state: 'failed', failure: 'source_unreachable' })
              return
            }
            const relay = this.bindings.fallback
            const file = await this.bindings.host.mediaStore.open(item.media_id, undefined, signal)
            try {
              const info = { name, kind, mime: file.object.mime, bytes: file.object.bytes }
              const send = () => {
                signal.throwIfAborted()
                if (!this.records.active(item.id)) throw new ReviewError('transient')
                current = { ...item, state: 'submitting', attempts: item.attempts + 1 }
                this.records.save(item, current)
              }
              if (adapter.source === 'file') {
                send()
                remote = await upload(() => adapter.submit(context, { ...info, source: 'file', stream: file.stream }))
              } else if (route && scoped) {
                const original = route.binding
                const same = original.connection_id === binding.connection_id && original.revision === binding.revision
                let url: string
                try {
                  const source = original.shared || same ? context : await this.bindings.dedicated(original, adapter, signal)
                  url = publicUrl(await upload(() => scoped.put(source, route.name, file)))
                } catch (error) {
                  signal.throwIfAborted()
                  const failure = safeFailure(error)
                  if (failure.failure === 'transient' || failure.failure === 'source_unreachable') throw failure
                  if (!original.shared && same) throw failure
                  // 共享桶或旧专属中转拒绝上传，不影响当前备案连接。
                  this.records.save(item, { state: 'failed', failure: failure.failure })
                  return
                }
                send()
                remote = await adapter.submit(context, { ...info, source: 'url', url })
              } else {
                signal.throwIfAborted()
                if (!relay) throw new ReviewError('source_unreachable')
                const source = await upload(() => relay(file, signal))
                try {
                  const url = publicUrl(source.url)
                  send()
                  remote = await adapter.submit(context, { ...info, source: 'url', url })
                } finally {
                  await source.dispose().catch(warnRelay)
                }
              }
            } finally {
              if (!file.stream.locked) await file.stream.cancel().catch(() => {
                process.emitWarning('备案文件流未能正常关闭，请检查本机素材。', { code: 'HUA_MEDIA_REVIEW_STREAM' })
              })
            }
          }
          signal.throwIfAborted()
          this.records.save(current, {
            state: 'processing', remote_id: checkedId(remote, secrets), failure: null, next_at: Date.now(),
          })
        })
      } catch (error) {
        if (parent.aborted) return
        const failure = safeFailure(error)
        this.#failure(current, binding, failure, current !== item)
        if (!failure.throttled && (failure.failure === 'rejected' || failure.failure === 'unspecified')) {
          await this.bindings.removeReviewSource(item.id, AbortSignal.any([parent, AbortSignal.timeout(this.config.requestTimeoutMs)])).catch(warnRelay)
        }
      }
    }, waiter)
  }

  #failure(item: ReviewRecord, binding: Binding, error: ReviewError, submitted: boolean) {
    const { failure, throttled } = error
    const now = Date.now()
    if (throttled) {
      const next = now + this.config.throttleMs + Math.floor(Math.random() * this.config.throttleMs)
      this.#cooldown.set(item.adapter, next)
      this.records.save(item, { state: submitted ? 'pending' : item.state, failure, next_at: next, attempts: item.attempts - Number(submitted) })
    } else if (failure === 'upload_timeout') {
      this.records.save(item, { state: 'failed', failure })
    } else if (failure === 'rejected' || failure === 'unspecified') {
      this.records.save(item, { state: 'rejected', failure, attempts: item.attempts - Number(submitted) })
    } else if (failure === 'transient' || failure === 'source_unreachable') {
      const delayMs = item.remote_id ? this.config.pollMs * 2 : Math.min(600_000, this.config.retryMs * 2 ** Math.max(0, item.attempts - 1))
      this.records.save(item, { failure, next_at: now + delayMs })
    } else {
      // 查询发出后用户可能已经重新检查了同一空间的配置。迟到的认证失败不应终止已受理的备案。
      if ((item.remote_id || item.state === 'submitting') && this.bindings.all().some(row =>
        row.connection_id === binding.connection_id && row.revision !== binding.revision && !row.failure
        && row.adapter === binding.adapter && row.space === binding.space)) return
      this.#invalidate(binding, failure)
      this.records.save(item, { state: 'failed', failure })
    }
  }

  #invalidate(binding: Binding, failure: ReviewFailure) {
    this.bindings.host.database.transaction(db => db.run(`UPDATE media_review_bindings SET failure=?,updated_at=?
      WHERE connection_id=? AND adapter=? AND identity=? AND space=? AND secrets=? AND settings=? AND shared=? AND revision=?`,
      [failure, Date.now(), binding.connection_id, binding.adapter, binding.identity, binding.space, binding.secrets, binding.settings, binding.shared, binding.revision]))
    this.bindings.host.changed?.()
  }

  binding(item: ReviewRecord) {
    return this.bindings.current(item)
  }

  busy(id: string) { return this.#pending.has(id) }

  async cleanup(signal: AbortSignal) {
    await this.bindings.cleanup(signal)
    const connections = this.bindings.host.connections.list('video')
    const active = this.bindings.all().filter(row => this.bindings.registrations.has(row.adapter)
      && connections.some(connection => this.bindings.matches(row, connection)))
    for (const item of this.records.due(active)) {
      if (signal.aborted) return
      await this.remove(item)
    }
  }

  async remove(item: ReviewRecord, confirmedRemote?: boolean) {
    const immediate = confirmedRemote !== undefined
    const entry = this.bindings.registrations.get(item.adapter)
    const binding = entry && this.binding(item)
    // 确认期间连接或插件可能变化，不能扩大或缩小已确认的删除范围。
    const localOnly = confirmedRemote === false && deletionRefusal(item) !== null
    if (immediate && !localOnly && confirmedRemote !== !!(binding && entry.adapter.remove)) throw new ReviewError('space_unavailable')
    if (!immediate && !binding) return
    const remote = !localOnly && !!(binding && entry.adapter.remove)
    if (this.busy(item.id) || !this.records.claimRemoval(item, immediate, remote)) {
      if (immediate) throw new ReviewError('space_unavailable')
      return
    }
    await this.#once(item.id, async () => {
      const cleanupSignal = AbortSignal.any([this.bindings.lifetime, AbortSignal.timeout(this.config.requestTimeoutMs)])
      await this.bindings.removeReviewSource(item.id, cleanupSignal).catch(warnRelay)
      if (!remote || this.bindings.lifetime.aborted) return
      try {
        const { adapter, lifetime } = entry
        if (adapter.remove && (item.remote_id || item.attempts || item.state === 'submitting')) {
          const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(this.config.requestTimeoutMs)])
          await untilAbort(signal, async () => {
            const { context } = await this.bindings.open(binding, adapter, signal).catch((error: unknown) => {
              const failure = safeFailure(error)
              // 打不开保存的配置才暂停该绑定。删除权限可以与上传权限不同。
              if (!signal.aborted && ['auth_failed', 'space_unavailable'].includes(failure.failure)) {
                this.#invalidate(binding, failure.failure)
              }
              throw failure
            })
            await removeCopy(adapter, context, item)
          })
        }
        if (!lifetime.signal.aborted) this.records.finishRemoval(item.id)
      } catch (error) {
        if (!entry.lifetime.signal.aborted) this.records.finishRemoval(item.id, safeFailure(error).failure)
        if (immediate) throw safeFailure(error)
      }
    })
  }
}

async function removeCopy(adapter: ReviewAdapter, context: ReviewOperation, item: ReviewRecord) {
  const id = item.remote_id ?? await adapter.find(context, 'hua-' + item.id)
  context.signal.throwIfAborted()
  if (id) await adapter.remove?.(context, id)
}
