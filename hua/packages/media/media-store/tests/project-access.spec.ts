import { ReadableStream } from 'node:stream/web'
import sharp from 'sharp'
import { newCanvasId, newGenTaskId, newMediaObjectId, newProjectId, type ProjectId } from '@hua/ids'
import { createTestEnvironment } from '@hua/test-support'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Config, MEDIA_MIGRATIONS } from '../src/index.ts'
import { Store } from '../src/store.ts'

async function fixture(purpose: 'upload' | 'generation_output' | 'derived' = 'upload') {
  const env = await createTestEnvironment()
  onTestFinished(() => env.cleanup())
  const { home, database } = env
  database.registerMigrations('media', MEDIA_MIGRATIONS)
  database.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
  database.registerBackupTable({ table: 'media_refs', entityType: 'media_ref' })
  const store = new Store(database, home, Config({}))
  store.registerOwnerKind('canvas', 'backup')
  store.registerOwnerKind('task', 'local')
  const a = newProjectId()
  const b = newProjectId()
  const projects = new Map<string, ProjectId>([['canvas-a', a], ['canvas-b', b], ['task-a', a]])
  const bytes = await sharp({ create: { width: 3, height: 2, channels: 3, background: 'blue' } }).png().toBuffer()
  const { id } = await store.importStream(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  }), { purpose })
  return { store, id, a, b, projects, bytes, database }
}

it('grants each project that references shared media and denies a project without a reference', async () => {
  const { store, id, a, b, projects } = await fixture()
  store.registerOwnerScope('canvas', owner => projects.get(owner))
  store.registerOwnerScope('task', owner => projects.get(owner))
  expect(store.projectAccess(a, id)).toBe(false)
  store.ref(id, { kind: 'canvas', id: 'canvas-a', role: 'image' })
  expect(store.projectAccess(a, id)).toBe(true)
  expect(store.projectAccess(b, id)).toBe(false)
  store.ref(id, { kind: 'canvas', id: 'canvas-b', role: 'image' })
  expect([store.projectAccess(a, id), store.projectAccess(b, id)]).toEqual([true, true])
})

it('loses access when the last reference of a project is removed, including runtime references', async () => {
  const { store, id, a, b, projects } = await fixture()
  store.registerOwnerScope('canvas', owner => projects.get(owner))
  store.registerOwnerScope('task', owner => projects.get(owner))
  store.ref(id, { kind: 'canvas', id: 'canvas-a', role: 'image' })
  store.ref(id, { kind: 'task', id: 'task-a', role: 'output' })
  store.unref(id, { kind: 'canvas', id: 'canvas-a', role: 'image' })
  expect(store.projectAccess(a, id)).toBe(true)
  store.unref(id, { kind: 'task', id: 'task-a', role: 'output' })
  expect(store.projectAccess(a, id)).toBe(false)
  expect(store.projectAccess(b, id)).toBe(false)
})

it('fails loud for an active owner kind without a resolver and accepts one resolver per kind', async () => {
  const { store, id, a, projects } = await fixture()
  const dispose = store.registerOwnerScope('canvas', owner => projects.get(owner))
  expect(() => store.registerOwnerScope('canvas', () => a)).toThrow(expect.objectContaining({ code: 'HUA_MEDIA_REFERENCE_CONFLICT' }))
  store.ref(id, { kind: 'canvas', id: 'canvas-a', role: 'image' })
  store.ref(id, { kind: 'task', id: 'task-a', role: 'output' })
  expect(() => store.projectAccess(a, id)).toThrow(expect.objectContaining({ code: 'HUA_MEDIA_OWNER_SCOPE_MISSING' }))
  store.registerOwnerScope('task', () => undefined)
  expect(store.projectAccess(a, id)).toBe(true)
  dispose()
  expect(() => store.projectAccess(a, id)).toThrow(expect.objectContaining({ code: 'HUA_MEDIA_OWNER_SCOPE_MISSING' }))
})

it('distinguishes retention and output references for the same task', async () => {
  const { store, id, a } = await fixture()
  store.registerOwnerScope('task', (_, role) => role === 'result' ? a : undefined)
  const owner = { kind: 'task', id: 'task-a' }
  store.ref(id, { ...owner, role: 'input' })
  expect(store.projectAccess(a, id)).toBe(false)
  store.ref(id, { ...owner, role: 'result' })
  expect(store.projectAccess(a, id)).toBe(true)
})

