/** 共享中转按配置代次保留凭据，旧对象清理后才释放对应的密钥。 */
import { randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import { z } from 'zod'
import { credentialFailure, ReviewError, type MediaRelay } from './adapter.ts'
import type { ReviewHost } from './bindings.ts'
import { S3Client, StorageError } from './s3.ts'
import { destination, keys, relayInput, relayPresets, type Destination, type RelayCheck, type RelayWarning, type RelaySettings, type RelayInput } from './settings.ts'

function prefix(namespace: string) {
  return 'hua-relay/' + namespace + '/'
}
const stored = z.object({
  ref: z.string().regex(/^HUA_RELAY_[A-F0-9_]+$/),
  settings: z.string().transform(value => destination.parse(JSON.parse(value))),
  namespace: z.uuid(), local: z.number(), expiration: z.number(),
})
const network = new BlockList()
for (const [address, bits] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16],
  ['169.254.0.0', 16], ['100.64.0.0', 10], ['0.0.0.0', 8]] as const) network.addSubnet(address, bits)
network.addSubnet('::', 127, 'ipv6')
network.addSubnet('fc00::', 7, 'ipv6')
network.addSubnet('fe80::', 10, 'ipv6')

async function local(url: string) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '')
  if (/(^|\.)(localhost|local|internal|lan)$/.test(host)) return true
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => [])
  return addresses.some(({ address }) => network.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4'))
}

function base({ endpoint, bucket, style }: Destination) {
  return style === 'path' ? endpoint + '/' + bucket + '/' : 'https://' + bucket + '.' + new URL(endpoint).host + '/'
}

function failure(error: unknown): RelayCheck {
  if (error instanceof StorageError && error.reason !== 'conflict' && error.reason !== 'unsupported') {
    return { ok: false, failure: error.reason }
  }
  if (error instanceof ReviewError) {
    if (error.failure === 'auth_failed') return { ok: false, failure: 'credentials' }
    if (error.failure === 'permission_denied') return { ok: false, failure: 'permission' }
  }
  return { ok: false, failure: 'endpoint' }
}

function warnings(row: z.output<typeof stored>): RelayWarning[] {
  const result: RelayWarning[] = []
  if (row.local) result.push('private_network')
  if (!row.expiration) result.push('no_expiration')
  return result
}

/** 密钥仅交给独立的 S3 客户端，绝不使用注入备案连接密钥的传输层。 */
export class RelayStorage {
  #saving = false
  constructor(readonly host: ReviewHost, readonly timeoutMs: number) {}

  current() {
    const row = this.host.database.read(db => db.get('SELECT * FROM media_review_storage WHERE active=1'))
    return row && stored.parse(row)
  }

  settings(): RelaySettings {
    const row = this.current()
    return { presets: relayPresets(), warnings: row ? warnings(row) : [], ...(row && { saved: row.settings }) }
  }

