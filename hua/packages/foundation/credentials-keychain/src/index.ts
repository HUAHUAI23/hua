/** Host credential provider backed by Electron safeStorage and one encrypted file. */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type {} from '@deepseek-ai/dsh-typert-protocol'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { CredentialProvider, credentialRef, parseCredentialKey } from '@deepseek-ai/dsh-credentials'
import type {
  ApiKeyRecord,
  CredentialInfo,
  CredentialKey,
  CredentialRecord,
  CredentialRecordEntry,
  CredentialRecordInfo,
  CredentialRef,
  GrantRecord,
  ResolvedCredential,
} from '@deepseek-ai/dsh-credentials'
import Schema from '@deepseek-ai/schemastery'

const CHANNEL = 'hua-safe-storage'
const DOCUMENT_VERSION = 1
const FILE_MODE = 0o600
const DIRECTORY_MODE = 0o700
const LOCK_WAIT_MS = 30_000
const IPC_TIMEOUT_MS = 30_000

const KEYCHAIN_ERROR_MESSAGES = {
  HUA_KEYCHAIN_STORAGE_UNAVAILABLE: 'System secure storage is unavailable.',
  HUA_KEYCHAIN_DOCUMENT_INVALID: 'The encrypted credential document is invalid.',
  HUA_KEYCHAIN_CIPHERTEXT_INVALID: 'The encrypted credential document cannot be decrypted.',
  HUA_KEYCHAIN_OPERATION_FAILED: 'The credential operation failed.',
} as const

/** Stable failures raised by `@hua/credentials-keychain`. */
export type HuaKeychainErrorCode = keyof typeof KEYCHAIN_ERROR_MESSAGES

/**
 * Failure messages exclude plaintext, ciphertext and native exception details. A Remote method that lets this error
 * propagate, such as `connections.upsert` saving a key, delivers its `code` to the Client unchanged.
 */
export class HuaKeychainError extends HarnessError {
  override readonly code: HuaKeychainErrorCode
  /** Lets the Typert Gateway carry `code` across the Remote wire instead of `gateway/internal`. */
  readonly isDSHRemoteError: true = true
  /** No details: the Client acts on `code` alone. */
  readonly details: Readonly<Record<string, never>> = {}

  constructor(code: HuaKeychainErrorCode) {
    super(KEYCHAIN_ERROR_MESSAGES[code], code)
    this.name = 'HuaKeychainError'
    this.code = code
  }
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** Electron secure storage is unavailable, timed out or was denied, for example at a macOS keychain prompt. */
    HUA_KEYCHAIN_STORAGE_UNAVAILABLE: {}
    /** The encrypted credential document is invalid. */
    HUA_KEYCHAIN_DOCUMENT_INVALID: {}
    /** The encrypted credential document cannot be decrypted. */
    HUA_KEYCHAIN_CIPHERTEXT_INVALID: {}
    /** A credential read or write failed. */
    HUA_KEYCHAIN_OPERATION_FAILED: {}
  }
}

/** safeStorage operations supplied by Electron Main's private Host IPC. */
export interface SafeStorage {
  /** Encrypt one plaintext string in Electron Main. */
  encryptString(plaintext: string): Promise<Buffer>
  /** Decrypt ciphertext in Electron Main. */
  decryptString(ciphertext: Buffer): Promise<string>
}

/** Package configuration. */
export interface Config {
  /** Encrypted document path, defaulting to `$HUA_HOME/credentials.enc`. */
  path?: string
  /** Hua data directory used when `path` is omitted. */
  huaHome?: string
}

/** Schemastery validator for the Host provider. */
export const Config = Schema.object({ path: Schema.string(), huaHome: Schema.string() })

interface ResolvedConfig {
  readonly path: string
}

interface KeychainDocument {
  readonly version: 1
  readonly refs: Record<string, string>
  readonly records: Record<string, CredentialRecord>
}

interface PendingRequest {
  readonly resolve: (reply: unknown) => void
  readonly reject: (error: Error) => void
}

interface ProcessChannel extends NodeJS.EventEmitter {
  readonly connected: boolean
  send?(message: object, callback: (error: Error | null) => void): boolean
}

/** Default config resolution is explicit and keeps all data beneath HUA_HOME. */
export function resolveConfig(config: Config, env: NodeJS.ProcessEnv = process.env): ResolvedConfig {
  const home = resolve(config.huaHome || env.HUA_HOME || resolve(homedir(), '.hua'))
  return { path: resolve(config.path || join(home, 'credentials.enc')) }
}

/** One multiplexed client for Main's private safeStorage channel. */
export class DesktopSafeStorageClient implements SafeStorage {
  readonly #channel: ProcessChannel
  readonly #pending = new Map<string, PendingRequest>()
  #disposed = false