it('lists each original once and keeps task prompts and file names inside the selected workspace', async () => {
  const { store, id, a, b } = await fixture()
  const canvasId = newCanvasId()
  const task = newGenTaskId()
  const tasks = { get: () => ({ origin: { canvasId }, model: 'test', draft: { params: { prompt: '雨夜老港口' } } }) }
  store.registerOwnerScope('task', () => a)
  store.registerOwnerKind('library_upload', 'backup')
  store.registerOwnerScope('library_upload', () => b)
  store.ref(id, { kind: 'task', id: task, role: 'input' })
  expect(store.list({ projectId: a }, tasks).items).toEqual([])
  store.ref(id, { kind: 'task', id: task, role: 'result' })
  store.ref(id, { kind: 'library_upload', id: b, role: 'Harbor.png' })
  expect(store.list({}, tasks).items).toHaveLength(1)
  expect(store.list({ projectId: a, kind: 'image', source: 'generated', canvasId, search: '港口' }, tasks).items)
    .toMatchObject([{ id, title: '雨夜老港口', projectIds: [a] }])
  expect(store.list({ projectId: b, search: '港口' }, tasks).items).toEqual([])
  expect(store.list({ projectId: b, search: 'HARBOR', source: 'upload' }, tasks).items)
    .toMatchObject([{ id, title: 'Harbor.png', canvasIds: [] }])
  expect(store.list({ projectId: a, search: 'Harbor' }, tasks).items).toEqual([])
})

it.each(['generation_output', 'upload'] as const)('keeps reuse local to the workspace after %s wins deduplication', async first => {
  const { store, a, b, id } = await fixture(first)
  const canvasId = newCanvasId()
  const task = newGenTaskId()
  const tasks = { get: () => ({ origin: { canvasId }, model: 'model', draft: { params: { prompt: 'Lighthouse' } } }) }
  store.registerOwnerScope('task', () => a)
  store.ref(id, { kind: 'task', id: task, role: 'result' })
  store.registerOwnerKind('library_upload', 'backup')
  store.registerOwnerScope('library_upload', () => b)
  store.ref(id, { kind: 'library_upload', id: b, role: 'shore.png' })
  store.registerOwnerKind('story_asset_image', 'backup')
  store.registerOwnerScope('story_asset_image', key => key === 'left' ? a : b)
  for (const key of ['left', 'right']) store.ref(id, { kind: 'story_asset_image', id: key, role: 'original' })
  store.registerOwnerKind('canvas_node', 'backup')
  store.registerOwnerScope('canvas_node', () => a)
  store.ref(id, { kind: 'canvas_node', id: canvasId + ':node:slot', role: 'source' })
  expect(store.list({ canvasId, source: 'upload' }, tasks).items).toEqual([])
  expect(store.list({ source: 'generated' }, tasks).items).toMatchObject([{ id, title: 'Lighthouse', projectIds: [a] }])
  expect(store.list({ source: 'upload' }, tasks).items).toMatchObject([{ id, title: 'shore.png', projectIds: [b] }])
  expect(store.list({}, tasks).items).toHaveLength(1)
})

it.each(['generation_output', 'upload'] as const)('filters shared bytes by each active source after importing %s first', async first => {
  const { store, id, a, b, bytes } = await fixture(first)
  const task = { kind: 'task', id: newGenTaskId(), role: 'result' }
  const upload = { kind: 'library_upload', id: b, role: 'port.png' }
  store.registerOwnerKind('library_upload', 'backup')
  store.registerOwnerScope('library_upload', () => b)
  store.registerOwnerScope('task', () => a)
  const generatedFirst = first === 'generation_output'
  store.ref(id, generatedFirst ? task : upload)
  const reused = await store.importStream(ReadableStream.from([bytes]), {
    purpose: generatedFirst ? 'upload' : 'generation_output', owner: generatedFirst ? upload : task,
  })
  expect(reused.id).toBe(id)
  expect(store.list({}).items).toHaveLength(1)
  expect(store.list({ projectId: b }).items).toMatchObject([{ id, source: 'upload', title: 'port.png' }])
  expect(store.list({ projectId: a }).items).toMatchObject([{ id, source: 'generated', title: '' }])
  expect(store.list({ source: 'upload' }).items).toMatchObject([{ id, projectIds: [b] }])
  expect(store.list({ source: 'generated' }).items).toMatchObject([{ id, projectIds: [a], title: '' }])
  expect(store.list({ source: 'generated', search: 'port' }).items).toEqual([])
  expect(store.list({ search: 'port' }).items).toMatchObject([{ id, source: 'upload' }])
  store.unref(id, task)
  expect(store.list({ source: 'generated' }).items).toEqual([])
})

