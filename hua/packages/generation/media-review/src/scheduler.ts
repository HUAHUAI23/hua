/** 单机 Host 共享每份备案的在途请求。重启后的工作依据 SQLite 中的状态继续。 */
import { z } from 'zod'
import { type MediaInput } from '@hua/generation'
import { ReviewError, safeFailure, type ReviewAdapter, type ReviewOperation, type ReviewRelay } from './adapter.ts'
import { Bindings, checkedId, untilAbort, type Binding, type Registration } from './bindings.ts'
import { Records, type ReviewRecord } from './records.ts'

const delay = z.int().min(1).max(2_147_483_647)
/** Host 调度参数，时间单位为毫秒。 */
export const Config = z.strictObject({
  pollMs: delay.default(5000), retryMs: delay.default(60_000), throttleMs: delay.default(15_000),
  requestTimeoutMs: delay.default(60_000), cleanupMs: delay.default(30_000), maxAttempts: z.int().positive().default(5),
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

export class Scheduler {
  readonly #pending = new Map<string, Promise<void>>()
  readonly #cooldown = new Map<string, number>()
  relay: ReviewRelay | undefined

  constructor(readonly bindings: Bindings, readonly records: Records, readonly config: z.output<typeof Config>) {}

  #once(id: string, run: () => Promise<void>) {
    const pending = this.#pending.get(id)
    if (pending) return pending
    const work = run().finally(() => { this.#pending.delete(id) })
    this.#pending.set(id, work)
    return work
  }

  dueAt(item: ReviewRecord) {
    return Math.max(item.next_at, this.#cooldown.get(item.adapter) ?? 0)
  }

  advance(item: ReviewRecord, kind: MediaInput['kind'], entry: Registration, binding: Binding) {
    return this.#once(item.id, async () => {
      const { adapter, lifetime } = entry
      const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(this.config.requestTimeoutMs)])
      let current = item
      try {
        await untilAbort(signal, async () => {
          const { context, secrets } = await this.bindings.open(binding, adapter, signal)
          if (!this.records.active(item.id)) return
          const name = 'hua-' + item.id
          const removeSource = async () => {
            await entry.relay?.remove(context, name).catch(warnRelay)
          }
          if (item.remote_id) {
            const result = await adapter.inspect(context, item.remote_id)
            signal.throwIfAborted()
            if (result.state !== 'processing') await removeSource()
            if (result.state === 'rejected') throw new ReviewError('rejected')
            if (result.state === 'processing') {
              this.records.save(item, { failure: null, next_at: Date.now() + this.config.pollMs })
              return
            }
            const ref = checkedId(result.ref, secrets)
            if (!/^asset:\/\/[\w.-]+$/u.test(ref)) publicUrl(ref)
            this.records.save(item, { state: 'ready', ref, failure: null })
            return
          }
          const found = item.attempts > 0 ? await adapter.find(context, name) : undefined
          signal.throwIfAborted()
          let remote = found
          if (found === undefined) {
            if (!this.records.active(item.id)) return
            if (item.attempts >= this.config.maxAttempts) {
              this.records.save(item, { state: 'failed', failure: item.failure ?? 'transient' })
              return
            }
            const relay = this.relay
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
                remote = await adapter.submit(context, { ...info, source: 'file', stream: file.stream })
              } else if (entry.relay) {
                const url = publicUrl(await entry.relay.put(context, name, file))
                try {
                  send()
                  remote = await adapter.submit(context, { ...info, source: 'url', url })
                } catch (error) {
                  // 请求结果未知时保留源文件，供已受理的异步任务继续读取。
                  if (current === item || (error instanceof ReviewError && (error.throttled || error.failure !== 'transient'))) await removeSource()
                  throw error
                }
              } else {
                signal.throwIfAborted()
                if (!relay) throw new ReviewError('source_unreachable')
                const source = await relay(file, signal)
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
        if (lifetime.signal.aborted) return
        this.#failure(current, binding, safeFailure(error), current !== item)
      }
    })
  }

  #failure(item: ReviewRecord, binding: Binding, error: ReviewError, submitted: boolean) {
    const { failure, throttled } = error
    const now = Date.now()
    if (throttled) {
      const next = now + this.config.throttleMs + Math.floor(Math.random() * this.config.throttleMs)
      this.#cooldown.set(item.adapter, next)
      this.records.save(item, { failure, next_at: next, attempts: item.attempts - Number(submitted) })
    } else if (failure === 'rejected') {
      this.records.save(item, { state: 'rejected', failure, attempts: item.attempts - Number(submitted) })
    } else if (failure === 'transient' || failure === 'source_unreachable') {
      const delayMs = item.remote_id ? this.config.pollMs * 2 : Math.min(600_000, this.config.retryMs * 2 ** Math.max(0, item.attempts - 1))
      this.records.save(item, { failure, next_at: now + delayMs })
    } else {
      this.bindings.host.database.transaction(db => db.run(`UPDATE media_review_bindings SET failure=?,updated_at=?
        WHERE connection_id=? AND adapter=? AND identity=? AND space=? AND secrets=?`,
      [failure, now, binding.connection_id, binding.adapter, binding.identity, binding.space, binding.secrets]))
      this.records.save(item, { failure, next_at: now })
    }
  }

  async cleanup() {
    for (const item of this.records.due([...this.bindings.registrations.keys()])) {
      if (this.#pending.has(item.id)) continue
      await this.#once(item.id, async () => {
        const entry = this.bindings.registrations.get(item.adapter)
        if (!entry || !this.records.claimRemoval(item.id)) return
        try {
          const { adapter, lifetime } = entry
          if (adapter.remove && (item.remote_id || item.attempts)) {
            const binding = this.bindings.all().find(row => row.adapter === item.adapter && row.space === item.space && !row.failure
              && this.bindings.host.connections.list('video').some(connection => this.bindings.matches(row, connection)))
            if (!binding) throw new ReviewError('space_unavailable')
            const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(this.config.requestTimeoutMs)])
            await untilAbort(signal, async () => {
              const { context } = await this.bindings.open(binding, adapter, signal)
              await removeCopy(adapter, context, item)
              if (item.state !== 'ready') await entry.relay?.remove(context, 'hua-' + item.id)
            })
          }
          if (!lifetime.signal.aborted) this.records.finishRemoval(item.id)
        } catch (error) {
          if (!entry.lifetime.signal.aborted) this.records.finishRemoval(item.id, safeFailure(error).failure)
        }
      })
    }
  }
}

async function removeCopy(adapter: ReviewAdapter, context: ReviewOperation, item: ReviewRecord) {
  const id = item.remote_id ?? await adapter.find(context, 'hua-' + item.id)
  context.signal.throwIfAborted()
  if (id) await adapter.remove?.(context, id)
}
