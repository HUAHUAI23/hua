/** 连接与备案空间的绑定。只把非密钥设置和钥匙串引用交给 SQLite。 */
import { credentialRef, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { ConnectionRecordSchema, pluginNameKey, type ConnectionRecord, type ConnectionsService, type VendorPluginView } from '@hua/connections'
import { ConnectionIdSchema } from '@hua/contracts'
import type { HuaDb } from '@hua/db'
import { reviewTransport } from '@hua/generation-route'
import { uuidv7, type ConnectionId } from '@hua/ids'
import type { MediaStoreHost } from '@hua/media-store'
import type { HttpTransport } from '@hua/provider-callers'
import { RelayStorage } from './storage.ts'
import { z } from 'zod'
import {
  credentialFailure, resolveSettings, ReviewError, safeFailure, validateAdapter, validateRelay,
  type MediaRelay, type ReviewAdapter, type ReviewConnection, type ReviewOperation, type ReviewRelay,
} from './adapter.ts'

export interface ReviewHost {
  changed?: () => void
  database: HuaDb
  connections: Pick<ConnectionsService, 'list'> & Partial<Pick<ConnectionsService, 'selector' | 'vendorPlugins'>>
  credentials: Pick<CredentialProvider, 'resolve' | 'set' | 'unset'>
  mediaStore: Pick<MediaStoreHost, 'get' | 'open'>
  transport: HttpTransport
}

// 与新身份一起持久化，停用中的连接或适配器恢复后才能确认空间。
const pendingKey = 'key_replaced'
const values = z.record(z.string(), z.string())
const bindingSchema = z.object({
  connection_id: ConnectionIdSchema, revision: z.int(), shared: z.union([z.literal(0), z.literal(1)]), adapter: z.string(), identity: z.string(), space: z.string().min(1),
  settings: z.string(), secrets: z.string().regex(/^(HUA_REVIEW_[A-F0-9_]+)?$/), failure: z.string().nullable(),
})
export type Binding = z.infer<typeof bindingSchema>

export interface Registration {
  adapter: ReviewAdapter
  relay?: MediaRelay
  dedicated?: MediaRelay['storage']
  lifetime: AbortController
}

function connectionSettings({ settings }: ConnectionRecord) {
  return settings && Object.keys(settings).sort().map(key => [key, settings[key]])
}

const connectionFields = ConnectionRecordSchema.shape
const savedIdentity = z.tuple([
  ConnectionIdSchema, connectionFields.baseUrl, connectionFields.vendor.nullable(), connectionFields.format,
  connectionFields.secretRef.nullable(), connectionFields.upstream, z.array(z.tuple([z.string(), z.string()])).nullable(),
])

function relayConnection(binding: Binding): ReviewConnection {
  const [id, baseUrl, vendor, format, , upstream] = savedIdentity.parse(JSON.parse(binding.identity))
  return { id, baseUrl, format, upstream, ...(vendor && { vendor }) }
}

function identity(record: ConnectionRecord) {
  const { id, baseUrl, vendor, format, secretRef, upstream } = record
  return JSON.stringify([id, baseUrl, vendor, format, secretRef, upstream, connectionSettings(record)])
}

// 同一适配器在不同项目或区域可能返回相同的空间名。插件只接收 setup 返回的原名。
const spaceSchema = z.tuple([z.string().min(1), z.array(z.tuple([z.string(), z.string()])).nullable()])

function view({ id, baseUrl, vendor, format, upstream }: ConnectionRecord, protocol?: string): ReviewConnection {
  return { id, baseUrl, format, upstream, ...(vendor && { vendor }), ...(protocol && { protocol }) }
}

/**
 * 按适配器声明的适用关系判断厂商是否支持备案，看已保存的生视频连接和厂商默认地址。
 * @param adapters - 已注册的适配器。
 * @param vendor - 插件厂商声明。
 * @param connections - 当前的生视频连接。
 * @param protocol - 该厂商当前复用的协议。
 * @returns 任一适配器适用时为 true；适配器判断出错按不适用处理。
 */
export function reviewsVendor(
  adapters: Iterable<Registration>, vendor: VendorPluginView, connections: readonly ConnectionRecord[], protocol?: string,
): boolean {
  const saved = connections.filter(record => vendor.connectionIds.includes(record.id)).map(record => view(record, protocol))
  const id = ConnectionIdSchema.parse(uuidv7())
  const { video } = vendor
  const declared = video?.formats.map((format): ReviewConnection => (
    { id, vendor: vendor.id, format, baseUrl: video.baseUrl, upstream: vendor.id, ...(protocol && { protocol }) })) ?? []
  return [...adapters].some(({ adapter }) => [...saved, ...declared].some(connection => {
    try {
      return adapter.appliesTo(connection)
    } catch (_appliesToFailure) {
      // 插件代码出错时只影响这行说明，配置备案时仍按原错误处理。
      return false
    }
  }))
}

/** 限定操作寿命，适配器忽略取消时也不接受迟到的结果。 */
export async function untilAbort<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  const pending = Promise.withResolvers<never>()
  const abort = () => { pending.reject(new ReviewError('transient')) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([pending.promise, run()])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

export function checkedId(value: unknown, secrets: Record<string, string>): string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > 1024
    || /[?&]X-Amz-(Credential|Signature)=/i.test(value) || Object.values(secrets).some(secret => value.includes(secret))) throw new ReviewError('space_unavailable')
  return value
}