it('lists a derived frame only while an original reference exists', async () => {
  const { store, id, b, bytes } = await fixture('derived')
  store.registerOwnerScope('task', () => b)
  store.ref(id, { kind: 'task', id: newGenTaskId(), role: 'input' })
  expect(store.list({}).items).toEqual([])
  store.registerOwnerKind('library_upload', 'backup')
  store.registerOwnerScope('library_upload', () => b)
  const owner = { kind: 'library_upload', id: b, role: 'frame.png' }
  const uploaded = await store.importStream(ReadableStream.from([bytes]), { purpose: 'upload', owner })
  expect(uploaded.id).toBe(id)
  expect(store.list({}).items).toMatchObject([{ id, source: 'upload', title: 'frame.png' }])
  expect(store.list({ projectId: b, source: 'upload' }).items).toMatchObject([{ id }])
  store.unref(id, owner)
  expect(store.list({ projectId: b }).items).toEqual([])
  expect(store.list({}).items).toEqual([])
  store.ref(id, { kind: 'task', id: newGenTaskId(), role: 'result' })
  expect(store.list({ projectId: b }).items).toMatchObject([{ id, source: 'generated' }])
})

it('matches prompts and names only on references satisfying both canvas and workspace', async () => {
  const { store, id, a, b } = await fixture()
  const results = ['松林', '海港', '山谷'].map((prompt, i) => ({
    id: newGenTaskId(), project: i === 2 ? b : a, prompt, canvasId: newCanvasId(),
  }))
  const tasks = { get(taskId: string) {
    const item = results.find(r => r.id === taskId)
    if (item) return { origin: { canvasId: item.canvasId }, model: 'test', draft: { params: { prompt: item.prompt } } }
  } }
  store.registerOwnerScope('task', taskId => results.find(r => r.id === taskId)?.project)
  store.registerOwnerKind('library_upload', 'backup')
  store.registerOwnerScope('library_upload', () => b)
  store.ref(id, { kind: 'library_upload', id: b, role: 'secret.png' })
  for (const result of results) store.ref(id, { kind: 'task', id: result.id, role: 'result' })
  for (const { canvasId, prompt, project } of results) {
    for (const scope of [{ canvasId }, { canvasId, projectId: project }]) {
      expect(store.list(scope, tasks).items).toMatchObject([{ id, title: prompt, prompt, model: 'test', sourceCanvasId: canvasId, projectIds: [project], canvasIds: [canvasId] }])
      for (const search of ['secret', ...results.filter(r => r.canvasId !== canvasId).map(r => r.prompt)]) {
        expect(store.list({ ...scope, search }, tasks).items).toEqual([])
      }
    }
    expect(store.list({ canvasId, projectId: project === a ? b : a }, tasks).items).toEqual([])
  }
})

it('paginates by time and ID, excluding derived bytes and rejecting invalid cursors and limits', async () => {
  const { store, id } = await fixture()
  const add = async (width: number, purpose: 'upload' | 'derived') => {
    const png = await sharp({ create: { width, height: 4, channels: 3, background: 'blue' } }).png().toBuffer()
    return store.importStream(ReadableStream.from([png]), { purpose })
  }
  const second = await add(5, 'upload')
  await add(6, 'derived')
  store.database.transaction(db => db.run('UPDATE media_objects SET created_at=1234'))
  const first = store.list({ limit: 1 })
  expect(first.items).toHaveLength(1)
  expect(first.next).toBeDefined()
  const last = store.list({ limit: 1, cursor: first.next! })
  expect(last.next).toBeUndefined()
  expect([...first.items, ...last.items].map(item => item.id)).toEqual([id, second.id].sort().reverse())
  expect(() => store.list({ limit: 0 })).toThrow()
  expect(() => store.list({ cursor: 'invalid' })).toThrow()
  expect(store.list({ kind: 'movie' }).items).toEqual([])
})