  /** @param channel - the Host's private process connection to Electron Main. */
  constructor(channel: ProcessChannel = process) {
    this.#channel = channel
    channel.on('message', this.#receive)
    channel.on('disconnect', this.#disconnect)
  }

  async encryptString(plaintext: string): Promise<Buffer> {
    const reply = await this.#request({ op: 'encrypt', plaintext })
    if (!isObject(reply) || reply.op !== 'encrypt' || typeof reply.ciphertext !== 'string') {
      throw new HuaKeychainError('HUA_KEYCHAIN_STORAGE_UNAVAILABLE')
    }
    const bytes = Buffer.from(reply.ciphertext, 'base64')
    if (bytes.length === 0 || bytes.toString('base64') !== reply.ciphertext) {
      throw new HuaKeychainError('HUA_KEYCHAIN_STORAGE_UNAVAILABLE')
    }
    return bytes
  }

  async decryptString(ciphertext: Buffer): Promise<string> {
    const reply = await this.#request({ op: 'decrypt', ciphertext: ciphertext.toString('base64') })
    if (!isObject(reply) || reply.op !== 'decrypt' || typeof reply.plaintext !== 'string') {
      throw new HuaKeychainError('HUA_KEYCHAIN_STORAGE_UNAVAILABLE')
    }
    return reply.plaintext
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.#channel.off('message', this.#receive)
    this.#channel.off('disconnect', this.#disconnect)
    for (const pending of this.#pending.values()) pending.reject(new HuaKeychainError('HUA_KEYCHAIN_STORAGE_UNAVAILABLE'))
    this.#pending.clear()
  }

  readonly #disconnect = (): void => { this.dispose() }

  readonly #receive = (message: unknown): void => {
    if (!isObject(message) || message.type !== CHANNEL || typeof message.requestId !== 'string') return
    const pending = this.#pending.get(message.requestId)
    if (!pending) return
    this.#pending.delete(message.requestId)
    const result = message.result
    if (isObject(result) && result.op === 'error') {
      const code = result.code === 'SAFE_STORAGE_DECRYPT_FAILED'
        ? 'HUA_KEYCHAIN_CIPHERTEXT_INVALID'
        : result.code === 'SAFE_STORAGE_ENCRYPT_FAILED'
          ? 'HUA_KEYCHAIN_OPERATION_FAILED'
          : 'HUA_KEYCHAIN_STORAGE_UNAVAILABLE'
      pending.reject(new HuaKeychainError(code))
    }
    else pending.resolve(result)
  }

  async #request(request: Readonly<Record<string, string>>): Promise<unknown> {
    if (this.#disposed || !this.#channel.connected || this.#channel.send === undefined) {
      throw new HuaKeychainError('HUA_KEYCHAIN_STORAGE_UNAVAILABLE')
    }
    const requestId = randomUUID()
    diagnostic(`safe-storage ${request.op} request started`)
    const reply = new Promise<unknown>((resolveReply, rejectReply) => {
      this.#pending.set(requestId, { resolve: resolveReply, reject: rejectReply })
    })
    const unavailable = (): void => {
      this.#pending.get(requestId)?.reject(new HuaKeychainError('HUA_KEYCHAIN_STORAGE_UNAVAILABLE'))
    }
    const timer = setTimeout(unavailable, IPC_TIMEOUT_MS)
    try {
      this.#channel.send({ type: CHANNEL, requestId, request }, error => {
        if (error !== null) unavailable()
      })
    } catch (_sendFailed) {
      unavailable()
    }
    try {
      const result = await reply
      diagnostic(`safe-storage ${request.op} request completed`)
      return result
    } finally {
      clearTimeout(timer)
      this.#pending.delete(requestId)
    }
  }
}

/** Credential provider storing one complete encrypted document under HUA_HOME. */
export class KeychainCredentialProvider extends CredentialProvider {
  static Config = Config

  private readonly config: ResolvedConfig
  private readonly storage: SafeStorage
  private operations: Promise<void> = Promise.resolve()

  constructor(ctx: Context, config: Config, storage: SafeStorage = new DesktopSafeStorageClient()) {
    super(ctx)
    this.config = resolveConfig(config)
    this.storage = storage
  }

  override async resolve(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    const value = (await this.readDocument()).refs[ref]
    return value === undefined ? undefined : { value, source: 'keychain' }
  }

  override async describe(ref: CredentialRef): Promise<CredentialInfo> {
    const value = (await this.readDocument()).refs[ref]
    return value === undefined
      ? { configured: false, writable: true }
      : { configured: true, source: 'keychain', writable: true, masked: maskCredential(value) }
  }

