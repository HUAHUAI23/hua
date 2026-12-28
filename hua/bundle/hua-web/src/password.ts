/** 个人浏览器版的密码记录。目录一旦存在，缺少记录也不能重新开放首次设密。 */
import { argon2, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// 仓库的 Node 22 类型尚未收录运行时 Node 24.7 增加的异步接口。
declare module 'node:crypto' {
  function argon2(
    algorithm: 'argon2id',
    params: { message: string; nonce: Buffer; memory: number; passes: number; parallelism: number; tagLength: number },
    callback: (error: Error | null, result: Buffer) => void,
  ): void
}

const FORMAT = /^argon2id-v1:([a-f0-9]{32}):([a-f0-9]{64})$/u

/** 密码长度要求也用于终端重置。 */
export const passwordHint = '请设置 12 至 256 个字符的密码'

/**
 * @param value - 原样保留空格的密码。
 * @returns 是否在可接受长度内。
 */
export function validPassword(value: string): boolean {
  const length = [...value].length
  return length >= 12 && length <= 256
}

function digest(message: string, nonce: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2('argon2id', { message, nonce, memory: 65536, passes: 3, parallelism: 1, tagLength: 32 },
      (error, result) => error ? reject(error) : resolve(result))
  })
}

/**
 * @param home - 实例数据目录。
 * @returns 已验证格式的记录，只有从未设密时返回 undefined。
 */
export function readPassword(home: string): string | undefined {
  const folder = join(home, 'web-auth')
  if (!existsSync(folder)) return undefined
  const record = readFileSync(join(folder, 'password'), 'utf8')
  if (!FORMAT.test(record)) throw new Error('登录记录损坏，请停服后用 --reset-password 重设')
  return record
}

/**
 * @param record - 已保存的摘要。
 * @param password - 本次提交的密码。
 * @returns 是否匹配。
 */
export async function matches(record: string, password: string): Promise<boolean> {
  const [, salt, hash] = FORMAT.exec(record)!
  return timingSafeEqual(Buffer.from(hash!, 'hex'), await digest(password, Buffer.from(salt!, 'hex')))
}

/**
 * @param home - 实例数据目录。
 * @param password - 已校验长度的新密码。
 * @param previous - 初始化使用 undefined，改密使用原记录，停服重置使用 reset。
 * @returns 落盘后的新记录。并发初始化和过时的改密操作失败时保留已有记录。
 */
export async function savePassword(home: string, password: string, previous: string | undefined): Promise<string> {
  const salt = randomBytes(16)
  const hash = await digest(password, salt)
  const record = `argon2id-v1:${salt.toString('hex')}:${hash.toString('hex')}`
  const folder = join(home, 'web-auth')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  if (previous === undefined) mkdirSync(folder, { mode: 0o700 })
  if (previous === 'reset') mkdirSync(folder, { recursive: true, mode: 0o700 })
  const file = join(folder, 'password')
  const temporary = join(folder, 'password.tmp')
  // 停服恢复也处理上次意外中断留下的临时文件。
  if (previous === 'reset') rmSync(temporary, { force: true })
  writeFileSync(temporary, record, { mode: 0o600, flag: 'wx', flush: true })
  try {
    if (previous !== undefined && previous !== 'reset' && previous !== readPassword(home)) {
      throw new Error('登录记录已变更，请重新登录')
    }
    renameSync(temporary, file)
  } finally {
    rmSync(temporary, { force: true })
  }
  return record
}
