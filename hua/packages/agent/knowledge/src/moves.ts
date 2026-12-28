/** 不覆盖已有内容的移动。node 的 rename 会替换同名文件，因此文件用硬链接发布，文件夹先排他新建占位。 */
import { constants } from 'node:fs'
import { copyFile, link, lstat, mkdir, readFile, rename, rmdir } from 'node:fs/promises'

/**
 * @param error - 捕获的错误。
 * @returns 系统或文件服务的错误代码。
 */
export function codeOf(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

/**
 * @param path - 绝对路径。
 * @returns 目录项信息，不跟随符号链接。不存在时返回 undefined。
 */
export async function info(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    const code = codeOf(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined
    throw error
  }
}

/** 磁盘不支持硬链接时的错误代码，因平台和文件系统而异。 */
const linkUnsupported = new Set<unknown>(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK', 'EISDIR'])

/**
 * 让文件同时出现在新位置，原位置保留。
 * @param from - 已有文件。
 * @param to - 新位置，上级文件夹须已存在。
 * @returns 新位置已被占用时为 false，占用者不受影响。
 */
export async function place(from: string, to: string): Promise<boolean> {
  try {
    await link(from, to)
    return true
  } catch (error) {
    if (codeOf(error) === 'EEXIST') return false
    if (!linkUnsupported.has(codeOf(error))) throw error
  }
  try {
    await copyFile(from, to, constants.COPYFILE_EXCL)
    return true
  } catch (error) {
    if (codeOf(error) === 'EEXIST') return false
    throw error
  }
}

/**
 * 移动整个文件夹。
 * @param from - 已有文件夹。
 * @param to - 新位置，上级文件夹须已存在。
 * @returns 新位置已被占用时为 false，两边都不受影响。
 */
export async function moveFolder(from: string, to: string): Promise<boolean> {
  // Windows 的 rename 不会替换已有文件夹。其他系统会替换空文件夹，占位后别人放入内容时改为报错。
  const reserve = process.platform !== 'win32'
  if (reserve) {
    try {
      await mkdir(to)
    } catch (error) {
      if (codeOf(error) === 'EEXIST') return false
      throw error
    }
  }
  try {
    await rename(from, to)
    return true
  } catch (error) {
    if (!reserve) {
      if (await info(to)) return false
      throw error
    }
    try {
      await rmdir(to)
    } catch (_error) {
      // 占位中已有其他程序的内容，保留。
    }
    const code = codeOf(error)
    if (code === 'ENOTEMPTY' || code === 'EEXIST' || code === 'ENOTDIR') return false
    throw error
  }
}

/**
 * @param path - 文件的绝对路径。
 * @param text - 期望的正文。
 * @returns 磁盘内容与正文逐字节相同时为 true。
 */
export async function matches(path: string, text: string): Promise<boolean> {
  return (await readFile(path)).equals(Buffer.from(text))
}

/**
 * @param a - 文件的绝对路径。
 * @param b - 另一个文件的绝对路径。
 * @returns 两处是同一份文件或内容相同时为 true。
 */
export async function same(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([lstat(a), lstat(b)])
  return (left.ino === right.ino && left.dev === right.dev) || (await readFile(a)).equals(await readFile(b))
}
