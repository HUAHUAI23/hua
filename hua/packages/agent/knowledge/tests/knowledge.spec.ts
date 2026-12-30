import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { ScriptIdSchema } from '@hua/contracts'
import { uuidv7 } from '@hua/ids'
import { expect, it } from 'vitest'
import type { KnowledgeHandoffId, KnowledgeSession } from '../src/types.ts'
import { libraryFixture } from './setup.ts'

const signal = new AbortController().signal
const session = (id: string, cwd: string): KnowledgeSession => ({ id: brandString<KnowledgeSession['id']>(id), cwd })

it('edits metadata, refuses ambiguous names, and restores the same folder and references', async () => {
  const { ctx, files, scope, library, home, projectId } = await libraryFixture()
  const { knowledge } = ctx
  for (const name of ['', '  ', '\0', 'x'.repeat(129)]) {
    expect(() => knowledge.createLibrary({ name })).toThrow(expect.objectContaining({ code: 'knowledge/invalid-name' }))
  }
  const edited = knowledge.updateLibrary(library.id, { name: ' North ', description: '说明', cover: '🌊' })
  expect(edited).toMatchObject({ name: 'North', source: 'local', description: '说明', cover: '🌊' })
  const owner = { kind: 'workspace', id: projectId } as const
  knowledge.reference(owner, library.id, true)
  const path = await files.create(scope, { kind: 'file', name: '海岛', folder: '知识库', text: '外景' })
  expect(existsSync(join(home, '知识库'))).toBe(false)
  knowledge.deleteLibrary(library.id)
  expect(knowledge.libraries(true)).toMatchObject([{ id: library.id }])
  await expect(files.read(scope, path, signal)).rejects.toMatchObject({ code: 'knowledge/missing' })
  expect(knowledge.references(owner)).toEqual([])
  knowledge.createLibrary({ name: 'north' })
  expect(() => knowledge.restoreLibrary(library.id)).toThrow(expect.objectContaining({ code: 'knowledge/exists' }))
  expect(knowledge.restoreLibrary(library.id, '新北')).toEqual({ ...edited, name: '新北' })
  expect(knowledge.references(owner)).toEqual([{ libraryId: library.id, enabled: true }])
  expect(await files.read(scope, path, signal)).toMatchObject({ text: '外景' })
})

it('交接整批写入，失败或中止后保留原引用和其他操作新增的引用', async () => {
  const { ctx, library, projectId } = await libraryFixture()
  const { knowledge } = ctx
  const owner = { kind: 'workspace', id: projectId } as const
  const first = knowledge.createLibrary({ name: '第一本' })
  const second = knowledge.createLibrary({ name: '第二本' })
  const batch = [library.id, first.id, second.id]
  const handoff = brandString<KnowledgeHandoffId>(uuidv7())
  const references = () => knowledge.references(owner).map(ref => ref.libraryId)
  knowledge.reference(owner, library.id, true)
  knowledge.deleteLibrary(second.id)
  expect(() => knowledge.handoffReferences(owner, handoff, batch, 'add')).toThrow(expect.objectContaining({ code: 'knowledge/missing' }))
  expect(references()).toEqual([library.id])
  knowledge.restoreLibrary(second.id)
  expect(knowledge.handoffReferences(owner, handoff, [...batch, first.id], 'add')).toEqual([first.id, second.id])
  expect(knowledge.handoffReferences(owner, brandString<KnowledgeHandoffId>(uuidv7()), batch, 'undo')).toEqual([])
  knowledge.reference(owner, first.id, false)
  knowledge.reference(owner, first.id, true)
  expect(knowledge.handoffReferences(owner, handoff, batch, 'undo')).toEqual([second.id])
  expect(knowledge.handoffReferences(owner, handoff, batch, 'undo')).toEqual([])
  expect(references()).toEqual([library.id, first.id])
})

it('combines workspace defaults and per-session overrides, keeping works independent', async () => {
  const { ctx, library, home, projectId } = await libraryFixture()
  const { knowledge } = ctx
  const second = knowledge.createLibrary({ name: '南' })
  const talk = session('chat', home)
  const other = session('other', home)
  const scriptId = ScriptIdSchema.parse(uuidv7())
  const writing = session('writing-' + scriptId, home)
  const workspace = { kind: 'workspace', id: projectId } as const
  const conversation = { kind: 'conversation', id: talk.id } as const
  knowledge.reference(workspace, library.id, true)
  knowledge.reference(conversation, library.id, false)
  knowledge.reference(conversation, second.id, true)
  expect(knowledge.effective(talk)).toEqual([second])
  expect(knowledge.effective(other)).toEqual([library])
  expect(knowledge.effective(writing)).toEqual([])
  knowledge.reference({ kind: 'work', id: scriptId }, second.id, true)
  knowledge.reference({ kind: 'work', id: ScriptIdSchema.parse(uuidv7()) }, library.id, true)
  expect(knowledge.effective(writing)).toEqual([second])
  knowledge.reference(conversation, library.id, null)
  expect(knowledge.effective(talk)).toEqual([library, second])
  knowledge.reference(workspace, library.id, false)
  expect(knowledge.effective(other)).toEqual([])
  expect(knowledge.libraries()).toHaveLength(2)
})