export class Bindings {
  readonly registrations = new Map<string, Registration>()
  readonly #saving = new Map<ConnectionId, AbortController>()
  readonly storage: RelayStorage
  fallback: ReviewRelay | undefined
  constructor(readonly host: ReviewHost, readonly timeoutMs: number, readonly lifetime: AbortSignal) {
    this.storage = new RelayStorage(host, timeoutMs)
  }

  relay(entry: Registration, binding: Binding) {
    if (entry.adapter.source === 'file') return
    if (binding.shared) return this.storage.relay
    return entry.relay
  }

  current(binding: Pick<Binding, 'adapter' | 'space'>, original?: ReviewConnection) {
    const connections = this.host.connections.list('video')
    const matches = this.all().filter(row => row.adapter === binding.adapter && row.space === binding.space
      && connections.some(connection => this.matches(row, connection) && (!original || connection.baseUrl === original.baseUrl)))
    return matches.find(row => row.connection_id === original?.id) ?? matches[0]
  }

  route(name: string) {
    const row = this.host.database.read(db => db.get('SELECT * FROM media_review_routes WHERE name=?', [name]))
    if (!row) return
    return {
      name, binding: bindingSchema.parse(JSON.parse(z.string().parse(row.binding))), fallback: row.fallback === 1,
      cleanup: row.cleanup === 1, refresh: row.refresh === 1, reviewId: z.string().nullable().parse(row.review_id),
    }
  }

