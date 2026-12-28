/** 浏览器与非交互命令行共享的加密存储。来源记录参与认证，任何读取失败都不能触发初始化。 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { HuaKeychainError } from './errors.ts'
import { systemKeychain, type SystemKeychain } from './system-keychain.ts'

const MODE = { mode: 0o600, dirMode: 0o700 }
const PENDING = 'v1:keychain:pending'
const IV_BYTES = 12
const TAG_BYTES = 16
const KEY_BYTES = 32

/** 只向已登录的所有者提示保护方式，不返回路径、密钥标识或密文。 */
export type StorageStatus = 'keychain' | 'file' | 'consent' | 'recovery'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 浏览器版登录管理页的凭据保护设置。 */
    huaCredentialStorage: {
      /** 查询实际保护方式，只有确认服务不存在时返回 consent。 */
      status(): Promise<StorageStatus>
      /** 用户同意后，在凭据写锁内重新检查，且只能首次创建。 */
      enableFile(): Promise<void>
    }
  }
}

function recovery(): never {
  throw new HuaKeychainError('HUA_KEYCHAIN_RECOVERY_REQUIRED')
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    return recovery()
  }
}

function fingerprint(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex')
}

async function checkFolder(folder: string): Promise<void> {
  const info = await lstat(folder)
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o7777) !== MODE.dirMode) recovery()
}

async function readKey(path: string): Promise<Buffer> {
  await checkFolder(dirname(path))
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o7777) !== MODE.mode
      || info.nlink !== 1 || info.size !== KEY_BYTES) recovery()
    const key = await file.readFile()
    if (key.length !== KEY_BYTES) recovery()
    return key
  } finally {
    await file.close()
  }
}

interface Master {
  key: Buffer
  source: string
  kind: 'keychain' | 'file'
}

function encrypt(plaintext: string, master: Master): Buffer {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', master.key, iv)
  cipher.setAAD(Buffer.from(master.source))
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body])
}

function decrypt(ciphertext: Buffer, master: Master): string {
  const start = IV_BYTES + TAG_BYTES
  if (ciphertext.length <= start) recovery()
  const decipher = createDecipheriv('aes-256-gcm', master.key, ciphertext.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES })
  decipher.setAAD(Buffer.from(master.source))
  decipher.setAuthTag(ciphertext.subarray(IV_BYTES, start))
  return Buffer.concat([decipher.update(ciphertext.subarray(start)), decipher.final()]).toString('utf8')
}

/** 所有写入由同一 credentials.enc 文件锁串行化。每次操作重新检查主密钥，不缓存授权。 */
export class ServerStorage {
  private readonly marker: string

  constructor(
    private readonly path: string,
    private readonly runtime: 'web' | 'cli',
    private readonly keychain: SystemKeychain = systemKeychain,
    private readonly keyPath = join(homedir(), '.config', 'hua-web', 'master.key'),
  ) {
    this.marker = join(dirname(path), 'credentials.source')
  }

  private async source(): Promise<string | undefined> {
    if (!await exists(this.marker)) return undefined
    return readFile(this.marker, 'utf8')
  }

  private async load(source: string | undefined): Promise<Master> {
    if (!source || !/^v1:(keychain|file):[0-9a-f]{64}$/u.test(source)) recovery()
    const id = source.slice(-64)
    const kind = source.startsWith('v1:file:') ? 'file' : 'keychain'
    let key: Buffer
    if (kind === 'file') {
      key = await readKey(this.keyPath)
    } else {
      const value = await this.keychain.load(id)
      if (!/^[0-9a-f]{64}$/u.test(value)) recovery()
      key = Buffer.from(value, 'hex')
    }
    if (fingerprint(key) !== id) recovery()
    return { source, kind, key }
  }

  /** 密文丢失或存在悬空链接时禁止写入。仅尚未完成的首次钥匙串授权可重试。 */
  async checkEmpty(): Promise<void> {
    try {
      const source = await this.source()
      if ((source !== undefined && source !== PENDING) || await exists(this.path)) recovery()
    } catch {
      recovery()
    }
  }

  /** @returns 已确认的来源或需要用户采取的操作。 */
  async status(): Promise<StorageStatus> {
    try {
      const source = await this.source()
      if (source === undefined && !await exists(this.path)) {
        if (await this.keychain.available()) return 'keychain'
        return await exists(this.keyPath) ? 'recovery' : 'consent'
      }
      const master = await this.load(source)
      decrypt(await readFile(this.path), master)
      return master.kind
    } catch {
      return 'recovery'
    }
  }

  /**
   * @param empty - 空凭据文档。授权后立即创建密文，以便重启时检查完整性。
   * @param waitMs - 与凭据修改操作共用的锁等待期限。
   */
  async enableFile(empty: string, waitMs: number): Promise<void> {
    try {
      if (this.runtime !== 'web') recovery()
      await mkdir(dirname(this.path), { recursive: true, mode: MODE.dirMode })
      await withFileLock(this.path, async () => {
        if (await this.status() !== 'consent') recovery()
        const folder = dirname(this.keyPath)
        await mkdir(folder, { recursive: true, mode: MODE.dirMode })
        await checkFolder(folder)
        const key = randomBytes(KEY_BYTES)
        await writeFile(this.keyPath, key, { mode: MODE.mode, flag: 'wx' })
        const source = 'v1:file:' + fingerprint(key)
        const master = await this.load(source)
        await writeFile(this.marker, source, { mode: MODE.mode, flag: 'wx' })
        await writeFileAtomic(this.path, encrypt(empty, master), MODE)
      }, { waitMs })
    } catch {
      recovery()
    }
  }

  private async initialize(pending: boolean): Promise<Master> {
    if (this.runtime === 'cli') throw new HuaKeychainError('HUA_KEYCHAIN_CLI_UNAVAILABLE')
    if (!pending) {
      if (!await this.keychain.available()) throw new HuaKeychainError('HUA_KEYCHAIN_SETUP_REQUIRED')
      // 授权被拒绝或进程中断后，只能重新请求钥匙串，不能改选文件。
      await writeFile(this.marker, PENDING, { mode: MODE.mode, flag: 'wx' })
    }
    const key = randomBytes(KEY_BYTES)
    const id = fingerprint(key)
    await this.keychain.save(id, key.toString('hex'))
    const master = await this.load('v1:keychain:' + id)
    await writeFileAtomic(this.marker, master.source, MODE)
    return master
  }

  /**
   * @param plaintext - 写锁内已合并的凭据文档。
   * @returns 带独立随机数和认证标签的密文。
   */
  async encryptString(plaintext: string): Promise<Buffer> {
    try {
      const source = await this.source()
      if (await exists(this.path)) return encrypt(plaintext, await this.load(source))
      if (source !== undefined && source !== PENDING) recovery()
      return encrypt(plaintext, await this.initialize(source === PENDING))
    } catch (error) {
      if (error instanceof HuaKeychainError) throw error
      return recovery()
    }
  }

  /**
   * @param ciphertext - 已有文档的完整密文。
   * @returns 仅在认证通过后返回明文。
   */
  async decryptString(ciphertext: Buffer): Promise<string> {
    try {
      return decrypt(ciphertext, await this.load(await this.source()))
    } catch {
      return recovery()
    }
  }
}