it('rejects invalid first writes before creating or referencing a workspace library', async () => {
  const { ctx, files, library, projectId } = await libraryFixture({ maxFileBytes: 8 })
  const draft = { kind: 'file', folder: '知识库', name: '甲' } as const
  for (const [patch, code] of [
    [{ name: 'a/b' }, 'knowledge/invalid-name'],
    [{ name: '' }, 'knowledge/invalid-name'],
    [{ text: '甲乙丙' }, 'knowledge/too-large'],
    [{ text: '\0' }, 'knowledge/not-text'],
    [{ folder: '其他' }, 'knowledge/invalid-path'],
    [{ folder: '知识库/../外部', keepBoth: true }, 'knowledge/invalid-path'],
  ] as const) {
    await expect(files.create({ projectId }, { ...draft, ...patch })).rejects.toMatchObject({ code })
    expect(ctx.knowledge.libraries()).toEqual([library])
    expect(ctx.knowledge.references({ kind: 'workspace', id: projectId })).toEqual([])
  }
})

it('moves a pinned file over a stale pin without affecting a similarly named file', async () => {
  const { ctx, files, scope, library, at } = await libraryFixture()
  const add = async (name: string) => {
    const path = await files.create(scope, { kind: 'file', folder: '知识库', name, text: name })
    await files.setAlways(library.id, path, true)
    return path
  }
  const from = await add('甲')
  const to = await add('乙')
  const other = await add('乙.md.md')
  await expect(files.move(scope, from, to)).rejects.toMatchObject({ code: 'knowledge/exists' })
  expect(ctx.knowledge.pinned(library.id)).toEqual([from, to, other])
  rmSync(at(to))
  await files.move(scope, from, to)
  expect(ctx.knowledge.pinned(library.id)).toEqual([to, other])
  expect(existsSync(at(from))).toBe(false)
  expect(await files.read(scope, to, signal)).toMatchObject({ text: '甲' })
})

it('clears stale destination pins before restoring a folder and its own pins', async () => {
  const { ctx, files, scope, library, at } = await libraryFixture()
  const folder = '知识库/港'
  const draft = { kind: 'file', folder, name: '甲' } as const
  const path = await files.create(scope, { ...draft, text: '原文' })
  await files.setAlways(library.id, path, true)
  const removed = await files.trash(scope, folder)
  for (const name of ['甲', '乙']) {
    const replacement = await files.create(scope, { ...draft, name })
    await files.setAlways(library.id, replacement, true)
  }
  rmSync(at(folder), { recursive: true })
  expect(await files.restore(scope, removed.path)).toBe(folder)
  expect(ctx.knowledge.pinned(library.id)).toEqual([path])
  expect(await files.read(scope, path, signal)).toMatchObject({ text: '原文' })
})

it('only creates a default library on first page write and keeps pins through folder moves and restore collisions', async () => {
  const { ctx, files, projectId, home } = await libraryFixture()
  const scope = { projectId }
  expect((await files.list(scope, signal)).entries).toEqual([])
  expect(ctx.knowledge.libraries()).toHaveLength(1)
  const folder = await files.create(scope, { kind: 'folder', folder: '知识库', name: '港' })
  const path = await files.create(scope, { kind: 'file', folder, name: '船', text: '旧船' })
  const [book] = ctx.knowledge.effective(session('chat', home))
  expect.assert(book)
  await files.setAlways(book.id, path, true)
  await files.move(scope, folder, '知识库/港口')
  const removed = await files.trash(scope, '知识库/港口/船.md')
  await files.create(scope, { kind: 'file', folder: '知识库/港口', name: '船', text: '新船' })
  expect((await files.catalog(session('chat', home), signal)).pinned).toEqual([])
  const restored = await files.restore(scope, removed.path)
  expect(ctx.knowledge.pinned(book.id)).toEqual([restored])
  expect((await files.catalog(session('chat', home), signal)).pinned).toMatchObject([{ text: '旧船' }])
})

it('rejects a symlink replacing the entire library folder', async () => {
  const { ctx, home, files } = await libraryFixture()
  const { id } = ctx.knowledge.createLibrary({ name: '链接' })
  mkdirSync(join(home, '知识库'))
  writeFileSync(join(home, '知识库', '私密.md'), '私密')
  symlinkSync(home, join(ctx.knowledge.root, id), 'junction')
  await expect(files.read({ libraryId: id }, '知识库/私密.md', signal)).rejects.toMatchObject({ code: 'knowledge/invalid-path' })
})
