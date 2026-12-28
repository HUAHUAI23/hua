/** 其他程序和助手不经过页面队列，在页面操作的各个磁盘步骤之间写入。双方内容都要保留。 */
import type * as NodeFs from 'node:fs/promises'
import {
  chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync,
  writeFileSync, writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { newProjectId } from '@hua/ids'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { KnowledgeFilesController } from '../src/files.ts'

/** 每个改变目录的调用前后各运行一次，由用例决定在哪一步插入外部写入。 */
type Step = (when: 'before' | 'after', name: 'link' | 'rename' | 'mkdir', to: string, from: string) => void
const disk = vi.hoisted(() => ({ step: undefined as Step | undefined, noLinks: false }))

vi.mock('node:fs/promises', async load => {
  const real = await load<typeof NodeFs>()
  const wrap = (name: 'link' | 'rename') => async (from: string, to: string) => {
    disk.step?.('before', name, to, from)
    if (name === 'link' && disk.noLinks) throw Object.assign(new Error('no hard links'), { code: 'ENOTSUP' })
    await real[name](from, to)
    disk.step?.('after', name, to, from)
  }
  const mkdir = async (path: string, options?: { recursive: true }) => {
    disk.step?.('before', 'mkdir', path, path)
    const made = await real.mkdir(path, options)
    disk.step?.('after', 'mkdir', path, path)
    return made
  }
  return { ...real, link: wrap('link'), rename: wrap('rename'), mkdir }
})

const { signal } = new AbortController()
const path = '知识库/灯塔.md'

async function setup() {
  const workspace = mkdtempSync(join(tmpdir(), 'hua-knowledge-race-'))
  onTestFinished(() => { rmSync(workspace, { recursive: true, force: true }) })
  const projectId = newProjectId()
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(LocalFileSystem, { cwd: workspace })
  ctx.provide('canvas', { workspaces: () => [{ projectId, path: workspace, title: 'A', sessionIds: [] }] } as never)
  const files = new KnowledgeFilesController(ctx, { maxScanEntries: 100, maxFileBytes: 1000, maxSearchResults: 5 })
  const scope = { projectId }
  const at = (item: string) => join(workspace, item)
  await files.create(scope, { kind: 'file', folder: '知识库', name: '灯塔', text: '原文' })
  const opened = await files.read(scope, path, signal)
  const text = (item: string) => readFileSync(at(item), 'utf8')
  const deleted = async () => (await files.listDeleted(scope)).map(item => text(item.path))
  return { ctx, files, scope, at, opened, text, deleted }
}

/** 在指定步骤写入一次。 */
function once(match: (...step: Parameters<Step>) => boolean, act: () => void): { readonly ran: () => boolean } {
  let ran = false
  disk.step = (...step) => {
    if (ran || !match(...step)) return
    ran = true
    act()
  }
  return { ran: () => ran }
}

/** 编辑器用新文件替换原文件。 */
function swap(file: string, text: string): void {
  writeFileSync(file + '.swp', text)
  renameSync(file + '.swp', file)
}

/** 编辑器在保存开始前打开的文件，之后才写入。 */
let opener = 0
function writeOpened(_file: string, text: string): void {
  writeSync(opener, text, 0)
}

afterEach(() => {
  disk.step = undefined
  disk.noLinks = false
})

describe('saving', () => {
  it.each([writeFileSync, swap, writeOpened])('never loses an external $name, whichever disk step it lands on', async write => {
    const { files, scope, at, opened, text, deleted } = await setup()
    let steps = 0
    disk.step = () => { steps++ }
    expect(await files.write(scope, path, '我的', opened.version)).toMatchObject({ status: 'saved' })
    expect(steps).toBeGreaterThan(6)
    for (let target = 1; target <= steps; target++) {
      writeFileSync(at(path), '原文')
      opener = openSync(at(path), 'r+')
      let step = 0
      disk.step = () => { if (++step === target) write(at(path), '外部') }
      const result = await files.write(scope, path, '我的', opened.version)
      disk.step = undefined
      closeSync(opener)
      expect(result, `step ${String(target)}`).toMatchObject({ status: 'conflict', current: { text: '外部' } })
      expect(text(path)).toBe('外部')
      expect(await deleted()).toEqual([])
      // 冲突后按返回的版本选择「用我的修改」。
      if (result.status !== 'conflict' || !result.current) throw new Error('expected a conflict')
      expect(await files.write(scope, path, '我的', result.current.version)).toMatchObject({ status: 'saved' })
      expect(text(path)).toBe('我的')
      expect(existsSync(at('知识库/.trash'))).toBe(false)
    }
  })

  it('returns a version of its own text, so a write right after publication is caught by the next save', async () => {
    const { files, scope, at, opened, text } = await setup()
    const saved = await files.write(scope, path, '我的', opened.version)
    if (saved.status !== 'saved') throw new Error('expected a save')
    // 长度相同，时间也可能落在同一个磁盘时钟刻度内。
    writeFileSync(at(path), '外部')
    expect(await files.write(scope, path, '再改', saved.version)).toMatchObject({ status: 'conflict', current: { text: '外部' } })
    expect(text(path)).toBe('外部')
    // 只有时间变化时不算冲突。
    writeFileSync(at(path), '我的')
    expect(await files.write(scope, path, '再改', saved.version)).toMatchObject({ status: 'saved' })
  })

  it('reports a file created or replaced while a new one is being written', async () => {
    const { files, scope, at, text } = await setup()
    unlinkSync(at(path))
    const before = once((when, name, to) => when === 'before' && name === 'link' && to === at(path), () => { writeFileSync(at(path), '外部') })
    expect(await files.write(scope, path, '我的', null)).toMatchObject({ status: 'conflict', current: { text: '外部' } })
    expect(before.ran()).toBe(true)
    unlinkSync(at(path))
    once((when, name, to) => when === 'after' && name === 'link' && to === at(path), () => { writeFileSync(at(path), '又改') })
    expect(await files.write(scope, path, '我的', null)).toMatchObject({ status: 'conflict', current: { text: '又改' } })
    expect(text(path)).toBe('又改')
  })

  it('reports a file removed while saving without writing it back', async () => {
    const { files, scope, at, opened } = await setup()
    once((when, name, _to, from) => when === 'before' && name === 'link' && from === at(path), () => { unlinkSync(at(path)) })
    expect(await files.write(scope, path, '我的', opened.version)).toEqual({ status: 'conflict', current: null })
    expect(existsSync(at(path))).toBe(false)
    expect(await files.listDeleted(scope)).toEqual([])
  })

  it('takes turns with the file tools of the assistant', async () => {
    const { ctx, files, scope, at, opened, text } = await setup()
    const target = await ctx.fs.resolve(at(path))
    const info = await ctx.fs.stat(target)
    if (!info) throw new Error('missing file')
    const [page, tool] = await Promise.allSettled([
      files.write(scope, path, '我的', opened.version),
      ctx.fs.editText(target, { oldString: '原文', newString: '助手', replaceAll: false }, { version: info.version }),
    ])
    const saved = page.status === 'fulfilled' && page.value.status === 'saved'
    expect(saved).toBe(tool.status === 'rejected')
    expect(text(path)).toBe(saved ? '我的' : '助手')
  })

  it('keeps permissions and works where the disk has no hard links', async () => {
    const { files, scope, at, opened, text } = await setup()
    if (process.platform !== 'win32') chmodSync(at(path), 0o640)
    const mode = statSync(at(path)).mode
    expect(await files.write(scope, path, '我的', opened.version)).toMatchObject({ status: 'saved' })
    expect(statSync(at(path)).mode).toBe(mode)
    disk.noLinks = true
    const next = await files.read(scope, path, signal)
    expect(await files.write(scope, path, '再改', next.version)).toMatchObject({ status: 'saved' })
    await files.move(scope, path, '知识库/港口.md')
    writeFileSync(at(path), '外部')
    await expect(files.move(scope, '知识库/港口.md', path)).rejects.toMatchObject({ code: 'knowledge/exists' })
    expect([text('知识库/港口.md'), text(path)]).toEqual(['再改', '外部'])
  })
})

describe('organizing', () => {
  it.each(['file', 'folder'] as const)('reports a taken name when the target of a moved %s appears midway', async kind => {
    const { files, scope, at, text } = await setup()
    if (kind === 'folder') {
      mkdirSync(at('知识库/港口'))
      writeFileSync(at('知识库/港口/船.md'), '船')
    }
    const [from, to] = kind === 'file' ? [path, '知识库/新名.md'] : ['知识库/港口', '知识库/新名']
    const race = once((when, name, target) => when === 'before' && name !== 'rename' && target === at(to), () => { writeFileSync(at(to), '外部') })
    await expect(files.move(scope, from, to)).rejects.toMatchObject({ code: 'knowledge/exists' })
    expect(race.ran()).toBe(true)
    expect(text(to)).toBe('外部')
    expect(text(kind === 'file' ? path : '知识库/港口/船.md')).toBe(kind === 'file' ? '原文' : '船')
    expect(await files.listDeleted(scope)).toEqual([])
  })

  it('keeps files that another program puts into the target folder before the move lands', async () => {
    const { files, scope, at, text } = await setup()
    mkdirSync(at('知识库/港口'))
    writeFileSync(at('知识库/港口/船.md'), '船')
    once((when, name, to) => when === 'before' && name === 'rename' && to === at('知识库/码头'), () => {
      mkdirSync(at('知识库/码头'), { recursive: true })
      writeFileSync(at('知识库/码头/船.md'), '外部')
    })
    await expect(files.move(scope, '知识库/港口', '知识库/码头')).rejects.toMatchObject({ code: 'knowledge/exists' })
    expect([text('知识库/港口/船.md'), text('知识库/码头/船.md')]).toEqual(['船', '外部'])
  })

  it.each(['file', 'folder'] as const)('uses another place for a deleted or restored %s when the name is taken midway', async kind => {
    const { files, scope, at, text } = await setup()
    mkdirSync(at('知识库/港口'))
    writeFileSync(at('知识库/港口/船.md'), '船')
    const [from, inside, second] = kind === 'file' ? [path, '', '知识库/灯塔 (2).md'] : ['知识库/港口', '/船.md', '知识库/港口 (2)']
    const content = text(from + inside)
    let taken = ''
    once((when, name, to) => when === 'before' && name !== 'rename' && to.includes('.trash') && to.endsWith(from.slice(4)), () => {
      const slot = join(at('知识库/.trash'), readdirOnly(at('知识库/.trash')), from.slice(4))
      taken = slot
      writeFileSync(slot, '外部')
    })
    const removed = await files.trash(scope, from)
    expect(readFileSync(taken, 'utf8')).toBe('外部')
    expect(text(removed.path + inside)).toBe(content)
    const race = once((when, name, to) => when === 'before' && name !== 'rename' && to === at(from), () => { writeFileSync(at(from), '外部') })
    expect(await files.restore(scope, removed.path)).toBe(second)
    expect(race.ran()).toBe(true)
    expect(text(from)).toBe('外部')
    expect(text(second + inside)).toBe(content)
  })

  it('deletes the version on disk when an editor replaces the file midway', async () => {
    const { files, scope, at, text } = await setup()
    once((when, name, _to, from) => when === 'after' && name === 'link' && from === at(path), () => { swap(at(path), '外部') })
    const removed = await files.trash(scope, path)
    expect(existsSync(at(path))).toBe(false)
    expect(text(removed.path)).toBe('外部')
  })

  it('suffixes a new folder whose name is taken midway only when both should be kept', async () => {
    const { files, scope, at } = await setup()
    const draft = { kind: 'folder', folder: '知识库', name: '港口' } as const
    const take = () => once((when, name, to) => when === 'before' && name === 'mkdir' && to === at('知识库/港口'), () => { mkdirSync(at('知识库/港口')) })
    take()
    await expect(files.create(scope, draft)).rejects.toMatchObject({ code: 'knowledge/exists' })
    rmSync(at('知识库/港口'), { recursive: true })
    take()
    expect(await files.create(scope, { ...draft, keepBoth: true })).toBe('知识库/港口 (2)')
  })
})

/** 目录中唯一的一项。 */
function readdirOnly(path: string): string {
  const names = readdirSync(path)
  const [name] = names
  if (names.length !== 1 || !name) throw new Error(`expected one entry, found ${names.join(', ')}`)
  return name
}
