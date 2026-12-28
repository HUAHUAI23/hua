/** 知识库页面的文件操作。正文写入沿用底座文件服务的版本检查和写锁，与助手的文件工具互斥。 */
import { lstat, mkdir, open, readdir, rename, rmdir, stat } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { FsVersion } from '@deepseek-ai/dsh-fs'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@hua/canvas'
import { watch } from 'chokidar'
import { directory, textFile, walk } from './catalog.ts'
import { safeName } from './names.ts'
import type {
  KnowledgeDeleted, KnowledgeDraft, KnowledgeEntry, KnowledgeFiles, KnowledgeMatch, KnowledgeMatches, KnowledgeSaved,
  KnowledgeText, KnowledgeTree, KnowledgeVersion, KnowledgeScope,
} from './types.ts'

const trashFolder = directory + '/.trash'

/** 页面读写资料的上限，由插件配置提供。 */
export interface KnowledgeLimits {
  readonly maxScanEntries: number
  readonly maxFileBytes: number
  readonly maxSearchResults: number
}

function codeOf(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

async function info(path: string) {
  try {
    return await lstat(path)
  } catch (error) {
    const code = codeOf(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined
    throw error
  }
}

function parent(path: string): string {
  return path.slice(0, path.lastIndexOf('/'))
}

function base(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

function splitName(name: string): [stem: string, extension: string] {
  const extension = /\.(?:md|txt)$/iu.exec(name)?.[0] ?? ''
  return [name.slice(0, name.length - extension.length), extension]
}

function invalidPath(): RemoteError {
  return new RemoteError('knowledge/invalid-path', '路径不在知识库内。', {})
}

function missing(): RemoteError {
  return new RemoteError('knowledge/missing', '文件或文件夹已不存在。', {})
}

function exists(): RemoteError {
  return new RemoteError('knowledge/exists', '同一位置已有同名的文件或文件夹。', {})
}

/** 权限不足、磁盘已满等系统错误带着原因返回界面。 */
function failure(error: unknown): unknown {
  const code = codeOf(error)
  if (typeof code !== 'string' || error instanceof RemoteError) return error
  if (code === 'ENOENT' || code === 'FS_NOT_FOUND') return missing()
  if (code === 'FS_NOT_REGULAR_FILE') return invalidPath()
  if (/^(?:E[A-Z]+|FS_[A-Z_]+)$/u.test(code)) return new RemoteError('knowledge/io', code, {}, { cause: error })
  return error
}

/** 按工作区提供「知识库」文件夹的浏览、编辑、整理、恢复和变化通知。 */
export class KnowledgeFilesController extends TypertRemoteService implements KnowledgeFiles {
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'canvas', 'fs']

  private queue: Promise<unknown> = Promise.resolve()
  private readonly stopping = new AbortController()

  constructor(ctx: Context, private readonly limits: KnowledgeLimits) {
    super(ctx, 'knowledgeFiles')
    ctx.effect(() => () => { this.stopping.abort() }, 'knowledge: watchers')
  }

  private async workspace(scope: KnowledgeScope): Promise<string> {
    const path = this.ctx.canvas.workspaces?.().find(item => item.projectId === scope.projectId)?.path
    const found = path && await stat(path).catch((_error: unknown) => {
      // 目录已移走或无权访问时按工作区不可用处理。
    })
    if (!path || !found || !found.isDirectory()) {
      throw new RemoteError('knowledge/workspace-unavailable', '找不到这个工作区的文件夹。', {})
    }
    return path
  }

  /** 逐级拒绝越界路径、隐藏目录和符号链接，返回绝对路径。最后一级可以不存在。 */
  private async locate(workspace: string, path: string, inTrash = false): Promise<string> {
    const parts = path.split('/')
    const visible = inTrash ? parts.slice(2) : parts
    if (parts[0] !== directory || (inTrash && (parts[1] !== '.trash' || parts.length < 4))
      || visible.some(part => !part || part.startsWith('.') || part.includes('\0') || (sep === '\\' && /[\\:]/u.test(part)))) {
      throw invalidPath()
    }
    let current = workspace
    for (const part of parts.slice(0, -1)) {
      current = join(current, part)
      const item = await info(current)
      if (item && !item.isDirectory()) throw invalidPath()
    }
    const target = join(current, parts.at(-1) ?? '')
    if (parts.length === 1 && (await info(target))?.isDirectory() === false) throw invalidPath()
    return target
  }

  /** 移动、删除、新建依次执行，避免两个操作同时占用一个名称。 */
  private change<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation).catch((error: unknown) => { throw failure(error) })
    this.queue = result.catch((_error: unknown) => {
      // 失败已返回给发起操作的界面，后续操作继续执行。
    })
    return result
  }

  /** 在文件夹中找一个未占用的名称。 */
  private async free(workspace: string, folder: string, name: string, isFile: boolean): Promise<string> {
    const [stem, extension] = isFile ? splitName(name) : [name, '']
    for (let n = 1; ; n++) {
      const path = `${folder}/${n === 1 ? stem : `${stem} (${String(n)})`}${extension}`
      if (!await info(await this.locate(workspace, path))) return path
    }
  }

  private async text(path: string, signal?: AbortSignal): Promise<KnowledgeText> {
    const { fs } = this.ctx
    if (!(await info(path))?.isFile()) throw missing()
    const target = await fs.resolve(path, signal && { signal })
    const found = await fs.stat(target, signal)
    if (!found) throw missing()
    const limit = this.limits.maxFileBytes
    if ((found.size ?? 0) > limit) throw new RemoteError('knowledge/too-large', '文件过大，请用外部编辑器打开。', { limit })
    const bytes = await fs.readBytes(target, signal, limit)
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch (_error) {
      // 其他编码按 UTF-8 写回会损坏原文，因此不打开。
      throw new RemoteError('knowledge/not-text', '文件不是 UTF-8 文本。', {})
    }
    if (text.includes('\0')) throw new RemoteError('knowledge/not-text', '文件不是 UTF-8 文本。', {})
    return { text, version: brandString<KnowledgeVersion>(found.version) }
  }

  /** @param scope - 工作区。 @param signal - 取消信号。 @returns 文件夹和资料。 */
  @Remote
  async list(scope: KnowledgeScope, signal: AbortSignal): Promise<KnowledgeTree> {
    const workspace = await this.workspace(scope)
    try {
      const entries: KnowledgeEntry[] = []
      const scan = walk(workspace, this.limits.maxScanEntries, signal)
      for (;;) {
        const next = await scan.next()
        if (next.done) return { entries, truncated: next.value }
        entries.push(next.value)
      }
    } catch (error) {
      throw failure(error)
    }
  }

  /** @param scope - 工作区。 @param path - 资料路径。 @param signal - 取消信号。 @returns 全文与版本。 */
  @Remote
  async read(scope: KnowledgeScope, path: string, signal: AbortSignal): Promise<KnowledgeText> {
    if (!textFile.test(path)) throw invalidPath()
    try {
      return await this.text(await this.locate(await this.workspace(scope), path), signal)
    } catch (error) {
      throw failure(error)
    }
  }

  /**
   * @param scope - 工作区。
   * @param path - 资料路径。
   * @param text - 完整正文。
   * @param version - 编辑所依据的版本，null 表示文件应不存在。
   * @returns 新版本，或磁盘上与编辑冲突的内容。
   */
  @Remote
  write(scope: KnowledgeScope, path: string, text: string, version: KnowledgeVersion | null): Promise<KnowledgeSaved> {
    return this.change(async () => {
      if (!textFile.test(path)) throw invalidPath()
      const workspace = await this.workspace(scope)
      const file = await this.locate(workspace, path)
      const found = await info(file)
      if (found && !found.isFile()) throw invalidPath()
      if (!found && version !== null) return { status: 'conflict', current: null }
      const saved = await this.save(workspace, file, text,
        version === null ? { kind: 'createIfAbsent' } : { kind: 'replaceIfVersion', version: FsVersion(version) })
      if (saved) return { status: 'saved', version: saved }
      const current = await info(file) ? await this.text(file) : null
      return { status: 'conflict', current }
    })
  }

  private async save(
    workspace: string, file: string, text: string,
    expected: { kind: 'createIfAbsent' } | { kind: 'replaceIfVersion'; version: FsVersion },
  ): Promise<KnowledgeVersion | undefined> {
    const bytes = new TextEncoder().encode(text)
    const limit = this.limits.maxFileBytes
    if (bytes.length > limit) throw new RemoteError('knowledge/too-large', '正文超过可保存的大小。', { limit })
    try {
      const { version } = await this.ctx.fs.writeBytes(
        await this.ctx.fs.resolve(file), bytes, expected, undefined, { mode: 'workspace-write', workspaceRoot: workspace },
      )
      return brandString<KnowledgeVersion>(version)
    } catch (error) {
      const code = codeOf(error)
      if (code === 'FS_STALE_VERSION' || code === 'FS_NOT_OBSERVED' || code === 'FS_NOT_FOUND') return undefined
      throw error
    }
  }

  /** @param scope - 工作区。 @param draft - 名称、位置和正文。 @returns 新建项的路径。 */
  @Remote
  create(scope: KnowledgeScope, draft: KnowledgeDraft): Promise<string> {
    return this.change(async () => {
      const workspace = await this.workspace(scope)
      const isFile = draft.kind === 'file'
      const [stem, extension] = isFile ? splitName(draft.name.trim()) : [draft.name.trim(), '']
      const safe = safeName(stem)
      if (!draft.keepBoth && safe !== stem) throw new RemoteError('knowledge/invalid-name', '名称不可用。', {})
      const name = safe + (extension || (isFile ? '.md' : ''))
      // 根目录在首次新建时创建。
      if (!draft.keepBoth && await info(await this.locate(workspace, `${draft.folder}/${name}`))) throw exists()
      for (;;) {
        const path = draft.keepBoth ? await this.free(workspace, draft.folder, name, isFile) : `${draft.folder}/${name}`
        const target = await this.locate(workspace, path)
        if (!isFile) {
          await mkdir(dirname(target), { recursive: true })
          await mkdir(target)
          return path
        }
        if (await this.save(workspace, target, draft.text ?? '', { kind: 'createIfAbsent' })) return path
        // 检查之后由其他程序占用了名称。
        if (!draft.keepBoth) throw exists()
      }
    })
  }

  /** @param scope - 工作区。 @param path - 原路径。 @param target - 新路径。 */
  @Remote
  move(scope: KnowledgeScope, path: string, target: string): Promise<void> {
    return this.change(async () => {
      const workspace = await this.workspace(scope)
      if (path === directory || target === directory || (target + '/').startsWith(path + '/')) {
        if (path === target) return
        throw invalidPath()
      }
      const from = await this.locate(workspace, path)
      const to = await this.locate(workspace, target)
      const source = await info(from)
      if (!source) throw missing()
      if (source.isFile() ? !textFile.test(target) : !source.isDirectory()) throw invalidPath()
      const [stem] = source.isFile() ? splitName(base(target)) : [base(target)]
      if (base(target) !== base(path) && safeName(stem) !== stem) {
        throw new RemoteError('knowledge/invalid-name', '名称不可用。', {})
      }
      const occupied = await info(to)
      // 不区分大小写的磁盘上，只改大小写时会找到文件自身。
      if (occupied && !(occupied.ino === source.ino && occupied.dev === source.dev)) throw exists()
      if (!await info(dirname(to))) throw missing()
      await rename(from, to)
    })
  }

  /** @param scope - 工作区。 @param path - 要删除的资料或文件夹。 @returns 恢复所需的记录。 */
  @Remote
  trash(scope: KnowledgeScope, path: string): Promise<KnowledgeDeleted> {
    return this.change(async () => {
      const workspace = await this.workspace(scope)
      const from = await this.locate(workspace, path)
      if (path === directory) throw invalidPath()
      const source = await info(from)
      if (!source) throw missing()
      if (!source.isFile() && !source.isDirectory()) throw invalidPath()
      // 每次删除使用独立的时间目录，其下保留原来的相对路径。
      let deletedAt = Date.now()
      while (await info(join(workspace, trashFolder, String(deletedAt)))) deletedAt++
      const deleted = `${trashFolder}/${String(deletedAt)}/${path.slice(directory.length + 1)}`
      const to = await this.locate(workspace, deleted, true)
      await mkdir(dirname(to), { recursive: true })
      await rename(from, to)
      return { path: deleted, original: path, deletedAt }
    })
  }

  /** @param scope - 工作区。 @returns 可恢复的项目，最近删除的在前。 */
  @Remote
  async listDeleted(scope: KnowledgeScope): Promise<readonly KnowledgeDeleted[]> {
    const workspace = await this.workspace(scope)
    const root = join(workspace, trashFolder)
    if (!(await info(join(workspace, directory)))?.isDirectory() || !(await info(root))?.isDirectory()) return []
    const items: KnowledgeDeleted[] = []
    for (const stamp of (await readdir(root)).filter(name => /^\d+$/u.test(name))) {
      let original = ''
      // 只有一个子文件夹的层级是删除前的上级目录，或只含一项的文件夹，恢复结果相同。
      for (;;) {
        const path = join(root, stamp, original)
        if (!(await info(path))?.isDirectory()) break
        const children = (await readdir(path)).filter(name => !name.startsWith('.'))
        if (children.length !== 1) break
        original += (original && '/') + String(children[0])
      }
      if (original) {
        items.push({ path: `${trashFolder}/${stamp}/${original}`, original: `${directory}/${original}`, deletedAt: Number(stamp) })
      }
    }
    return items.sort((a, b) => b.deletedAt - a.deletedAt)
  }

  /** @param scope - 工作区。 @param path - 删除记录中的路径。 @returns 恢复后的路径。 */
  @Remote
  restore(scope: KnowledgeScope, path: string): Promise<string> {
    return this.change(async () => {
      const workspace = await this.workspace(scope)
      const from = await this.locate(workspace, path, true)
      const source = await info(from)
      if (!source) throw missing()
      const original = [directory, ...path.split('/').slice(3)].join('/')
      const target = await this.free(workspace, parent(original), base(original), source.isFile())
      const to = await this.locate(workspace, target)
      await mkdir(dirname(to), { recursive: true })
      await rename(from, to)
      // 清理恢复后留下的空目录。
      const root = join(workspace, trashFolder)
      for (let folder = dirname(from); folder !== root; folder = dirname(folder)) {
        try {
          await rmdir(folder)
        } catch (_error) {
          // 目录中还有其他内容，保留。
          break
        }
      }
      return target
    })
  }

  /** @param scope - 工作区。 @param query - 不区分大小写的关键词。 @param signal - 取消信号。 @returns 命中的资料。 */
  @Remote
  async search(scope: KnowledgeScope, query: string, signal: AbortSignal): Promise<KnowledgeMatches> {
    const term = query.trim().toLowerCase()
    if (!term) return { items: [], truncated: false }
    const workspace = await this.workspace(scope)
    const items: KnowledgeMatch[] = []
    const scan = walk(workspace, this.limits.maxScanEntries, signal)
    try {
      for (;;) {
        const next = await scan.next()
        if (next.done) return { items, truncated: next.value }
        const { path, kind } = next.value
        if (kind === 'folder') continue
        const snippet = await this.snippet(join(workspace, path), term)
        if (snippet === undefined && !splitName(base(path))[0].toLowerCase().includes(term)) continue
        if (items.length === this.limits.maxSearchResults) {
          await scan.return(true)
          return { items, truncated: true }
        }
        items.push({ path, ...(snippet !== undefined && { snippet }) })
      }
    } catch (error) {
      signal.throwIfAborted()
      throw failure(error)
    }
  }

  private async snippet(path: string, term: string): Promise<string | undefined> {
    let text: string
    try {
      await using file = await open(path)
      if ((await file.stat()).size > this.limits.maxFileBytes) return undefined
      text = await file.readFile('utf8')
    } catch (_error) {
      // 扫描后被移走或无权读取的文件只按名称匹配。
      return undefined
    }
    for (const line of text.split(/\r\n?|\n/u)) {
      const at = line.toLowerCase().indexOf(term)
      if (at < 0) continue
      const start = Math.max(0, at - 16)
      return (start ? '…' : '') + line.slice(start, at + term.length + 48).trim()
    }
    return undefined
  }

  /** @param scope - 工作区。 @param signal - 界面离开时取消。 @returns 变化通知，短时间内的多次变化合并为一帧。 */
  @Remote({ mode: 'stream' })
  async *watch(scope: KnowledgeScope, signal: AbortSignal): AsyncIterable<{ readonly changed: boolean }> {
    const workspace = await this.workspace(scope)
    const root = join(workspace, directory)
    const stop = AbortSignal.any([signal, this.stopping.signal])
    const events: { readonly error?: unknown }[] = []
    let wake: (() => void) | undefined
    const notify = (): void => { wake?.() }
    // 每次重新读取状态，等待期间可能已取消。
    const active = (): boolean => !stop.aborted
    // 文件夹尚未创建时也要发现外部程序新建它，因此监听工作区中的这一项。
    const watcher = watch(workspace, {
      ignoreInitial: true,
      followSymlinks: false,
      ignored: path => {
        const parts = relative(workspace, path).split(sep)
        return parts[0] !== '' && (parts[0] !== directory || parts.some(part => part.startsWith('.')))
      },
    })
    watcher.on('all', () => {
      if (!events.length) events.push({})
      notify()
    })
    watcher.on('error', error => {
      events.unshift({ error })
      notify()
    })
    stop.addEventListener('abort', notify, { once: true })
    try {
      await new Promise<void>(resolve => {
        wake = resolve
        watcher.once('ready', resolve)
        if (stop.aborted) resolve()
      })
      if (active() && !events.length) yield { changed: false }
      while (active()) {
        if (!events.length) await new Promise<void>(resolve => { wake = resolve })
        // 合并保存、解压等连续写入。
        if (active()) await delay(80)
        const failed = events.find(event => 'error' in event)
        if (failed) throw new RemoteError('knowledge/io', `无法监听 ${root}`, {}, { cause: failed.error })
        if (events.splice(0).length && active()) yield { changed: true }
      }
    } finally {
      stop.removeEventListener('abort', notify)
      await watcher.close()
    }
  }
}
