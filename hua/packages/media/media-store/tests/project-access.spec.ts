import { ReadableStream } from 'node:stream/web'
import sharp from 'sharp'
import { newProjectId, type ProjectId } from '@hua/ids'
import { createTestEnvironment } from '@hua/test-support'
import { expect, it, onTestFinished } from 'vitest'
import { Config, MEDIA_MIGRATIONS } from '../src/index.ts'
import { Store } from '../src/store.ts'

async function fixture() {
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
  }), { purpose: 'upload' })
  return { store, id, a, b, projects }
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