  override async set(ref: CredentialRef, value: string): Promise<void> {
    if (value.length === 0) throw new HuaKeychainError('HUA_KEYCHAIN_OPERATION_FAILED')
    await this.mutate(current => ({ ...current, refs: { ...current.refs, [ref]: value } }))
    this.notifyUpdated(ref)
  }

  override async unset(ref: CredentialRef): Promise<void> {
    const changed = await this.mutate(current => {
      if (!Object.hasOwn(current.refs, ref)) return current
      const refs = Object.fromEntries(Object.entries(current.refs).filter(([storedRef]) => storedRef !== ref))
      return { ...current, refs }
    })
    if (changed) this.notifyUpdated(ref)
  }

  override async readRecord(key: CredentialKey): Promise<CredentialRecord | undefined> {
    return (await this.readDocument()).records[key]
  }

  override async describeRecord(key: CredentialKey): Promise<CredentialRecordInfo> {
    const record = (await this.readDocument()).records[key]
    return record === undefined ? { configured: false, writable: true } : { configured: true, kind: record.kind, writable: true }
  }

  override async listRecords(): Promise<readonly CredentialRecordEntry[]> {
    const records = (await this.readDocument()).records
    return Object.entries(records).map(([key, record]) => ({ key: parseCredentialKey(key), kind: record.kind }))
  }

  override async modifyRecord(
    key: CredentialKey,
    mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    let result: CredentialRecord | undefined
    const changed = await this.mutate(async current => {
      const existing = current.records[key]
      let next: CredentialRecord | undefined
      try {
        next = await mutate(existing)
      } catch (_mutationFailed) {
        throw new HuaKeychainError('HUA_KEYCHAIN_OPERATION_FAILED')
      }
      if (next === undefined) { result = existing; return current }
      assertSafeRecord(next)
      result = next
      return { ...current, records: { ...current.records, [key]: next } }
    })
    if (changed) this.notifyRecordUpdated(key)
    return result
  }

  override async deleteRecord(key: CredentialKey): Promise<void> {
    const changed = await this.mutate(current => {
      if (!Object.hasOwn(current.records, key)) return current
      const records = Object.fromEntries(Object.entries(current.records).filter(([storedKey]) => storedKey !== key))
      return { ...current, records }
    })
    if (changed) this.notifyRecordUpdated(key)
  }

  private async mutate(change: (current: KeychainDocument) => KeychainDocument | Promise<KeychainDocument>): Promise<boolean> {
    let changed = false
    const operation = this.operations.then(async () => {
      await mkdir(dirname(this.config.path), { recursive: true, mode: DIRECTORY_MODE })
      await withFileLock(this.config.path, async () => {
        const current = await this.readDocument()
        const next = await change(current)
        if (next === current) return
        const plaintext = JSON.stringify(next)
        let ciphertext: Buffer
        try {
          ciphertext = await this.storage.encryptString(plaintext)
        } catch (error) {
          if (error instanceof HuaKeychainError) throw error
          throw new HuaKeychainError('HUA_KEYCHAIN_OPERATION_FAILED')
        }
        await writeFileAtomic(this.config.path, ciphertext, { mode: FILE_MODE, dirMode: DIRECTORY_MODE })
        changed = true
      }, { waitMs: LOCK_WAIT_MS })
    })
    this.operations = operation.then(() => undefined, () => undefined)
    await operation
    return changed
  }

  private async readDocument(): Promise<KeychainDocument> {
    let ciphertext: Buffer
    try {
      ciphertext = await readFile(this.config.path)
    } catch (error) {
      if (isMissing(error)) return emptyDocument()
      throw new HuaKeychainError('HUA_KEYCHAIN_OPERATION_FAILED')
    }
    if (ciphertext.length === 0) throw new HuaKeychainError('HUA_KEYCHAIN_CIPHERTEXT_INVALID')
    let plaintext: string
    try {
      plaintext = await this.storage.decryptString(ciphertext)
    } catch (error) {
      if (error instanceof HuaKeychainError) throw error
      throw new HuaKeychainError('HUA_KEYCHAIN_CIPHERTEXT_INVALID')
    }
    try {
      return parseDocument(plaintext)
    } catch (_invalidDocument) {
      throw new HuaKeychainError('HUA_KEYCHAIN_DOCUMENT_INVALID')
    }
  }
}

/** Plugin name used in the Desktop Host profile. */
export const name = 'hua-credentials-keychain'

