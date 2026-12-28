/** 不覆盖已有内容的移动。node 的 rename 会替换同名文件，因此文件用硬链接发布，文件夹先排他新建占位。 */
import { constants } from 'node:fs'
import { chmod, copyFile, link, lstat, mkdir, open, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises'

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
 * @returns linked 表示两处是同一份文件，copied 表示之后写入原文件的内容不会出现在新位置。
 * 新位置已被占用时为 undefined，占用者不受影响。
 */
export async function place(from: string, to: string): Promise<'linked' | 'copied' | undefined> {
  try {
    await link(from, to)
    return 'linked'
  } catch (error) {
    if (codeOf(error) === 'EEXIST') return undefined
    if (!linkUnsupported.has(codeOf(error))) throw error
  }
  try {
    await copyFile(from, to, constants.COPYFILE_EXCL)
    return 'copied'
  } catch (error) {
    if (codeOf(error) === 'EEXIST') return undefined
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
 * 内容已有副本时删除文件。其他程序可能早已打开它，因此删除后再经句柄读一次，期间有写入就写回原路径。
 * @param path - 只有本次操作知道的路径，其他程序不会在此新建或替换文件。
 * @param kept - 已在别处保留的内容。
 * @returns 文件内容与副本不同时为 false，文件仍在原路径。
 */
export async function drop(path: string, kept: string | Uint8Array): Promise<boolean> {
  const copy = Buffer.from(kept)
  let last: Buffer
  let mode: number
  {
    await using file = await open(path)
    if (!(await file.readFile()).equals(copy)) return false
    await unlink(path)
    const { size, mode: bits } = await file.stat()
    mode = bits & 0o777
    last = Buffer.alloc(size)
    let length = 0
    while (length < size) {
      const { bytesRead } = await file.read(last, length, size - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    last = last.subarray(0, length)
  }
  if (last.equals(copy)) return true
  await writeFile(path, last, { flag: 'wx', mode })
  await chmod(path, mode)
  return false
}
