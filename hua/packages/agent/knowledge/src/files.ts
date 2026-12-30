/** 知识库页面的文件操作。修改时持有底座文件服务的写锁，与助手的文件工具互斥，对其他程序的写入则先核对再发布。 */
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { mkdir, open, readdir, readFile, rename, rmdir, stat, unlink } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import { setImmediate as yieldToHost, setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type {} from '@deepseek-ai/dsh-fs'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@hua/canvas'
import { watch } from 'chokidar'
import { directory, listFiles, textFile, walk, type Catalog } from './catalog.ts'
import { codeOf, drop, info, matches, moveFolder, place } from './moves.ts'
import { matchPassage, readPassage } from './passages.ts'
import { safeName } from './names.ts'
import type {
  CollectionId, KnowledgePassage, PassageRequest, KnowledgeOwner, KnowledgeSession, KnowledgeDeleted, KnowledgeDraft, KnowledgeEntry, KnowledgeFiles, KnowledgeMatch, KnowledgeMatches, KnowledgeSaved,
  KnowledgeText, KnowledgeTree, KnowledgeVersion, KnowledgeScope,
} from './types.ts'

const trashFolder = directory + '/.trash'

/** 页面读写资料的上限，由插件配置提供。 */
export interface KnowledgeLimits {
  readonly maxFiles: number
  readonly maxScanEntries: number
  readonly maxFileBytes: number
  readonly maxSearchResults: number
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

/** 第一个用原名，之后在扩展名前追加序号。 */
function numbered(name: string, n: number, isFile: boolean): string {
  const [stem, extension] = isFile ? splitName(name) : [name, '']
  return n === 1 ? name : `${stem} (${String(n)})${extension}`
}

/** 「最近删除」中的目录名：删除时间、项目所在的层数和随机后缀。没有层数时按第一层处理。 */
function stampOf(name: string): { readonly deletedAt: number; readonly depth: number } | undefined {
  const [, deletedAt, depth = '1'] = /^(\d+)(?:-([1-9]\d*)(?:-[\da-f]+)?)?$/u.exec(name) ?? []
  return deletedAt === undefined ? undefined : { deletedAt: Number(deletedAt), depth: Number(depth) }
}

function sameName(a: string, b: string): boolean {
  return a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase()
}

/** 「最近删除」中的一项及其绝对路径。 */
interface Slot {
  readonly record: KnowledgeDeleted
  readonly file: string
}

function decode(bytes: Uint8Array): KnowledgeText {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch (_error) {
    // 其他编码按 UTF-8 写回会损坏原文，因此不打开。
    throw notText()
  }
  if (text.includes('\0')) throw notText()
  return { text, version: brandString<KnowledgeVersion>(createHash('sha256').update(bytes).digest('hex')) }
}

// 每批只读少量本地文件，批次之间让出事件循环；从同一描述符取长度和正文。
function searchText(path: string, limit: number): KnowledgeText | undefined {
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const found = fstatSync(fd)
      if (!found.isFile() || found.size > limit) return
      const bytes = Buffer.allocUnsafe(found.size + 1)
      const count = readSync(fd, bytes)
      if (count !== found.size) return
      return decode(bytes.subarray(0, count))
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    if (['ENOENT', 'ELOOP', 'EACCES', 'knowledge/not-text'].includes(String(codeOf(error)))) return
    throw error
  }
}

function invalidPath(): RemoteError {
  return new RemoteError('knowledge/invalid-path', '路径不在知识库内。', {})
}

function pathParts(path: string, inTrash = false): string[] {
  const parts = path.split('/')
  const visible = inTrash ? parts.slice(2) : parts
  if (parts[0] !== directory || (inTrash && (parts[1] !== '.trash' || parts.length < 4))
    || visible.some(part => !part || part.startsWith('.') || part.includes('\0') || (sep === '\\' && /[\\:]/u.test(part)))) {
    throw invalidPath()
  }
  return parts
}

function tooLarge(limit: number): RemoteError {
  return new RemoteError('knowledge/too-large', '资料超过可打开和保存的大小。', { limit })
}

function notText(): RemoteError {
  return new RemoteError('knowledge/not-text', '文件不是 UTF-8 文本。', {})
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

/** 提供独立知识库的浏览、编辑、整理、恢复和变化通知。 */
export class KnowledgeFilesController extends TypertRemoteService implements KnowledgeFiles {
  private queue: Promise<unknown> = Promise.resolve()
  private readonly stopping = new AbortController()
  private lastDeletedAt = 0

  constructor(ctx: Context, private readonly limits: KnowledgeLimits) {
    super(ctx, 'knowledgeFiles')
    ctx.effect(() => () => { this.stopping.abort() }, 'knowledge: watchers')
  }

  private libraryId(scope: KnowledgeScope, create = false): CollectionId | undefined {
    const { knowledge } = this.ctx
    if ('libraryId' in scope) return knowledge.active(scope.libraryId).id
    const project = this.ctx.get('canvas')?.workspaces?.().find(item => item.projectId === scope.projectId)
    if (!project) throw new RemoteError('knowledge/workspace-unavailable', '找不到工作区。', {})
    const owner = { kind: 'workspace', id: project.projectId } as const
    const current = knowledge.references(owner)[0]?.libraryId
    if (current || !create) return current
    // 仍由工作区进入的资料编辑页在首次新建资料时建立独立库，其他入口显式选择库。
    const name = project.title.trim().normalize('NFC').slice(0, 96) || '知识库'
    const taken = new Set(knowledge.libraries().map(item => item.name.toLowerCase()))
    let title = name
    for (let i = 2; taken.has(title.toLowerCase()); i++) title = name + ' (' + String(i) + ')'
    const { id } = knowledge.createLibrary({ name: title })
    knowledge.reference(owner, id, true)
    return id
  }

  private async workspace(scope: KnowledgeScope, create = false): Promise<string> {
    const root = this.ctx.knowledge.root
    if ((await info(root))?.isDirectory() === false) throw invalidPath()
    const id = this.libraryId(scope, create)
    if (!id) throw missing()
    const folder = join(root, id)
    if ((await info(folder))?.isDirectory() === false) throw invalidPath()
    return folder
  }

  /** @param session - 对话使用有效引用，写作步骤只使用作品直接引用的库。 @param signal - 取消信号。 @returns 清单和独立于清单上限的常用资料。 */
  async catalog(session: KnowledgeSession | Extract<KnowledgeOwner, { kind: 'work' }>, signal: AbortSignal): Promise<Catalog> {
    const files: Catalog['files'][number][] = []
    const pinned: Catalog['pinned'][number][] = []
    let truncated = false
    const books = this.ctx.knowledge
    const libraries = 'kind' in session
      ? books.references(session).filter(ref => ref.enabled).map(ref => books.active(ref.libraryId))
      : books.effective(session)
    for (const { id: libraryId, name } of libraries) {
      const scope = { libraryId }
      const pins = this.ctx.knowledge.pinned(libraryId).filter(path => !path.startsWith(trashFolder + '/'))
      for (const path of pins) {
        signal.throwIfAborted()
        try {
          pinned.push({ libraryId, name, path, ...await this.read(scope, path, signal) })
        } catch (error) {
          signal.throwIfAborted()
          pinned.push({ libraryId, name, path })
          this.ctx.logger('hua-knowledge').warn('无法读取常用资料。', { error })
        }
      }
      try {
        const listing = await listFiles(await this.workspace(scope), this.limits.maxFiles - files.length, this.limits.maxScanEntries, signal, pins)
        files.push(...listing.files.map(file => ({ ...file, libraryId, name })))
        truncated ||= listing.truncated
      } catch (error) {
        signal.throwIfAborted()
        this.ctx.logger('hua-knowledge').warn('无法读取知识库目录。', { error })
        truncated = true
      }
    }
    return { files, pinned, truncated }
  }

  /** @param id - 库标识。 @param path - 资料路径。 @param enabled - 是否每次都参考。 */
  @Remote
  setAlways(id: CollectionId, path: string, enabled: boolean): Promise<void> {
    return this.change(async () => {
      if (!textFile.test(path)) throw invalidPath()
      const file = await this.locate(await this.workspace({ libraryId: id }), path)
      if (enabled) await this.text(file)
      this.ctx.knowledge.pin(id, path, enabled)
    })
  }

  /** 逐级拒绝越界路径、隐藏目录和符号链接，返回绝对路径。最后一级可以不存在。 */
  private async locate(workspace: string, path: string, inTrash = false): Promise<string> {
    const parts = pathParts(path, inTrash)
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
    for (let n = 1; ; n++) {
      const path = `${folder}/${numbered(name, n, isFile)}`
      if (!await info(await this.locate(workspace, path))) return path
    }
  }

  /** 版本由正文算出，两者总是对应，且不受磁盘时间精度影响。 */
  private async text(path: string, signal?: AbortSignal): Promise<KnowledgeText> {
    const { fs } = this.ctx
    const found = await info(path)
    if (!found?.isFile()) throw missing()
    const limit = this.limits.maxFileBytes
    if (found.size > limit) throw tooLarge(limit)
    let bytes: Uint8Array
    try {
      bytes = await fs.readBytes(await fs.resolve(path, signal && { signal }), signal, limit)
    } catch (error) {
      throw codeOf(error) === 'FS_TOO_LARGE' ? tooLarge(limit) : error
    }
    return decode(bytes)
  }

  private async current(file: string): Promise<KnowledgeText | null> {
    try {
      return await this.text(file)
    } catch (error) {
      const code = codeOf(error)
      if (code === 'knowledge/missing' || code === 'FS_NOT_FOUND') return null
      throw error
    }
  }

  /** 操作期间助手的文件工具不会修改这些文件。 */
  private async exclusive<T>(files: readonly string[], operation: () => Promise<T>): Promise<T> {
    const { fs } = this.ctx
    return fs.exclusive(await Promise.all(files.map(file => fs.resolve(file))), operation)
  }

  /** 同一毫秒内的多次删除也保持先后顺序。 */
  private now(): number {
    this.lastDeletedAt = Math.max(Date.now(), this.lastDeletedAt + 1)
    return this.lastDeletedAt
  }

  /**
   * 在「最近删除」中新建一个目录，其下保留原来的相对路径。目录名记录层数，重启后仍能整项恢复。
   * 随机后缀使其他程序无从得知这个位置，之后放入和清理的都只会是本次操作的文件。
   */
  private async slot(workspace: string, path: string, deletedAt = this.now()): Promise<Slot> {
    const parts = path.split('/').slice(1)
    await this.locate(workspace, `${trashFolder}/0/0`, true)
    const deleted = [`${trashFolder}/${String(deletedAt)}-${String(parts.length)}-${randomBytes(8).toString('hex')}`, ...parts].join('/')
    const file = join(workspace, deleted)
    await mkdir(dirname(file), { recursive: true })
    return { record: { path: deleted, original: path, deletedAt }, file }
  }

  /** 清理移走文件后留下的空目录。 */
  private async prune(workspace: string, file: string): Promise<void> {
    const root = join(workspace, directory)
    for (let folder = dirname(file); folder !== root; folder = dirname(folder)) {
      try {
        await rmdir(folder)
      } catch (_error) {
        // 目录中还有其他内容，保留。
        break
      }
    }
  }

  /**
   * 将资料或文件夹移入「最近删除」。取得的是移走那一刻的内容，之后在原位置新建的文件不受影响。
   * 移动的是文件本身而不是副本，其他程序经早先打开的句柄写入的内容也在新位置。
   */
  private async take(workspace: string, path: string, from: string, deletedAt?: number): Promise<Slot> {
    const slot = await this.slot(workspace, path, deletedAt)
    try {
      await rename(from, slot.file)
      return slot
    } catch (error) {
      await this.prune(workspace, slot.file)
      throw error
    }
  }

  /**
   * 将本次操作移入或新建在「最近删除」的文件放到指定位置。
   * 磁盘只能复制时，复制后又被改动的文件留在「最近删除」。
   * @param kept - 无需保留的内容，默认为新位置上的内容。
   * @returns 指定位置已被占用时为 false，两边都不受影响。
   */
  private async put(workspace: string, from: string, to: string, kept?: string): Promise<boolean> {
    const placed = await place(from, to)
    if (!placed) return false
    if (placed === 'linked') await unlink(from)
    else await drop(from, kept ?? await readFile(to))
    await this.prune(workspace, from)
    return true
  }

  /** 在「最近删除」中写好新正文，返回其绝对路径。 */
  private async stage(workspace: string, path: string, text: string, mode: number): Promise<string> {
    for (;;) {
      const { file } = await this.slot(workspace, path)
      let created = false
      try {
        await using staged = await open(file, 'wx', 0o600)
        created = true
        await staged.writeFile(text)
        await staged.chmod(mode & 0o777)
        await staged.sync()
        return file
      } catch (error) {
        // 只清理自己新建的文件。
        if (created) await unlink(file)
        await this.prune(workspace, file)
        if (created || codeOf(error) !== 'EEXIST') throw error
      }
    }
  }

  /** @param scope - 知识库。 @param signal - 取消信号。 @returns 文件夹和资料。 */
  @Remote
  async list(scope: KnowledgeScope, signal: AbortSignal): Promise<KnowledgeTree> {
    if (!this.libraryId(scope)) return { entries: [], truncated: false }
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

  /** @param scope - 知识库。 @param path - 资料路径。 @param signal - 取消信号。 @returns 全文与版本。 */
  @Remote
  async read(scope: KnowledgeScope, path: string, signal: AbortSignal): Promise<KnowledgeText> {
    if (!textFile.test(path)) throw invalidPath()
    try {
      const file = await this.locate(await this.workspace(scope), path)
      return await this.exclusive([file], () => this.text(file, signal))
    } catch (error) {
      throw failure(error)
    }
  }

  /**
   * @param scope - 知识库。
   * @param path - 资料路径。
   * @param text - 完整正文。
   * @param version - 编辑所依据的版本，null 表示文件应不存在。
   * @returns 新版本，或磁盘上与编辑冲突的内容。
   */
  @Remote
  write(scope: KnowledgeScope, path: string, text: string, version: KnowledgeVersion | null): Promise<KnowledgeSaved> {
    return this.change(async () => {
      if (!textFile.test(path)) throw invalidPath()
      // 落单的代理字符写入磁盘后会变成替换符，先换好才能核对。
      const wanted = text.toWellFormed()
      this.check(wanted)
      const workspace = await this.workspace(scope)
      const file = await this.locate(workspace, path)
      const found = await info(file)
      if (found && !found.isFile()) throw invalidPath()
      if (version === null) {
        await this.add(workspace, file, wanted)
        return this.outcome(file, wanted)
      }
      // 清理完原文件再核对。发布后已被其他程序改写时返回冲突，页面保留草稿。
      return this.exclusive([file], async () =>
        await this.replace(workspace, path, file, wanted, version) ?? this.outcome(file, wanted))
    })
  }

  /** 以磁盘上的正文为准，发布后立即被其他程序改写时也能发现。 */
  private async outcome(file: string, wanted: string): Promise<KnowledgeSaved> {
    const current = await this.current(file)
    return current?.text === wanted ? { status: 'saved', version: current.version } : { status: 'conflict', current }
  }

  private check(text: string): void {
    const limit = this.limits.maxFileBytes
    if (Buffer.byteLength(text) > limit) throw tooLarge(limit)
    if (text.includes('\0')) throw notText()
  }

  /** 排他新建文件。名称已被占用时返回 false。 */
  private async add(workspace: string, file: string, text: string): Promise<boolean> {
    try {
      await this.ctx.fs.writeBytes(
        await this.ctx.fs.resolve(file), new TextEncoder().encode(text), { kind: 'createIfAbsent' }, undefined,
        { mode: 'workspace-write', workspaceRoot: workspace },
      )
      return true
    } catch (error) {
      if (codeOf(error) === 'FS_NOT_OBSERVED') return false
      throw error
    }
  }

  /**
   * 替换正文。其他程序不受写锁约束，因此先移走原文件并核对，再把新文件放到空出的位置，不直接覆盖。
   * 途中退出时，原文件和新正文都留在「最近删除」。
   * @returns 版本已不同时为冲突，其他情况为 undefined，由调用方核对磁盘上的正文。
   */
  private async replace(
    workspace: string, path: string, file: string, text: string, version: KnowledgeVersion,
  ): Promise<KnowledgeSaved | undefined> {
    const opened = await this.current(file)
    if (opened?.version !== version) return { status: 'conflict', current: opened }
    if (opened.text === text) return undefined
    let next: string | undefined
    try {
      next = await this.stage(workspace, path, text, (await stat(file)).mode)
      const old = await this.take(workspace, path, file)
      let done = false
      try {
        if (await matches(old.file, opened.text) && await this.put(workspace, next, file, text)) {
          // 其他程序可能早已打开原文件，移走后才写入。最后清理原文件，此前的写入都能发现。
          done = await drop(old.file, opened.text)
          if (!done) await this.withdraw(workspace, path, file, text)
        }
      } finally {
        // 没有保存时放回原文件。原处又有了新文件时，页面尚未显示过的内容留在「最近删除」。
        if (!done && !await this.put(workspace, old.file, file)) await drop(old.file, opened.text)
        await this.prune(workspace, old.file)
      }
    } catch (error) {
      // 原文件刚被删除时按冲突返回。
      if (codeOf(error) !== 'ENOENT' || await info(file)) throw error
    } finally {
      if (next && await info(next)) {
        await drop(next, text)
        await this.prune(workspace, next)
      }
    }
    return undefined
  }

  /** 撤回刚发布的正文。其他程序已改动它时放回原处。 */
  private async withdraw(workspace: string, path: string, file: string, text: string): Promise<void> {
    if (!await info(file)) return
    const mine = await this.take(workspace, path, file)
    if (await drop(mine.file, text)) await this.prune(workspace, mine.file)
    else await this.put(workspace, mine.file, file)
  }

  /** @param scope - 知识库。 @param draft - 名称、位置和正文。 @returns 新建项的路径。 */
  @Remote
  create(scope: KnowledgeScope, draft: KnowledgeDraft): Promise<string> {
    return this.change(async () => {
      const isFile = draft.kind === 'file'
      const [stem, extension] = isFile ? splitName(draft.name.trim()) : [draft.name.trim(), '']
      const safe = safeName(stem)
      if (!draft.keepBoth && safe !== stem) throw new RemoteError('knowledge/invalid-name', '名称不可用。', {})
      const name = safe + (extension || (isFile ? '.md' : ''))
      const text = draft.text ?? ''
      this.check(text)
      pathParts(draft.folder)
      const workspace = await this.workspace(scope, true)
      // 根目录在首次新建时创建。
      if (!draft.keepBoth && await info(await this.locate(workspace, `${draft.folder}/${name}`))) throw exists()
      for (;;) {
        const path = draft.keepBoth ? await this.free(workspace, draft.folder, name, isFile) : `${draft.folder}/${name}`
        const target = await this.locate(workspace, path)
        if (!isFile) {
          await mkdir(dirname(target), { recursive: true })
          try {
            await mkdir(target)
            return path
          } catch (error) {
            if (codeOf(error) !== 'EEXIST') throw error
          }
        } else if (await this.add(workspace, target, text)) return path
        // 检查之后由其他程序占用了名称。
        if (!draft.keepBoth) throw exists()
      }
    })
  }

  /** @param scope - 知识库。 @param path - 原路径。 @param target - 新路径。 */
  @Remote
  move(scope: KnowledgeScope, path: string, target: string): Promise<void> {
    return this.change(async () => {
      const libraryId = this.libraryId(scope)
      if (!libraryId) throw missing()
      const workspace = await this.workspace({ libraryId })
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
      const itself = occupied?.ino === source.ino && occupied.dev === source.dev && sameName(path, target)
      if (occupied && !itself) throw exists()
      if (!await info(dirname(to))) throw missing()
      await this.exclusive([from, to], async () => {
        if (itself) {
          await rename(from, to)
          return
        }
        let moved = false
        if (source.isDirectory()) moved = await moveFolder(from, to)
        else {
          const taken = await this.take(workspace, path, from)
          try {
            moved = await this.put(workspace, taken.file, to)
          } finally {
            // 两处都被占用时，内容留在「最近删除」。
            if (!moved) await this.put(workspace, taken.file, from)
          }
        }
        if (!moved) throw exists()
      })
      this.ctx.knowledge.movePins(libraryId, path, target)
    })
  }

  /** @param scope - 知识库。 @param path - 要删除的资料或文件夹。 @returns 恢复所需的记录。 */
  @Remote
  trash(scope: KnowledgeScope, path: string): Promise<KnowledgeDeleted> {
    return this.change(async () => {
      const libraryId = this.libraryId(scope)
      if (!libraryId) throw missing()
      const workspace = await this.workspace({ libraryId })
      const from = await this.locate(workspace, path)
      if (path === directory) throw invalidPath()
      const source = await info(from)
      if (!source) throw missing()
      if (!source.isFile() && !source.isDirectory()) throw invalidPath()
      const { record } = await this.exclusive([from], () => this.take(workspace, path, from))
      this.ctx.knowledge.movePins(libraryId, path, record.path)
      return record
    })
  }

  /** @param scope - 知识库。 @returns 可恢复的项目，最近删除的在前。 */
  @Remote
  listDeleted(scope: KnowledgeScope): Promise<readonly KnowledgeDeleted[]> {
    // 保存和移动会短暂经过「最近删除」，等它们结束再列出。
    return this.change(async () => {
      if (!this.libraryId(scope)) return []
      const workspace = await this.workspace(scope)
      const root = join(workspace, trashFolder)
      const children = async (path: string): Promise<string[]> =>
        (await info(path))?.isDirectory() ? (await readdir(path)).filter(name => !name.startsWith('.')) : []
      if (!(await info(join(workspace, directory)))?.isDirectory()) return []
      const items: KnowledgeDeleted[] = []
      for (const name of await children(root)) {
        const stamp = stampOf(name)
        if (!stamp) continue
        let level = ['']
        for (let depth = 0; depth < stamp.depth && level.length; depth++) {
          const next: string[] = []
          for (const folder of level) next.push(...(await children(join(root, name, folder))).map(child => `${folder}/${child}`))
          level = next
        }
        for (const path of level) items.push({ path: `${trashFolder}/${name}${path}`, original: directory + path, deletedAt: stamp.deletedAt })
      }
      return items.sort((a, b) => b.deletedAt - a.deletedAt)
    })
  }

  /** 逐级准备恢复所需的上级文件夹。名称已被文件占用时追加序号。 */
  private async folder(workspace: string, path: string): Promise<string> {
    let current = directory
    for (const name of path.split('/').slice(1)) {
      for (let n = 1; ; n++) {
        const next = `${current}/${numbered(name, n, false)}`
        try {
          await mkdir(join(workspace, next))
        } catch (error) {
          if (codeOf(error) !== 'EEXIST') throw error
          if (!(await info(join(workspace, next)))?.isDirectory()) continue
        }
        current = next
        break
      }
    }
    return current
  }

  /** @param scope - 知识库。 @param path - 删除记录中的路径。 @returns 恢复后的路径。 */
  @Remote
  restore(scope: KnowledgeScope, path: string): Promise<string> {
    return this.change(async () => {
      const libraryId = this.libraryId(scope)
      if (!libraryId) throw missing()
      const workspace = await this.workspace({ libraryId })
      const from = await this.locate(workspace, path, true)
      const [, , name = '', ...parts] = path.split('/')
      const stamp = stampOf(name)
      if (stamp?.depth !== parts.length) throw invalidPath()
      const source = await info(from)
      if (!source) throw missing()
      if (!source.isFile() && !source.isDirectory()) throw invalidPath()
      const isFile = source.isFile()
      const original = [directory, ...parts].join('/')
      for (;;) {
        const folder = await this.folder(workspace, parent(original))
        const target = await this.free(workspace, folder, base(original), isFile)
        const to = await this.locate(workspace, target)
        const restored = await this.exclusive([to], async () => {
          if (!isFile) return moveFolder(from, to)
          if (!await place(from, to)) return false
          // 其他程序可能知道原来的位置，先移到只属于本次操作的位置再核对。与恢复的内容不同时留在「最近删除」。
          const { file } = await this.take(workspace, original, from, stamp.deletedAt)
          await drop(file, await readFile(to))
          await this.prune(workspace, file)
          return true
        })
        if (!restored) continue
        this.ctx.knowledge.movePins(libraryId, path, target)
        await this.prune(workspace, from)
        return target
      }
    })
  }

  /** @param id - 已选择的库。 @param path - 资料。 @param request - 版本与读取区间。 @param signal - 取消信号。 @returns 原文段落及续读起点。 */
  @Remote
  async passage(id: CollectionId, path: string, request: PassageRequest, signal: AbortSignal): Promise<{ passage: KnowledgePassage; nextStart?: number }> {
    return readPassage(id, path, await this.read({ libraryId: id }, path, signal), request)
  }

  /** @param scope - 知识库。 @param query - 文字查询。 @param signal - 取消信号。 @returns 含原文位置的命中段落。 */
  @Remote
  async search(scope: KnowledgeScope, query: string, signal: AbortSignal): Promise<KnowledgeMatches> {
    const term = query.trim()
    const libraryId = this.libraryId(scope)
    if (!term || !libraryId) return { items: [], truncated: false }
    if (term.length > 1024) throw new RemoteError('knowledge/invalid-range', '检索文字最多 1024 个字符。', {})
    const workspace = await this.workspace({ libraryId })
    const items: KnowledgeMatch[] = []
    const scan = walk(workspace, this.limits.maxScanEntries, signal)
    const batch: string[] = []
    const { maxFileBytes, maxSearchResults } = this.limits
    let lastYield = performance.now()
    const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'iu')
    try {
      for (;;) {
        const next = await scan.next()
        if (!next.done && next.value.kind === 'file') batch.push(next.value.path)
        if (!next.done && batch.length < 16) continue
        for (const path of batch.splice(0)) {
          const doc = searchText(join(workspace, path), maxFileBytes)
          if (!doc) continue
          const passage = matchPassage(libraryId, path, doc, term, pattern)
          if (!passage) continue
          if (items.length === maxSearchResults) {
            await scan.return(true)
            return { items, truncated: true }
          }
          items.push({ path: passage.path, passage, ...(passage.relevance === 1 && { snippet: passage.text }) })
        }
        if (next.done) return { items, truncated: next.value }
        if (performance.now() - lastYield > 5) {
          await yieldToHost(undefined, { signal })
          lastYield = performance.now()
        }
      }
    } catch (error) {
      signal.throwIfAborted()
      throw failure(error)
    }
  }

  /** @param scope - 知识库。 @param signal - 界面离开时取消。 @returns 变化通知，短时间内的多次变化合并为一帧。 */
  @Remote({ mode: 'stream' })
  async *watch(scope: KnowledgeScope, signal: AbortSignal): AsyncIterable<{ readonly changed: boolean }> {
    const stop = AbortSignal.any([signal, this.stopping.signal])
    let ready = false
    while (!stop.aborted) {
      const changed = this.ctx.knowledge.referencesChanged
      const refresh = AbortSignal.any([stop, changed])
      const id = this.libraryId(scope)
      if (id) {
        const workspace = await this.workspace({ libraryId: id })
        await mkdir(workspace, { recursive: true })
        for await (const event of this.watchDirectory(workspace, refresh)) {
          yield { changed: ready || event.changed }
          ready = true
        }
      } else {
        yield { changed: ready }
        ready = true
        if (!refresh.aborted) await new Promise<void>(resolve => { refresh.addEventListener('abort', () => { resolve() }, { once: true }) })
      }
    }
  }

  private async *watchDirectory(workspace: string, stop: AbortSignal) {
    const root = join(workspace, directory)
    const events: { readonly error?: unknown }[] = []
    let wake: (() => void) | undefined
    const notify = (): void => { wake?.() }
    // 每次重新读取状态，等待期间可能已取消。
    const active = (): boolean => !stop.aborted
    // 文件夹尚未创建时也要发现外部程序新建它，因此监听库目录中的这一项。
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