  #reviewKey(id: string) {
    const row = this.host.database.read(db => db.get('SELECT name FROM media_review_routes WHERE review_id=?', [id]))
    return row && z.string().parse(row.name)
  }

  // 手动重试只有在按名称确认未受理后才换中转。旧文件独立清理，不能复用它的键。
  pin(key: string, entry: Registration, binding: Binding, reviewId: string | null = null) {
    const name = reviewId ? this.#reviewKey(reviewId) ?? key : key
    const route = this.route(name)
    if (route) {
      if (route.cleanup || route.reviewId !== reviewId || route.binding.adapter !== binding.adapter || route.binding.space !== binding.space) {
        throw new ReviewError('space_unavailable')
      }
      if (!route.refresh) return route
    }
    if (entry.adapter.source === 'file') return
    const ref = binding.shared ? this.storage.current()?.ref : null
    if (ref === undefined) throw new ReviewError('source_unreachable')
    const fallback = !binding.shared && !entry.relay
    const next = route ? 'hua-' + uuidv7() : name
    // 共享存储有独立凭据，通用中转自行释放文件，两者都不需要保留备案密钥。
    const saved = binding.shared || fallback ? { ...binding, secrets: '' } : binding
    this.host.database.transaction(db => {
      if (route) db.run('UPDATE media_review_routes SET cleanup=1,review_id=NULL WHERE name=?', [name])
      db.run('INSERT INTO media_review_routes(name,binding,ref,fallback,review_id) VALUES (?,?,?,?,?)',
        [next, JSON.stringify(saved), ref, Number(fallback), reviewId])
    })
    return { name: next, binding: saved, fallback, cleanup: false, refresh: false, reviewId }
  }

  async removeReviewSource(id: string, signal: AbortSignal) {
    const key = this.#reviewKey(id)
    if (key) await this.removeSource(key, signal)
  }

  readonly #removing = new Map<string, Promise<void>>()

  removeSource(name: string, signal: AbortSignal) {
    const pending = this.#removing.get(name)
    if (pending) return pending
    const work = this.#removeSource(name, signal).finally(() => { this.#removing.delete(name) })
    this.#removing.set(name, work)
    return work
  }

  // 专属中转的自有凭据只用于原地址，不读取或转发生成连接的密钥。
  async dedicated(binding: Binding, adapter: ReviewAdapter, signal: AbortSignal): Promise<ReviewOperation> {
    const connection = relayConnection(binding)
    if (adapter.credential === 'connection') {
      const current = this.current(binding, connection)
      if (!current) throw new ReviewError('space_unavailable')
      return (await this.open({ ...current, settings: binding.settings }, adapter, signal)).context
    }
    const [space] = spaceSchema.parse(JSON.parse(binding.space))
    const fields = resolveSettings(adapter, { ...values.parse(JSON.parse(binding.settings)), ...await this.#secrets(binding) })
    signal.throwIfAborted()
    const transport: HttpTransport = {
      request: async (input, init) => {
        signal.throwIfAborted()
        const request = new Request(input, { ...init, redirect: 'error' })
        if (new URL(request.url).protocol !== 'https:') throw new ReviewError('space_unavailable')
        return this.host.transport.request(request, { signal: AbortSignal.any([signal, request.signal]) })
      },
    }
    return { connection, space, settings: { ...fields.settings, ...fields.secrets }, transport, signal }
  }

  async #removeSource(name: string, signal: AbortSignal) {
    const route = this.route(name)
    if (!route) return
    this.host.database.transaction(db => db.run('UPDATE media_review_routes SET cleanup=1 WHERE name=?', [name]))
    const { binding } = route
    if (binding.shared) {
      await this.storage.remove(name, signal)
    } else if (!route.fallback) {
      const entry = this.registrations.get(binding.adapter)
      if (!entry?.relay) return
      const bounded = AbortSignal.any([signal, entry.lifetime.signal])
      const { relay, adapter } = entry
      try {
        await relay.remove(await this.dedicated(binding, adapter, bounded), name)
      } catch (error) {
        bounded.throwIfAborted()
        const failure = safeFailure(error).failure
        if (adapter.credential !== 'own' || (failure !== 'auth_failed' && failure !== 'permission_denied')) throw error
        const current = this.current(binding, relayConnection(binding))
        if (!current || current.secrets === binding.secrets) throw error
        await relay.remove(await this.dedicated({ ...binding, secrets: current.secrets }, adapter, bounded), name)
      }
      bounded.throwIfAborted()
    }
    signal.throwIfAborted()
    this.host.database.transaction(db => db.run('DELETE FROM media_review_routes WHERE name=?', [name]))
    if (binding.secrets) await this.#forget(binding.secrets)
    if (binding.shared && !signal.aborted) await this.storage.prune(signal)
  }

  async cleanup(signal: AbortSignal) {
    const rows = this.host.database.read(db => db.all('SELECT name FROM media_review_routes WHERE cleanup=1'))
    for (const row of rows) {
      if (signal.aborted) return
      await this.removeSource(z.string().parse(row.name), AbortSignal.any([signal, AbortSignal.timeout(this.timeoutMs)])).catch(() => {
        if (!signal.aborted) process.emitWarning('素材中转副本暂未清理，将在下个周期重试。', { code: 'HUA_MEDIA_REVIEW_RELAY' })
      })
    }
    if (!signal.aborted) await this.storage.cleanup(signal)
  }

  async drain() {
    await Promise.allSettled(this.#removing.values())
  }

  #view(connection: ConnectionRecord) {
    return view(connection, connection.pluginVendor ? this.host.connections.selector?.vendors.resolve(connection)?.protocol : undefined)
  }

  #applicable(adapter: ReviewAdapter, connection: ConnectionRecord) {
    try {
      return connection.source === 'byok' && connection.enabled && connection.kind === 'video' && adapter.appliesTo(this.#view(connection))
    } catch {
      throw new ReviewError('space_unavailable')
    }
  }

  register(input: ReviewAdapter, relay?: MediaRelay) {
    const adapter = validateAdapter(input)
    const name = pluginNameKey(adapter.name)
    if (this.registrations.has(adapter.id) || [...this.registrations.values()].some(entry =>
      pluginNameKey(entry.adapter.name) === name)) throw new ReviewError('space_unavailable')
    const entry = { adapter, ...(relay && { relay, dedicated: validateRelay(adapter, relay) }), lifetime: new AbortController() }
    this.registrations.set(adapter.id, entry)
    return () => {
      if (this.registrations.get(adapter.id) !== entry) return
      this.registrations.delete(adapter.id)
      entry.lifetime.abort()
    }
  }

  all(): Binding[] {
    return this.host.database.read(db => db.all('SELECT * FROM media_review_bindings').map(row => bindingSchema.parse(row)))
  }

  settings(id: ConnectionId) {
    const connection = this.host.connections.list('video').find(item => item.id === id)
    const saved = this.all().find(item => item.connection_id === id)
    const adapters = [...this.registrations.values()].filter(entry => connection && this.#applicable(entry.adapter, connection))
      .map(({ dedicated, adapter: { id, name, helpUrl, instructions, settings, source, supports, reviews, limits, credential } }) =>
        structuredClone({ ...(dedicated && { dedicated }), id, name, helpUrl, instructions, settings, source, supports, reviews, limits, credential }))
    return {
      adapters,
      ...(adapters.some(item => item.source === 'url') && { storage: this.storage.settings() }),
      ...(saved?.shared && { shared: true }),
      ...(saved && {
        adapterId: saved.adapter, canRecheck: !!connection && saved.identity === identity(connection), values: values.parse(JSON.parse(saved.settings)),
        failure: saved.failure === pendingKey ? null : saved.failure,
        available: !!connection && this.matches(saved, connection) && adapters.some(item => item.id === saved.adapter),
      }),
    }
  }

  async replaceKey(previous: ConnectionRecord) {
    const id = previous.id
    const current = this.host.connections.list('video').find(item => item.id === id)
    const saved = this.all().find(item => item.connection_id === id)
    if (!current || !saved || saved.secrets || saved.identity !== identity(previous)
      || !current.secretRef || current.secretRef === previous.secretRef) return
    this.host.database.transaction(db => db.run(
      'UPDATE media_review_bindings SET identity=?,failure=?,updated_at=? WHERE connection_id=?',
      [identity(current), pendingKey, Date.now(), id]))
    this.#saving.get(id)?.abort()
    this.#saving.delete(id)
    await this.#checkKey(id, saved.adapter)
  }

  async resumeKeyChecks() {
    const pending = this.all().filter(row => row.failure === pendingKey && !this.#saving.has(row.connection_id))
    await Promise.all(pending.map(row => this.#checkKey(row.connection_id, row.adapter)))
  }

  async #checkKey(id: ConnectionId, adapterId: string) {
    if (this.registrations.get(adapterId)?.adapter.credential !== 'connection') return
    try {
      await this.configure(id, adapterId)
    } catch (error) {
      if (!(error instanceof ReviewError)) throw error
    }
  }

  matches(binding: Binding, connection: ConnectionRecord, waiting = false) {
    const adapter = this.registrations.get(binding.adapter)?.adapter
    return !binding.failure && connection.enabled && binding.identity === identity(connection)
      && (waiting || !adapter || this.#applicable(adapter, connection))
  }

  async configure(id: ConnectionId, adapterId: string, input?: Readonly<Record<string, string>>, createBucket = false, shared?: boolean) {
    const entry = this.registrations.get(adapterId)
    const record = this.host.connections.list('video').find(item => item.id === id)
    if (this.#saving.has(id) || !entry || !record || !this.#applicable(entry.adapter, record)) throw new ReviewError('space_unavailable')
    const old = this.all().find(item => item.connection_id === id)
    const { adapter, lifetime } = entry
    const selected = shared ?? (old?.adapter === adapterId && !!old.shared)
    if (selected && (adapter.source !== 'url' || createBucket)) throw new ReviewError('space_unavailable')
    const useShared = adapter.source === 'url' && (selected || (!entry.relay && (!this.fallback || !!this.storage.current())))
    if (useShared && !this.storage.current()) throw new ReviewError('source_unreachable')
    if (!input && (!old || old.adapter !== adapterId || old.identity !== identity(record))) throw new ReviewError('space_unavailable')
    const saving = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, saving.signal, AbortSignal.timeout(this.timeoutMs)])
    let ref = ''
    this.#saving.set(id, saving)
    let stored = false
    try {
      const saved = !input && old ? { ...values.parse(JSON.parse(old.settings)), ...await this.#secrets(old) } : {}
      const { settings, secrets } = resolveSettings(adapter, input ?? saved)
      const consent = adapter.settings.find(field => field.type === 'select' && field.createBucket)
      if (createBucket) {
        if (consent?.type !== 'select' || !consent.createBucket || (!input && old?.failure !== 'bucket_missing')) {
          throw new ReviewError('space_unavailable')
        }
        settings[consent.key] = consent.createBucket
      }
      const remoteSpace = checkedId(await untilAbort(signal, async () => {
        const transport = await this.#transport(record, adapter, signal)
        const context = { connection: this.#view(record), settings: { ...settings, ...secrets }, signal, transport }
        const result = await adapter.setup(context)
        signal.throwIfAborted()
        if (!useShared) await entry.relay?.setup(context)
        return result
      }), secrets)
      // 创建授权只适用于这一次检查，重新检查时不自动开通。
      if (consent?.type === 'select' && consent.default) settings[consent.key] = consent.default
      const space = JSON.stringify([remoteSpace, connectionSettings(record)])
      if (adapter.credential === 'own') {
        ref = !input && old ? old.secrets : 'HUA_REVIEW_' + uuidv7().replaceAll('-', '_').toUpperCase()
      }
      if (ref && ref !== old?.secrets) {
        await this.host.credentials.set(credentialRef(ref), JSON.stringify(secrets))
        stored = true
      }
      signal.throwIfAborted()
      if (!this.host.connections.list('video').some(item => identity(item) === identity(record) && this.#applicable(adapter, item))) throw new ReviewError('space_unavailable')
      const now = Date.now()
      this.host.database.transaction(db => {
        db.run(`INSERT INTO media_review_bindings(connection_id,adapter,identity,settings,secrets,space,shared,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(connection_id) DO UPDATE SET adapter=excluded.adapter,identity=excluded.identity,
          revision=revision+1,shared=excluded.shared,settings=excluded.settings,secrets=excluded.secrets,space=excluded.space,failure=NULL,updated_at=excluded.updated_at`,
        [id, adapterId, identity(record), JSON.stringify(settings), ref, space, Number(useShared), now, now])
      })
    } catch (error) {
      if (stored) await this.#forget(ref)
      const failure = safeFailure(error)
      if (!input && old && !saving.signal.aborted && !lifetime.signal.aborted
        && this.host.connections.list('video').some(item => item.enabled && identity(item) === identity(record))) {
        this.host.database.transaction(db => db.run(
          'UPDATE media_review_bindings SET failure=?,updated_at=? WHERE connection_id=? AND adapter=? AND identity=? AND secrets=?',
          [failure.failure, Date.now(), id, adapterId, old.identity, old.secrets]))
        this.host.changed?.()
      }
      throw failure
    } finally {
      if (this.#saving.get(id) === saving) {
        this.#saving.delete(id)
        if (lifetime.signal.aborted && this.registrations.has(adapterId)) this.host.changed?.()
      }
    }
    this.host.changed?.()
    if (old?.secrets && old.secrets !== ref) await this.#forget(old.secrets)
    return this.settings(id)
  }

  async #forget(ref: string) {
    if (this.host.database.read(db => db.get(`SELECT 1 FROM media_review_routes WHERE json_extract(binding,'$.secrets')=?
      UNION ALL SELECT 1 FROM media_review_bindings WHERE secrets=?`, [ref, ref]))) return
    try {
      await this.host.credentials.unset(credentialRef(ref))
    } catch {
      process.emitWarning('旧备案密钥未能从钥匙串清除，请检查钥匙串权限。', { code: 'HUA_MEDIA_REVIEW_KEYCHAIN' })
    }
  }

  async #transport(record: ConnectionRecord, adapter: ReviewAdapter, signal: AbortSignal) {
    // 生成路由会统一屏蔽凭据错误。只在本次连接检查中保留备案需要的类别。
    let failure: ReviewError | undefined
    const credentials: Pick<CredentialProvider, 'resolve'> = {
      resolve: async ref => {
        try {
          return await this.host.credentials.resolve(ref)
        } catch (error) {
          failure = credentialFailure(error)
          throw failure
        }
      },
    }
    try {
      return await reviewTransport(this.host.connections, credentials, record, adapter.credential, this.host.transport, signal)
    } catch {
      throw failure ?? new ReviewError('auth_failed')
    }
  }

  async open(binding: Binding, adapter: ReviewAdapter, signal: AbortSignal) {
    const record = this.host.connections.list('video').find(item => this.matches(binding, item))
    if (!record || !this.#applicable(adapter, record)) throw new ReviewError('space_unavailable')
    const secrets = await this.#secrets(binding)
    const fields = resolveSettings(adapter, { ...values.parse(JSON.parse(binding.settings)), ...secrets })
    const transport = await this.#transport(record, adapter, signal)
    signal.throwIfAborted()
    const [space] = spaceSchema.parse(JSON.parse(binding.space))
    const context: ReviewOperation = {
      connection: this.#view(record), settings: { ...fields.settings, ...fields.secrets }, space, transport, signal,
    }
    return { context, secrets }
  }

  async #secrets(binding: Binding) {
    let secrets: Record<string, string> = {}
    if (binding.secrets) {
      try {
        const result = await this.host.credentials.resolve(credentialRef(binding.secrets))
        if (!result || !['keychain', 'hua-encrypted'].includes(result.source)) throw new ReviewError('auth_failed')
        secrets = values.parse(JSON.parse(result.value))
      } catch (error) {
        throw credentialFailure(error)
      }
    }
    return secrets
  }
}