  async configure(input: RelayInput, lifetime: AbortSignal): Promise<RelayCheck> {
    if (this.#saving) return { ok: false, failure: 'busy' }
    const parsed = relayInput.safeParse(input)
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0]
      return { ok: false, failure: field === 'bucket' ? 'bucket'
        : field === 'accessKeyId' || field === 'secretAccessKey' ? 'credentials' : 'endpoint' }
    }
    const { accessKeyId, secretAccessKey, ...settings } = parsed.data
    if (settings.style === 'virtual' && (isIP(new URL(settings.endpoint).hostname.replace(/^\[|\]$/g, '')) || settings.bucket.includes('.'))) {
      return { ok: false, failure: 'endpoint' }
    }
    const url = base(settings)
    const namespace = this.current()?.namespace ?? randomUUID()
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(this.timeoutMs)])
    const s3 = new S3Client({ signal, transport: this.host.transport }, parsed.data)
    this.#saving = true
    try {
      await s3.verifyPrivate(url)
      await s3.probe(url + prefix(namespace))
      const internal = await local(url)
      let expiration = true
      try {
        await s3.lifecycle(url, prefix(namespace), true, 'hua-' + namespace)
      } catch {
        expiration = false
      }
      signal.throwIfAborted()
      const ref = 'HUA_RELAY_' + randomUUID().replaceAll('-', '_').toUpperCase()
      try {
        await this.host.credentials.set(credentialRef(ref), JSON.stringify({ accessKeyId, secretAccessKey }))
        signal.throwIfAborted()
        this.host.database.transaction(db => {
          db.run('UPDATE media_review_storage SET active=0 WHERE active=1')
          db.run('INSERT INTO media_review_storage(ref,settings,namespace,local,expiration,active) VALUES(?,?,?,?,?,1)',
            [ref, JSON.stringify(settings), namespace, Number(internal), Number(expiration)])
        })
      } catch {
        await this.#forget(ref)
        return { ok: false, failure: 'save' }
      }
      await this.prune(signal)
      return { ok: true, settings: this.settings() }
    } catch (error) {
      return failure(error)
    } finally {
      this.#saving = false
    }
  }

  async #forget(ref: string) {
    try {
      await this.host.credentials.unset(credentialRef(ref))
      return true
    } catch {
      process.emitWarning('无法清除旧中转密钥，请检查凭据服务。', { code: 'HUA_MEDIA_REVIEW_KEYCHAIN' })
      return false
    }
  }

  async prune(signal: AbortSignal) {
    const obsolete = this.host.database.read(db => db.all(`SELECT * FROM media_review_storage WHERE active=0
      AND ref NOT IN (SELECT ref FROM media_review_objects)
      AND ref NOT IN (SELECT ref FROM media_review_routes WHERE ref IS NOT NULL)`))
    for (const row of obsolete) {
      const { ref } = stored.parse(row)
      if (signal.aborted) return
      if (!await this.#forget(ref)) continue
      signal.throwIfAborted()
      this.host.database.transaction(db => db.run('DELETE FROM media_review_storage WHERE ref=?', [ref]))
    }
  }

  #object(key: string) {
    const record = this.host.database.read(db => db.get(`SELECT s.*,o.object_id FROM media_review_objects o
      JOIN media_review_storage s ON s.ref=o.ref WHERE o.name=?`, [key]))
    return record && { ...stored.parse(record), id: z.uuid().parse(record.object_id) }
  }

  async #client(ref: string, region: string, signal: AbortSignal) {
    try {
      const result = await this.host.credentials.resolve(credentialRef(ref))
      if (!result || !['keychain', 'hua-encrypted'].includes(result.source)) throw new ReviewError('auth_failed')
      return new S3Client({ signal, transport: this.host.transport }, { region, ...keys.parse(JSON.parse(result.value)) })
    } catch (error) {
      throw credentialFailure(error)
    }
  }

  /** 重启或切换配置时仍按首次上传的存储定位对象。 */
  readonly relay: MediaRelay = {
    setup: () => this.current() ? Promise.resolve() : Promise.reject(new ReviewError('source_unreachable')),
    put: async ({ signal }, key, file) => {
      // 仅在厂商按名称确认未受理后才会再次上传。
      if (this.#object(key)) await this.remove(key, signal)
      signal.throwIfAborted()
      const pinned = this.host.database.read(db => db.get(`SELECT s.* FROM media_review_routes r
        JOIN media_review_storage s ON s.ref=r.ref WHERE r.name=? AND r.cleanup=0`, [key]))
      const row = pinned && stored.parse(pinned)
      if (!row) throw new ReviewError('source_unreachable')
      const id = randomUUID()
      this.host.database.transaction(db => db.run('INSERT INTO media_review_objects(name,ref,object_id) VALUES(?,?,?)', [key, row.ref, id]))
      const url = base(row.settings)
      const path = url + prefix(row.namespace)
      let uploading = false
      try {
        const s3 = await this.#client(row.ref, row.settings.region, signal)
        if (await s3.verifyPrivate(url)) await s3.probe(path)
        uploading = true
        return await s3.put(path, id, file, true)
      } catch (error) {
        if (!uploading || (error instanceof StorageError && error.reason === 'conflict')) this.#release(id)
        else this.#markCleanup(id)
        if (error instanceof ReviewError) throw error
        throw new ReviewError('source_unreachable')
      }
    },
    remove: async ({ signal }, key) => { await this.remove(key, signal) },
  }

  #release(id: string) {
    this.host.database.transaction(db => db.run('DELETE FROM media_review_objects WHERE object_id=?', [id]))
  }

  #markCleanup(id: string) {
    this.host.database.transaction(db => db.run('UPDATE media_review_objects SET cleanup=1 WHERE object_id=?', [id]))
  }

  async cleanup(lifetime: AbortSignal) {
    const rows = this.host.database.read(db => db.all(`SELECT name,object_id FROM media_review_objects WHERE cleanup=1
      AND name NOT IN (SELECT name FROM media_review_routes WHERE cleanup=1)`))
    for (const row of rows) {
      if (lifetime.aborted) return
      const key = z.string().parse(row.name)
      if (this.#object(key)?.id !== row.object_id) continue
      await this.remove(key, AbortSignal.any([lifetime, AbortSignal.timeout(this.timeoutMs)])).catch(() => {
        if (lifetime.aborted) return
        process.emitWarning('素材中转副本暂未清理，将在下个周期重试。', { code: 'HUA_MEDIA_REVIEW_RELAY' })
      })
    }
    if (!lifetime.aborted) await this.prune(lifetime)
  }

  readonly #deletions = new Map<string, Promise<boolean>>()

  async remove(key: string, signal: AbortSignal) {
    const row = this.#object(key)
    if (!row) return false
    const pending = this.#deletions.get(row.id)
    if (pending) return pending
    this.#markCleanup(row.id)
    const work = (async () => {
      const s3 = await this.#client(row.ref, row.settings.region, signal)
      signal.throwIfAborted()
      await s3.remove(base(row.settings) + prefix(row.namespace), row.id)
      signal.throwIfAborted()
      this.#release(row.id)
      return true
    })().finally(() => { this.#deletions.delete(row.id) })
    this.#deletions.set(row.id, work)
    return work
  }
}
