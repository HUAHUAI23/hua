/** 知识库页面在真实目录上的浏览、保存、整理、恢复和变化通知。 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import { newProjectId } from '@hua/ids'
import { expect, it, onTestFinished } from 'vitest'
import { KnowledgeFilesController } from '../src/files.ts'

const { signal } = new AbortController()

async function setup(limits: Partial<{ maxScanEntries: number; maxFileBytes: number; maxSearchResults: number }> = {}) {
  const workspace = mkdtempSync(join(tmpdir(), 'hua-knowledge-page-'))
  onTestFinished(() => { rmSync(workspace, { recursive: true, force: true }) })
  const projectId = newProjectId()
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(LocalFileSystem, { cwd: workspace })
  ctx.provide('canvas', { workspaces: () => [{ projectId, path: workspace, title: 'A', sessionIds: [] }] } as never)
  const files = new KnowledgeFilesController(ctx, { maxScanEntries: 100, maxFileBytes: 1000, maxSearchResults: 5, ...limits })
  const at = (path: string) => join(workspace, path)
  return { files, scope: { projectId }, workspace, at }
}

it('creates the folder on first use, lists nested entries and hides links, dot entries and other formats', async () => {
  const { files, scope, at } = await setup()
  expect(await files.list(scope, signal)).toEqual({ entries: [], truncated: false })
  expect(existsSync(at('知识库'))).toBe(false)
  expect(await files.create(scope, { kind: 'file', folder: '知识库', name: '灯塔', text: '雾' })).toBe('知识库/灯塔.md')
  expect(await files.create(scope, { kind: 'folder', folder: '知识库', name: '港口' })).toBe('知识库/港口')
  expect(await files.create(scope, { kind: 'file', folder: '知识库/港口', name: '船.txt' })).toBe('知识库/港口/船.txt')
  writeFileSync(at('知识库/录音.wav'), '')
  writeFileSync(at('知识库/.隐藏.md'), '')
  symlinkSync(at('知识库/港口'), at('知识库/链接'), 'junction')
  const { entries } = await files.list(scope, signal)
  expect(entries.map(entry => entry.path).toSorted()).toEqual(['知识库/港口', '知识库/港口/船.txt', '知识库/灯塔.md'].toSorted())
  await expect(files.list({ projectId: newProjectId() }, signal)).rejects.toMatchObject({ code: 'knowledge/workspace-unavailable' })
})

it('never replaces an existing name and only suffixes when both should be kept', async () => {
  const { files, scope, at } = await setup()
  const draft = { kind: 'file', folder: '知识库', name: '灯塔.txt', text: '一' } as const
  await files.create(scope, draft)
  await expect(files.create(scope, { ...draft, text: '二' })).rejects.toMatchObject({ code: 'knowledge/exists' })
  const kept = await Promise.all([1, 2].map(() => files.create(scope, { ...draft, text: '二', keepBoth: true })))
  expect(kept.toSorted()).toEqual(['知识库/灯塔 (2).txt', '知识库/灯塔 (3).txt'])
  expect(readFileSync(at('知识库/灯塔.txt'), 'utf8')).toBe('一')
  for (const name of ['', 'a/b', 'CON', '.隐藏', '尾点.']) {
    await expect(files.create(scope, { ...draft, name })).rejects.toMatchObject({ code: 'knowledge/invalid-name' })
  }
  expect(await files.create(scope, { ...draft, name: 'a:b.md', keepBoth: true })).toBe('知识库/a_b.md')
})

it('saves exact text and reports an external edit or removal without writing', async () => {
  const { files, scope, at } = await setup()
  const path = await files.create(scope, { kind: 'file', folder: '知识库', name: '灯塔', text: '\uFEFF一\r\n二' })
  const opened = await files.read(scope, path, signal)
  expect(opened.text).toBe('\uFEFF一\r\n二')
  const saved = await files.write(scope, path, '\uFEFF一\r\n三', opened.version)
  expect(saved.status).toBe('saved')
  expect(readFileSync(at(path), 'utf8')).toBe('\uFEFF一\r\n三')
  writeFileSync(at(path), '外部编辑器写入')
  expect(await files.write(scope, path, '我的修改', opened.version)).toMatchObject({ status: 'conflict', current: { text: '外部编辑器写入' } })
  expect(readFileSync(at(path), 'utf8')).toBe('外部编辑器写入')
  rmSync(at(path))
  expect(await files.write(scope, path, '我的修改', opened.version)).toEqual({ status: 'conflict', current: null })
  expect(existsSync(at(path))).toBe(false)
  expect(await files.write(scope, path, '我的修改', null)).toMatchObject({ status: 'saved' })
  expect(await files.write(scope, path, '再次新建', null)).toMatchObject({ status: 'conflict', current: { text: '我的修改' } })
})

it('refuses files that cannot be written back unchanged', async () => {
  const { files, scope, at } = await setup({ maxFileBytes: 8 })
  mkdirSync(at('知识库'))
  writeFileSync(at('知识库/编码.txt'), Buffer.from([0xb5, 0xc6, 0xcb, 0xfe]))
  writeFileSync(at('知识库/大.md'), '123456789')
  await expect(files.read(scope, '知识库/编码.txt', signal)).rejects.toMatchObject({ code: 'knowledge/not-text' })
  await expect(files.read(scope, '知识库/大.md', signal)).rejects.toMatchObject({ code: 'knowledge/too-large' })
  await expect(files.create(scope, { kind: 'file', folder: '知识库', name: '新', text: '123456789' })).rejects.toMatchObject({ code: 'knowledge/too-large' })
})

it('moves and renames without replacing, and rejects paths outside the folder', async () => {
  const { files, scope, workspace, at } = await setup()
  await files.create(scope, { kind: 'folder', folder: '知识库', name: '港口' })
  await files.create(scope, { kind: 'file', folder: '知识库', name: '灯塔', text: '雾' })
  await files.create(scope, { kind: 'file', folder: '知识库', name: '船', text: '帆' })
  await files.move(scope, '知识库/灯塔.md', '知识库/港口/灯塔.md')
  await files.move(scope, '知识库/港口', '知识库/码头')
  expect(readFileSync(at('知识库/码头/灯塔.md'), 'utf8')).toBe('雾')
  await expect(files.move(scope, '知识库/船.md', '知识库/码头/灯塔.md')).rejects.toMatchObject({ code: 'knowledge/exists' })
  await expect(files.move(scope, '知识库/码头', '知识库/码头/内')).rejects.toMatchObject({ code: 'knowledge/invalid-path' })
  await expect(files.move(scope, '知识库/船.md', '知识库/船.exe')).rejects.toMatchObject({ code: 'knowledge/invalid-path' })
  await expect(files.move(scope, '知识库/没有.md', '知识库/有.md')).rejects.toMatchObject({ code: 'knowledge/missing' })
  writeFileSync(join(workspace, '外.md'), '外')
  symlinkSync(workspace, at('知识库/链接'), 'junction')
  for (const path of ['外.md', '知识库/../外.md', '知识库/链接/外.md', '知识库//船.md', '/etc/a.md']) {
    await expect(files.read(scope, path, signal)).rejects.toMatchObject({ code: 'knowledge/invalid-path' })
    await expect(files.trash(scope, path)).rejects.toMatchObject({ code: 'knowledge/invalid-path' })
    await expect(files.write(scope, path, '', null)).rejects.toMatchObject({ code: 'knowledge/invalid-path' })
  }
  expect(readFileSync(join(workspace, '外.md'), 'utf8')).toBe('外')
})

it('recovers deleted files and folders, keeping whatever took their place', async () => {
  const { files, scope, at } = await setup()
  await files.create(scope, { kind: 'folder', folder: '知识库', name: '港口' })
  for (const name of ['灯塔', '船']) await files.create(scope, { kind: 'file', folder: '知识库/港口', name, text: name })
  writeFileSync(at('知识库/港口/.配置'), '隐藏')
  const file = await files.trash(scope, '知识库/港口/灯塔.md')
  const folder = await files.trash(scope, '知识库/港口')
  expect(folder.original).toBe('知识库/港口')
  expect((await files.list(scope, signal)).entries).toEqual([])
  // 重启后只能依靠磁盘上的内容。
  expect(await files.listDeleted(scope)).toEqual([folder, file])
  await expect(files.restore(scope, folder.path + '/船.md')).rejects.toMatchObject({ code: 'knowledge/invalid-path' })
  expect(await files.restore(scope, file.path)).toBe('知识库/港口/灯塔.md')
  expect(await files.restore(scope, folder.path)).toBe('知识库/港口 (2)')
  expect(readFileSync(at('知识库/港口 (2)/船.md'), 'utf8')).toBe('船')
  expect(readFileSync(at('知识库/港口 (2)/.配置'), 'utf8')).toBe('隐藏')
  expect(readFileSync(at('知识库/港口/灯塔.md'), 'utf8')).toBe('灯塔')
  expect(await files.listDeleted(scope)).toEqual([])
  expect(existsSync(at('知识库/.trash'))).toBe(false)
  await expect(files.restore(scope, '知识库/港口/灯塔.md')).rejects.toMatchObject({ code: 'knowledge/invalid-path' })
})

it('restores the deleted item when files took the names of its folder or parents', async () => {
  const { files, scope, at } = await setup()
  await files.create(scope, { kind: 'folder', folder: '知识库', name: '港口' })
  await files.create(scope, { kind: 'file', folder: '知识库/港口', name: '灯塔', text: '雾' })
  const file = await files.trash(scope, '知识库/港口/灯塔.md')
  const folder = await files.trash(scope, '知识库/港口')
  writeFileSync(at('知识库/港口'), '同名文件')
  expect(await files.restore(scope, folder.path)).toBe('知识库/港口 (2)')
  expect(await files.restore(scope, file.path)).toBe('知识库/港口 (2)/灯塔.md')
  expect(readFileSync(at('知识库/港口'), 'utf8')).toBe('同名文件')
  await files.create(scope, { kind: 'file', folder: '知识库', name: '船', text: '旧' })
  const first = await files.trash(scope, '知识库/船.md')
  await files.create(scope, { kind: 'file', folder: '知识库', name: '船', text: '新' })
  expect(await files.restore(scope, first.path)).toBe('知识库/船 (2).md')
  expect(readFileSync(at('知识库/船 (2).md'), 'utf8')).toBe('旧')
})

it('finds names and text, and reports when results are cut', async () => {
  const { files, scope } = await setup({ maxSearchResults: 1 })
  await files.create(scope, { kind: 'file', folder: '知识库', name: 'Harbor', text: '第一行\n夜里的 Lighthouse 亮着' })
  expect(await files.search(scope, 'LIGHTHOUSE', signal)).toEqual({
    items: [{ path: '知识库/Harbor.md', snippet: '夜里的 Lighthouse 亮着' }], truncated: false,
  })
  expect(await files.search(scope, 'harbor', signal)).toEqual({ items: [{ path: '知识库/Harbor.md' }], truncated: false })
  await files.create(scope, { kind: 'file', folder: '知识库', name: 'Harbor 2' })
  expect(await files.search(scope, 'harbor', signal)).toMatchObject({ truncated: true })
  expect(await files.search(scope, ' ', signal)).toEqual({ items: [], truncated: false })
})

it('reports external creation, edits, and recreation of the folder', async () => {
  const { files, scope, at } = await setup()
  const controller = new AbortController()
  const frames = files.watch(scope, controller.signal)[Symbol.asyncIterator]()
  expect((await frames.next()).value).toEqual({ changed: false })
  const change = async (edit: () => void) => {
    const next = frames.next()
    edit()
    expect((await next).value).toEqual({ changed: true })
  }
  await change(() => { mkdirSync(at('知识库')); writeFileSync(at('知识库/灯塔.md'), '一') })
  await change(() => { writeFileSync(at('知识库/灯塔.md'), '外部修改') })
  await change(() => { renameSync(at('知识库'), at('备份')) })
  await change(() => { renameSync(at('备份'), at('知识库')) })
  const last = frames.next()
  controller.abort()
  // 取消前可能还有一帧来自上一次改名。
  if (!(await last).done) expect((await frames.next()).done).toBe(true)
})
