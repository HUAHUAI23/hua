/** 其他程序和助手不经过页面队列，在页面操作的各个磁盘步骤之间写入。双方内容都要保留。 */
import type * as NodeFs from 'node:fs/promises'
import {
  chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, statSync, unlinkSync,
  writeFileSync, writeSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { newProjectId } from '@hua/ids'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { KnowledgeFilesController } from '../src/files.ts'

/** 每个打开文件或改变目录的调用前后各运行一次，由用例决定在哪一步插入外部写入。 */
type Step = (when: 'before' | 'after', name: 'link' | 'copyFile' | 'rename' | 'mkdir' | 'open' | 'unlink', to: string, from: string) => void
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
  const copyFile = async (from: string, to: string, mode?: number) => {
    disk.step?.('before', 'copyFile', to, from)
    await real.copyFile(from, to, mode)
    disk.step?.('after', 'copyFile', to, from)
  }
  const open = async (path: string, flags?: string, mode?: number) => {
    disk.step?.('before', 'open', path, path)
    const file = await real.open(path, flags, mode)
    disk.step?.('after', 'open', path, path)
    return file
  }
  const unlink = async (path: string) => {
    disk.step?.('before', 'unlink', path, path)
    await real.unlink(path)
    disk.step?.('after', 'unlink', path, path)
  }
  return { ...real, link: wrap('link'), rename: wrap('rename'), mkdir, copyFile, open, unlink }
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

/** 新位置首次被使用的步骤。Windows 上移动文件夹没有占位这一步，直接改名。 */
function claims(when: string, name: string): boolean {
  return when === 'before' && (name !== 'rename' || process.platform === 'win32')
}

const writers = [writeFileSync, swap, writeOpened]
const disks = [{ disk: 'with hard links', noLinks: false }, { disk: 'without hard links', noLinks: true }]
const races = disks.flatMap(item => writers.map(write => ({ ...item, write, name: write.name })))

describe('saving', () => {
  it.each(races)('never loses an external $name on a disk $disk, whichever step it lands on', async ({ write, noLinks }) => {
    const { files, scope, at, opened, text, deleted } = await setup()
    disk.noLinks = noLinks
    const seen = new Set<string>()
    let steps = 0
    disk.step = (_when, name) => { steps++; seen.add(name) }
    expect(await files.write(scope, path, '我的', opened.version)).toMatchObject({ status: 'saved' })
    expect([...seen]).toEqual(expect.arrayContaining(['open', 'mkdir', 'rename', 'link', 'unlink', ...(noLinks ? ['copyFile'] : [])]))
    // 最后两步是打开新正文作最终核对。打开后才替换的文件等同于保存完成后的修改，此时旧句柄指向的原文件已清理。
    const late = write === swap ? 1 : write === writeOpened ? 2 : 0
    for (let target = 1; target <= steps - late; target++) {
      writeFileSync(at(path), '原文')
      opener = openSync(at(path), 'r+')
      let step = 0
      disk.step = () => { if (++step === target) write(at(path), '外部') }
      const result = await files.write(scope, path, '我的', opened.version)
      disk.step = undefined
      closeSync(opener)
      expect(text(path), `step ${String(target)}`).toBe('外部')
      expect(await deleted()).toEqual([])
      expect(result, `step ${String(target)}`).toMatchObject({ status: 'conflict', current: { text: '外部' } })
      // 冲突后按返回的版本选择「用我的修改」。
      if (result.status !== 'conflict' || !result.current) throw new Error('expected a conflict')
      expect(await files.write(scope, path, '我的', result.current.version)).toMatchObject({ status: 'saved' })
      expect(text(path)).toBe('我的')
      expect(existsSync(at('知识库/.trash'))).toBe(false)
    }
  })

  it.each(disks)('keeps both external versions when the place is taken again on a disk $disk', async ({ noLinks }) => {
    const { files, scope, at, opened, text, deleted } = await setup()
    disk.noLinks = noLinks
    const publish = noLinks ? 'copyFile' : 'link'
    // 原文件移走前被改写，放回时原位置又有了新文件。
    let step = 0
    disk.step = (when, name, to, from) => {
      if (when !== 'before') return
      if (step === 0 && name === 'rename' && from === at(path)) { step++; writeFileSync(at(path), '外部') }
      else if (step === 1 && name === publish && to === at(path)) { step++; writeFileSync(at(path), '又一份') }
    }
    expect(await files.write(scope, path, '我的', opened.version)).toMatchObject({ status: 'conflict', current: { text: '又一份' } })
    expect(step).toBe(2)
    expect(text(path)).toBe('又一份')
    expect(await deleted()).toEqual(['外部'])
  })

  it.each(disks)('keeps external edits of both the old and the new file on a disk $disk', async ({ noLinks }) => {
    const { files, scope, at, opened, text, deleted } = await setup()
    disk.noLinks = noLinks
    opener = openSync(at(path), 'r+')
    const race = once((when, name, to) => when === 'before' && name === 'unlink' && to.endsWith('灯塔.md') && readFileSync(to, 'utf8') === '原文', () => {
      writeOpened(path, '外部')
      writeFileSync(at(path), '又一份')
    })
    expect(await files.write(scope, path, '我的', opened.version)).toMatchObject({ status: 'conflict', current: { text: '又一份' } })
    closeSync(opener)
    expect(race.ran()).toBe(true)
    expect(text(path)).toBe('又一份')
    expect(await deleted()).toEqual(['外部'])
  })

  it('leaves a file alone that took the place of the staged text', async () => {
    const { files, scope, opened, text, deleted } = await setup()
    let taken = ''
    disk.step = (when, name, to) => {
      if (taken || when !== 'before' || name !== 'open' || !to.includes('.trash')) return
      taken = to
      writeFileSync(to, '外部')
    }
    expect(await files.write(scope, path, '我的', opened.version)).toMatchObject({ status: 'saved' })
    expect(text(path)).toBe('我的')
    expect(readFileSync(taken, 'utf8')).toBe('外部')
    expect(await deleted()).toEqual(['外部'])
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
    once((when, name, _to, from) => when === 'before' && name === 'rename' && from === at(path), () => { unlinkSync(at(path)) })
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
  const moved = '知识库/新名.md'
  it.each(races.flatMap(race => (['move', 'trash', 'restore'] as const).map(action => ({ ...race, action }))))(
    'never loses an external $name during $action on a disk $disk, whichever step it lands on', async ({ write, noLinks, action }) => {
      const { files, scope, at, text, deleted } = await setup()
      disk.noLinks = noLinks
      /** 重新开始一次操作，返回外部程序正在编辑的文件。 */
      const prepare = async (): Promise<string> => {
        rmSync(at('知识库'), { recursive: true })
        mkdirSync(at('知识库'))
        writeFileSync(at(path), '原文')
        return action === 'restore' ? (await files.trash(scope, path)).path : path
      }
      const run = async (from: string): Promise<void> => {
        if (action === 'move') await files.move(scope, from, moved)
        else await files[action](scope, from)
      }
      let from = await prepare()
      let steps = 0
      disk.step = () => { steps++ }
      await run(from)
      expect(steps).toBeGreaterThan(3)
      for (let target = 1; target <= steps; target++) {
        disk.step = undefined
        from = await prepare()
        opener = openSync(at(from), 'r+')
        let step = 0
        let wrote = false
        disk.step = () => {
          // 恢复完成后，「最近删除」中的上级目录可能已清理，此时外部程序也无法写入。
          if (++step !== target || !existsSync(dirname(at(from)))) return
          wrote = true
          write(at(from), '外部')
        }
        await run(from)
        disk.step = undefined
        closeSync(opener)
        const left = [path, moved].filter(item => existsSync(at(item))).map(text)
        if (wrote) expect([...left, ...await deleted()], `step ${String(target)}`).toContain('外部')
      }
    })

  it.each(disks)('leaves a moved file in the trash when both places are taken on a disk $disk', async ({ noLinks }) => {
    const { files, scope, at, text, deleted } = await setup()
    disk.noLinks = noLinks
    once((when, name, to) => claims(when, name) && to === at(moved), () => {
      writeFileSync(at(moved), '外部')
      writeFileSync(at(path), '又一份')
    })
    await expect(files.move(scope, path, moved)).rejects.toMatchObject({ code: 'knowledge/exists' })
    expect([text(moved), text(path)]).toEqual(['外部', '又一份'])
    expect(await deleted()).toEqual(['原文'])
  })

  it.each(['file', 'folder'] as const)('reports a taken name when the target of a moved %s appears midway', async kind => {
    const { files, scope, at, text } = await setup()
    if (kind === 'folder') {
      mkdirSync(at('知识库/港口'))
      writeFileSync(at('知识库/港口/船.md'), '船')
    }
    const [from, to] = kind === 'file' ? [path, '知识库/新名.md'] : ['知识库/港口', '知识库/新名']
    const race = once((when, name, target) => claims(when, name) && target === at(to), () => { writeFileSync(at(to), '外部') })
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

  it.each(['file', 'folder'] as const)('uses another place for a restored %s when the name is taken midway', async kind => {
    const { files, scope, at, text } = await setup()
    mkdirSync(at('知识库/港口'))
    writeFileSync(at('知识库/港口/船.md'), '船')
    const [from, inside, second] = kind === 'file' ? [path, '', '知识库/灯塔 (2).md'] : ['知识库/港口', '/船.md', '知识库/港口 (2)']
    const content = text(from + inside)
    const removed = await files.trash(scope, from)
    expect(text(removed.path + inside)).toBe(content)
    const race = once((when, name, to) => claims(when, name) && to === at(from), () => { writeFileSync(at(from), '外部') })
    expect(await files.restore(scope, removed.path)).toBe(second)
    expect(race.ran()).toBe(true)
    expect(text(from)).toBe('外部')
    expect(text(second + inside)).toBe(content)
  })

  it('deletes the version on disk when an editor replaces the file midway', async () => {
    const { files, scope, at, text } = await setup()
    once((when, name, _to, from) => when === 'before' && name === 'rename' && from === at(path), () => { swap(at(path), '外部') })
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