/** Register the provider and reject loading outside the private Host IPC process. */
export function apply(ctx: Context, config: Config): void {
  diagnostic('provider startup started')
  if (!process.connected || process.send === undefined) throw new HuaKeychainError('HUA_KEYCHAIN_STORAGE_UNAVAILABLE')
  const storage = new DesktopSafeStorageClient()
  new KeychainCredentialProvider(ctx, config, storage)
  ctx.effect(() => () => { storage.dispose() }, 'hua-credentials-keychain.safe-storage')
  diagnostic('provider startup completed')
}

function diagnostic(message: string): void {
  if (process.env.DSH_DESKTOP_HOST_STDERR === '1') process.stderr.write(`hua keychain: ${message}\n`)
}

function dictionary<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>
}

function emptyDocument(): KeychainDocument {
  return { version: DOCUMENT_VERSION, refs: dictionary<string>(), records: dictionary<CredentialRecord>() }
}

function parseDocument(text: string): KeychainDocument {
  const value: unknown = JSON.parse(text)
  if (!isObject(value) || Object.keys(value).some(key => key !== 'version' && key !== 'refs' && key !== 'records')
    || value.version !== DOCUMENT_VERSION || !isObject(value.refs) || !isObject(value.records)) {
    throw new TypeError('Invalid encrypted credential document')
  }
  const { refs, records } = emptyDocument()
  for (const [key, secret] of Object.entries(value.refs)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof secret !== 'string' || secret.length === 0) {
      throw new TypeError('Invalid encrypted credential document')
    }
    refs[key] = secret
  }
  for (const [key, record] of Object.entries(value.records)) {
    parseCredentialKey(key)
    records[key] = parseRecord(record)
  }
  return { version: DOCUMENT_VERSION, refs, records }
}

function assertSafeRecord(record: CredentialRecord): void {
  if (record.kind === 'api-key') {
    const value = record
    if (Object.keys(value).some(key => key !== 'kind' && key !== 'key' && key !== 'env')) throw new TypeError('Invalid credential record')
    if (value.key === '') throw new TypeError('Invalid credential record')
    if (value.key !== undefined && typeof value.key !== 'string') throw new TypeError('Invalid credential record')
    if (value.env !== undefined) {
      if (!isObject(value.env)) throw new TypeError('Invalid credential record')
      for (const [name, entry] of Object.entries(value.env)) {
        credentialRef(name)
        if (typeof entry !== 'string' || entry.length === 0) throw new TypeError('Invalid credential record')
      }
    }
    return
  }
  if (Object.keys(record).some(key => key !== 'kind' && key !== 'payload') || !('payload' in record)) {
    throw new TypeError('Invalid credential record')
  }
  assertJsonValue(record.payload, new Set())
}

function parseRecord(value: unknown): CredentialRecord {
  if (!isObject(value)) throw new TypeError('Invalid encrypted credential document')
  if (value.kind === 'grant') {
    if (Object.keys(value).length !== 2 || !('payload' in value)) throw new TypeError('Invalid encrypted credential document')
    const record: GrantRecord = { kind: 'grant', payload: value.payload }
    assertSafeRecord(record)
    return record
  }
  if (value.kind !== 'api-key' || Object.keys(value).some(key => key !== 'kind' && key !== 'key' && key !== 'env')) {
    throw new TypeError('Invalid encrypted credential document')
  }
  if (value.key !== undefined && typeof value.key !== 'string') throw new TypeError('Invalid encrypted credential document')
  let env: Record<string, string> | undefined
  if (value.env !== undefined) {
    if (!isObject(value.env)) throw new TypeError('Invalid encrypted credential document')
    env = dictionary<string>()
    for (const [key, entry] of Object.entries(value.env)) {
      if (typeof entry !== 'string') throw new TypeError('Invalid encrypted credential document')
      env[key] = entry
    }
  }
  const record: ApiKeyRecord = {
    kind: 'api-key',
    ...typeof value.key === 'string' ? { key: value.key } : {},
    ...env === undefined ? {} : { env },
  }
  assertSafeRecord(record)
  return record
}

function assertJsonValue(value: unknown, ancestors: Set<object>): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number' && Number.isFinite(value)) return
  if (typeof value !== 'object') throw new TypeError('Invalid credential record payload')
  if (ancestors.has(value)) throw new TypeError('Invalid credential record payload')
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError('Invalid credential record payload')
  }
  ancestors.add(value)
  for (const child of Object.values(value)) assertJsonValue(child, ancestors)
  ancestors.delete(value)
}

function maskCredential(value: string): string {
  const characters = Array.from(value)
  const separator = characters.findIndex(character => character === '-' || character === '_') + 1
  const hidden = characters.length - separator - 5 - 4
  return hidden < 8 ? '•'.repeat(characters.length)
    : `${characters.slice(0, separator + 5).join('')}${'•'.repeat(hidden)}${characters.slice(-4).join('')}`
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}