it('removes library owners together, preserves canvas bytes and rejects stale confirmations after reimport', async () => {
  const { store, id, a, b, bytes, projects } = await fixture()
  store.registerOwnerScope('canvas', owner => projects.get(owner))
  store.registerOwnerKind('library_upload', 'backup')
  store.registerOwnerScope('library_upload', owner => owner === a ? a : b)
  const owner = { kind: 'library_upload', id: b, role: 'frame.png' }
  store.ref(id, owner)
  store.ref(id, { ...owner, id: a })
  store.ref(id, { kind: 'canvas', id: 'canvas-a', role: 'upload' })
  const first = store.list({}).items[0]!
  expect(() => { store.removeFromLibrary([first, first]) }).toThrow()
  expect(store.list({ projectId: b }).items).toHaveLength(1)
  store.removeFromLibrary([first])
  expect(store.list({}).items).toEqual([])
  expect(store.projectAccess(a, id)).toBe(true)
  expect(store.projectAccess(b, id)).toBe(false)
  expect(store.get(id)?.id).toBe(id)
  await store.importStream(ReadableStream.from([bytes]), { purpose: 'upload', owner })
  const second = store.list({}).items[0]!
  expect(second.revision).toBeGreaterThan(first.revision)
  expect(() => { store.removeFromLibrary([first]) }).toThrow()
  expect(store.list({ projectId: b }).items).toHaveLength(1)
})

it('pages through 1000 originals with identical timestamps without omissions or duplicates', async () => {
  const { store, database } = await fixture()
  database.transaction(db => {
    for (let i = 1; i < 1000; i++) {
      const id = newMediaObjectId()
      db.writeSyncable('media_objects', {
        id, sha256: i.toString(16).padStart(64, '0'), bytes: 128, mime: 'image/png',
        purpose: 'upload', source_kind: 'stream', status: 'ready',
      })
      db.run(`INSERT INTO media_local_state(media_id,availability,created_at,updated_at) VALUES(?,'available',0,0)`, [id])
    }
    db.run('UPDATE media_objects SET created_at=1')
  })
  const ids = new Set<string>()
  let page = store.list({})
  for (;;) {
    expect(page.items.length).toBeLessThanOrEqual(48)
    for (const item of page.items) {
      expect(ids.has(item.id)).toBe(false)
      ids.add(item.id)
    }
    if (!page.next) break
    page = store.list({ cursor: page.next })
  }
  expect(ids.size).toBe(1000)
})

it('skips unrelated canvas reads before reporting damage to a shared upload', async () => {
  const { store, id, a } = await fixture()
  const broken = newCanvasId()
  const resolve = vi.fn(() => a)
  const details = vi.fn(() => { throw new Error('corrupt snapshot') })
  store.registerOwnerKind('canvas_node', 'backup')
  store.registerOwnerScope('canvas_node', resolve, details)
  for (const node of ['first', 'second']) {
    store.ref(id, { kind: 'canvas_node', id: broken + ':' + node, role: 'upload' })
  }
  expect(store.list({ canvasId: newCanvasId() })).toEqual({ items: [] })
  expect(store.list({ kind: 'audio' })).toEqual({ items: [] })
  expect(resolve).not.toHaveBeenCalled()
  expect(store.list({ source: 'generated' })).toEqual({ items: [] })
  expect(details).not.toHaveBeenCalled()
  expect(store.list({ canvasId: broken })).toMatchObject({
    items: [{ id, title: '', canvasIds: [broken] }], unreadableCanvasIds: [broken],
  })
})

it('retains confirmed scope when task metadata fails and never guesses an unreadable project', async () => {
  const { store, id, a } = await fixture()
  const task = newGenTaskId()
  const fail = (): never => { throw new Error('unreadable record') }
  const unregister = store.registerOwnerScope('task', () => a)
  store.ref(id, { kind: 'task', id: task, role: 'result' })
  expect(store.list({ projectId: a }, { get: fail })).toMatchObject({ incomplete: true, items: [{ id, title: '' }] })
  unregister()
  store.registerOwnerScope('task', fail)
  expect(store.list({ projectId: a })).toEqual({ incomplete: true, items: [] })
})
