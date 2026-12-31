import { ReadableStream } from 'node:stream/web'
import { dirname, join } from 'node:path'
import { Config as MediaConfig, MEDIA_MIGRATIONS } from '@hua/media-store'
import { MediaGc } from '../../../media/media-store/src/gc.ts'
import { Store } from '../../../media/media-store/src/store.ts'
import { collectGroupRunIds, type CanvasOp, type CanvasSnapshot } from '@hua/canvas'
import { ScriptIdSchema } from '@hua/contracts'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import * as ids from '@hua/ids'
import { newCanvasId, newEdgeId, newGenTaskId, newMediaObjectId, newNodeId, newProjectId, newSlotItemId, uuidv7, type NodeId } from '@hua/ids'
import { Context } from '@deepseek-ai/cordis'
import * as Y from 'yjs'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Config as DbConfig, HuaDatabase, openTestDatabase, resolveConfig, restoreDatabase } from '../../../foundation/db/src/index.ts'
import { pasteNodes } from '../src/clipboard.ts'
import { validateCanvas } from '../src/validate.ts'
import { apply, CanvasRemoteController, CANVAS_MIGRATIONS, CanvasServiceController, CanvasYjsProviderService, type Config } from '../src/index.js'

const config = { snapshotUpdateThreshold: 50, snapshotIdleMs: 30_000, maxFrameBytes: 1_048_576, ackTimeoutMs: 30_000 } satisfies Config
const origin = { author: 'person', clientId: 'client-1' } as const

describe('@hua/canvas-yjs', () => {
  const databases: ReturnType<typeof openTestDatabase>[] = []
  const contexts: Context[] = []
  const providers: CanvasYjsProviderService[] = []

  afterEach(async () => {
    for (const context of contexts.splice(0)) await context.fiber.dispose()
    for (const provider of providers.splice(0)) provider.dispose()
    for (const entry of databases.splice(0)) entry.cleanup()
  })

  async function uploadFixture() {
    const entry = openTestDatabase()
    databases.push(entry)
    const { database } = entry
    database.registerMigrations('media', MEDIA_MIGRATIONS)
    database.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
    database.registerBackupTable({ table: 'media_refs', entityType: 'media_ref' })
    const store = new Store(database, dirname(entry.path), MediaConfig({}))
    const gc = new MediaGc(store, { trashed: vi.fn(), purged: vi.fn(), failed: vi.fn() })
    const context = Object.assign(new Context(), { huaDb: database })
    contexts.push(context)
    context.provide('mediaStore', store)
    apply(context, config)
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
    const { id: mediaObjectId } = await store.importStream(ReadableStream.from([bytes]), { purpose: 'upload' })
    const { canvas } = context
    const projectId = newProjectId()
    const { id } = canvas.create({ title: 'Uploads', projectId })
    const node = { nodeType: 'local_upload', title: 'PNG', media: { mediaObjectId, kind: 'image', mimeType: 'image/png' } } as const
    const add = () => canvas.apply(id, [{ op: 'add_node', node, tempId: 'upload' }], origin).created.upload!
    const refs = () => database.read(db => db.all('SELECT owner_id FROM media_refs WHERE media_id=? AND deleted_at IS NULL', [mediaObjectId]))
    return { context, canvas, id, store, node, add, refs, bytes, gc, projectId, mediaObjectId }
  }

  it('keeps valid directory entries only for the read-only library', async () => {
    const { context, canvas, id, store } = await uploadFixture()
    const broken = canvas.create({ title: 'Uploads' }).id
    store.database.transaction(db => db.run('UPDATE canvases SET project_id=? WHERE id=?', ['invalid', broken]))
    const directory = new CanvasRemoteController(context, config)
    await expect(directory.listForLibrary()).resolves.toMatchObject({ items: [{ id }], unreadableIds: [broken] })
    await expect(directory.list()).rejects.toThrow()
    expect(() => canvas.list()).toThrow()
  })

  it('lists originals from a corrupt snapshot without weakening canvas reads', async () => {
    const { canvas, store, add, id, projectId, mediaObjectId } = await uploadFixture()
    add()
    const broken = newCanvasId()
    store.database.transaction(db => {
      db.run('INSERT INTO canvases (id,title,project_id,created_at,updated_at) VALUES (?,?,?,?,?)',
        [broken, 'Broken', projectId, 1, 1])
      db.run('INSERT INTO canvas_snapshots (canvas_id,state,state_vector,last_seq,created_at) VALUES (?,?,?,?,?)',
        [broken, Uint8Array.of(255), Uint8Array.of(0), 0, 1])
    })
    for (let i = 0; i < 2; i++) {
      store.ref(mediaObjectId, { kind: 'canvas_node', id: broken + ':' + newNodeId(), role: 'upload' })
    }
    const empty = canvas.create({ title: 'Empty', projectId })
    expect(store.list({ canvasId: empty.id })).toEqual({ items: [] })
    expect(store.list({ kind: 'audio' })).toEqual({ items: [] })
    expect(store.list({ source: 'generated' })).toEqual({ items: [] })
    expect(store.list({ projectId, canvasId: broken })).toMatchObject({
      unreadableCanvasIds: [broken], items: [{ id: mediaObjectId, title: '', canvasIds: [broken] }],
    })
    expect(store.list({ canvasId: id }).items).toMatchObject([{ id: mediaObjectId, canvasIds: [id] }])
    expect(() => canvas.read(broken)).toThrow()
  })

  it.each(['inputImages', 'firstFrame', 'lastFrame', 'referenceImages', 'referenceVideos', 'referenceAudios'] as const)(
    'distinguishes picking a result from uploading the same file into %s', async slot => {
      const { canvas, id, store, projectId, bytes } = await uploadFixture()
      const audio = slot === 'referenceAudios'
      const video = slot === 'referenceVideos'
      store.ffmpeg = { probe: async () => ({
        format: { duration: '2', format_name: 'mp4' },
        streams: [audio ? { codec_type: 'audio' } : { codec_type: 'video', width: 64, height: 32 }],
      }) }
      const file = audio || video ? Buffer.from('0000ftypmp42video') : Buffer.concat([bytes, Buffer.of(1)])
      store.registerOwnerKind('task', 'local')
      store.registerOwnerScope('task', () => projectId)
      const result = await store.importStream(ReadableStream.from([file]), {
        purpose: 'generation_output', owner: { kind: 'task', id: newGenTaskId(), role: 'result' },
      })
      const mediaObjectId = result.id
      const item = { id: newSlotItemId(), order: 0, required: true, source: { type: 'media_object', mediaObjectId } } as const
      const nodeType = slot === 'inputImages' ? 'image_generation' : 'video_generation'
      const nodeId = canvas.apply(id, [{ op: 'add_node', tempId: 'target', node: {
        nodeType, title: 'Draft', mediaSlots: { [slot]: [item] },
      } }], origin).created.target!
      const scopes = [{ projectId }, { canvasId: id }, { projectId, canvasId: id }]
      for (const scope of scopes) {
        expect(store.list({ ...scope, source: 'upload' }).items).toEqual([])
        expect(store.list({ ...scope, source: 'generated' }).items).toMatchObject([{ id: mediaObjectId }])
      }
      const uploaded = await store.importStream(ReadableStream.from([file]), { purpose: 'upload' })
      expect(uploaded.id).toBe(mediaObjectId)
      const direct = { ...item, id: newSlotItemId(), source: { ...item.source, uploaded: true as const } }
      canvas.apply(id, [{ op: 'update_node', nodeId, patch: { nodeType, mediaSlots: { [slot]: [direct] } } }], origin)
      for (const scope of scopes) {
        expect(store.list({ ...scope, source: 'upload' }).items).toMatchObject([{ id: mediaObjectId }])
        expect(store.list(scope).items).toHaveLength(1)
      }
      expect(store.list({ projectId, source: 'generated' }).items).toMatchObject([{ id: mediaObjectId }])
      canvas.undo(id, origin)
      expect(store.list({ projectId, source: 'upload' }).items).toEqual([])
      canvas.redo(id, origin)
      expect(store.list({ canvasId: id, source: 'upload' }).items).toMatchObject([{ id: mediaObjectId }])
    },
  )

  it('separates a dragged story image from a file upload in the same node history', async () => {
    const { canvas, id, store, projectId, node, bytes } = await uploadFixture()
    const file = Buffer.concat([bytes, Buffer.of(1)])
    store.registerOwnerKind('task', 'local')
    store.registerOwnerScope('task', () => projectId)
    const { id: mediaObjectId } = await store.importStream(ReadableStream.from([file]), {
      purpose: 'generation_output', owner: { kind: 'task', id: newGenTaskId(), role: 'result' },
    })
    const media = { ...node.media, mediaObjectId, name: 'Lin' }
    const nodeId = canvas.apply(id, [{ op: 'add_node', tempId: 'drag', node: { ...node, media } }], origin).created.drag!
    const list = (source: 'upload' | 'generated') => store.list({ projectId, canvasId: id, source }).items
    expect(list('upload')).toEqual([])
    expect(list('generated')).toMatchObject([{ id: mediaObjectId, title: 'Lin' }])
    const uploaded = await store.importStream(ReadableStream.from([file]), { purpose: 'upload' })
    canvas.apply(id, [{ op: 'update_node', nodeId, patch: {
      nodeType: 'local_upload', media: { ...media, mediaObjectId: uploaded.id, name: 'file.png', uploaded: true },
    } }], origin)
    expect(list('upload')).toMatchObject([{ id: mediaObjectId, title: 'file.png' }])
    expect(list('generated')).toMatchObject([{ id: mediaObjectId, title: 'Lin' }])
    canvas.undo(id, origin)
    expect(list('upload')).toEqual([])
  })

  it('searches upload versions by their own canvas file names when bytes are shared', async () => {
    const { canvas, id, store, node, projectId, mediaObjectId, bytes } = await uploadFixture()
    const other = canvas.create({ title: 'Other', projectId }).id
    const add = (target: typeof id, name: string) => canvas.apply(target, [{
      op: 'add_node', node: { ...node, media: { ...node.media, name } }, tempId: 'upload',
    }], origin).created.upload!
    const nodeId = add(id, 'north.png')
    add(other, 'south.png')
    const next = await store.importStream(ReadableStream.from([Buffer.concat([bytes, Buffer.of(1)])]), { purpose: 'upload' })
    canvas.apply(id, [{ op: 'update_node', nodeId, patch: {
      nodeType: 'local_upload', media: { ...node.media, mediaObjectId: next.id, name: 'east.png' },
    } }], origin)
    expect(store.list({ canvasId: id, search: 'north' }).items).toMatchObject([{ id: mediaObjectId, title: 'north.png', source: 'upload' }])
    expect(store.list({ projectId, canvasId: id, search: 'east' }).items).toMatchObject([{ id: next.id, title: 'east.png' }])
    expect(store.list({ canvasId: other }).items).toMatchObject([{ id: mediaObjectId, title: 'south.png' }])
    expect(store.list({ projectId, canvasId: id, search: 'south' }).items).toEqual([])
    canvas.undo(id, origin)
    expect(store.list({ canvasId: id }).items).toMatchObject([{ id: mediaObjectId, title: 'north.png' }])
  })

  it('keeps versions referenced, copies only the selection and undoes each change independently', async () => {
    const { canvas, id, store, node, add, refs, bytes } = await uploadFixture()
    const nodeId = add()
    const update = (patch: { media?: typeof node.media; selectedUpload?: number }) =>
      canvas.apply(id, [{ op: 'update_node', nodeId, patch: { nodeType: 'local_upload', ...patch } }], origin)
    const active = () => canvas.read(id).nodes.find(n => n.id === nodeId)?.data
    const next = await store.importStream(ReadableStream.from([Buffer.concat([bytes, Buffer.of(1)])]), { purpose: 'upload' })
    const media = { ...node.media, mediaObjectId: next.id }
    update({ media })
    update({ media: node.media })
    expect(active()).toMatchObject({ media: node.media, uploadHistory: { selected: 2, versions: [node.media, media, node.media] } })
    expect(refs()).toHaveLength(2)
    expect(() => update({ selectedUpload: 3 })).toThrow()
    expect(() => canvas.apply(id, [{ op: 'update_node', nodeId, patch: {
      nodeType: 'local_upload', media: { ...media, kind: 'video', mimeType: 'video/mp4' },
    } }], origin)).toThrow()
    update({ selectedUpload: 1 })
    expect(active()).toMatchObject({ media, uploadHistory: { selected: 1 } })
    const { nodes } = canvas.read(id)
    const { ops, first } = pasteNodes(nodes, nodes)
    const copy = canvas.apply(id, ops, origin).created[first]
    expect(canvas.read(id).nodes.find(n => n.id === copy)?.data).toEqual({ ...node, media })
    canvas.undo(id, origin)
    canvas.undo(id, origin)
    expect(active()).toMatchObject({ media: node.media, uploadHistory: { selected: 2 } })
    canvas.undo(id, origin)
    expect(refs()).toHaveLength(1)
    canvas.undo(id, origin)
    expect(active()).toEqual(node)
    canvas.redo(id, origin)
    expect(active()).toMatchObject({ media, uploadHistory: { selected: 1 } })
    canvas.apply(id, [{ op: 'remove_node', nodeId }], origin)
    expect(refs()).toHaveLength(0)
  })

  it('retains a shared upload through history and starts GC grace at the last node removal', async () => {
    const { context, canvas, id, store, node, add, refs, bytes, gc, projectId, mediaObjectId } = await uploadFixture()
    const first = add()
    const directory = new CanvasRemoteController(context, config)
    expect(directory.preview({ canvasId: id }).covers).toEqual([mediaObjectId])
    const copy = directory.manage({ action: 'duplicate', canvasId: id, title: 'Copy' })
    expect(refs()).toHaveLength(2)
    directory.manage({ action: 'delete', canvasId: copy.id, title: copy.title })
    expect(refs()).toHaveLength(1)
    expect(store.projectAccess(projectId, mediaObjectId)).toBe(true)
    expect(store.projectAccess(newProjectId(), mediaObjectId)).toBe(false)
    canvas.undo(id, origin)
    expect(refs()).toHaveLength(0)
    expect(store.projectAccess(projectId, mediaObjectId)).toBe(false)
    canvas.redo(id, origin)
    expect(refs()).toHaveLength(1)
    expect(store.projectAccess(projectId, mediaObjectId)).toBe(true)
    const before = canvas.read(id)
    expect(() => canvas.apply(id, [{ op: 'update_node', nodeId: first, patch: {
      nodeType: 'local_upload', media: { ...node.media, mediaObjectId: newMediaObjectId() },
    } }], origin)).toThrow()
    expect(canvas.read(id)).toEqual(before)
    expect(refs()).toHaveLength(1)
    const slot = { id: newSlotItemId(), order: 0, required: true, source: { type: 'media_object', mediaObjectId } } as const
    const draft = canvas.apply(id, [{ op: 'add_node', tempId: 'draft', node: {
      nodeType: 'video_generation', title: 'Draft', mediaSlots: { firstFrame: [slot] },
    } }], origin).created.draft!
    expect(refs()).toHaveLength(2)
    canvas.apply(id, [{ op: 'update_node', nodeId: draft, patch: { nodeType: 'video_generation', mediaSlots: {} } }], origin)
    expect(refs()).toHaveLength(1)
    canvas.undo(id, origin)
    expect(refs()).toHaveLength(2)
    canvas.apply(id, [{ op: 'remove_node', nodeId: draft }], origin)
    expect(refs()).toHaveLength(1)
    const second = add()
    expect(refs()).toHaveLength(2)
    canvas.apply(id, [{ op: 'remove_node', nodeId: first }], origin)
    expect(refs()).toHaveLength(1)
    const week = 7 * 86_400_000
    let now = Date.now() + week
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    onTestFinished(() => { clock.mockRestore() })
    await gc.batch()
    const chunks: Uint8Array[] = []
    for await (const chunk of (await store.open(mediaObjectId)).stream) chunks.push(chunk)
    expect(Buffer.concat(chunks)).toEqual(bytes)
    canvas.apply(id, [{ op: 'remove_node', nodeId: second }], origin)
    expect(refs()).toHaveLength(0)
    now += week - 1
    await gc.batch()
    expect(store.get(mediaObjectId)).toBeDefined()
    now++
    await gc.batch()
    expect(store.get(mediaObjectId)).toBeUndefined()
    canvas.undo(id, origin)
    expect(store.get(mediaObjectId)).toBeDefined()
    expect(refs()).toHaveLength(1)
  })

  it('adds an image at the requested position under the connected person origin', async () => {
    const database = openTestDatabase()
    databases.push(database)
    const context = Object.assign(new Context(), { huaDb: database.database })
    contexts.push(context)
    apply(context, config)
    const { id } = context.canvas.create({ title: 'Images' })
    const signal = new AbortController().signal
    const invocation: RemoteInvocation = {
      request: { namespace: 'canvas', method: 'edit', args: {} }, service: 'canvasRemote', signal,
      peer: { id: 'peer' as PeerId, ctx: context, principal: { kind: 'owner' }, interactions: 'answer', signal, dispose: async () => {} },
      uplinkWindow: { maxBytes: 256, frameOverheadBytes: 54 },
      uplink: () => (async function* () {})(),
    }
    const remote = new CanvasRemoteController(context.extend({ invocation }), config)
    const result = remote.edit({ canvasId: id }, { op: 'add_image', title: 'Image', model: 'test', x: -12, y: 60 })
    const nodes = context.canvas.read(id).nodes
    expect(result).toEqual({ seq: 1, nodeId: nodes[0]?.id })
    expect(nodes).toMatchObject([{ data: { nodeType: 'image_generation', model: 'test', prompt: '' },
      frame: { position: { x: -12, y: 60 } } }])
    expect((await context.canvasYjs.nextDelta(id, 0, signal))?.origin).toEqual({ author: 'person', clientId: 'peer' })
    const undo = { op: 'undo_add_image', seq: 1 } as const
    const peer = invocation.peer
    Object.assign(invocation, { peer: { ...peer, id: 'other', signal: new AbortController().signal } })
    expect(() => remote.edit({ canvasId: id }, undo)).toThrow()
    remote.undo({ canvasId: id })
    expect(context.canvas.read(id).seq).toBe(1)
    Object.assign(invocation, { peer })
    remote.undo({ canvasId: id })
    expect(context.canvas.read(id).nodes).toEqual([])
    Object.assign(invocation, { peer: { ...peer, id: 'other' } })
    remote.redo({ canvasId: id })
    expect(context.canvas.read(id).seq).toBe(2)
    Object.assign(invocation, { peer })
    remote.redo({ canvasId: id })
    expect(context.canvas.read(id).nodes).toEqual(nodes)
    expect(() => remote.edit({ canvasId: id }, undo)).toThrow()
    remote.edit({ canvasId: id }, { op: 'add_image', title: 'Image', x: 0, y: 0 })
    expect(remote.edit({ canvasId: id }, { ...undo, seq: 4 })).toBe(5)
    expect(context.canvas.read(id).nodes).toEqual(nodes)
    remote.edit({ canvasId: id }, { op: 'add', title: 'Text', text: 'Later' })
    expect(() => remote.edit({ canvasId: id }, { ...undo, seq: 4 })).toThrow()
    expect(context.canvas.read(id).nodes).toHaveLength(2)
  })

  function menuCanvas() {
    const database = openTestDatabase()
    databases.push(database)
    const context = Object.assign(new Context(), { huaDb: database.database })
    contexts.push(context)
    apply(context, config)
    const { id } = context.canvas.create({ title: 'Menu' })
    const signal = new AbortController().signal
    const invocation: RemoteInvocation = {
      request: { namespace: 'canvas', method: 'edit', args: {} }, service: 'canvasRemote', signal,
      peer: { id: 'peer' as PeerId, ctx: context, principal: { kind: 'owner' }, interactions: 'answer', signal, dispose: async () => {} },
      uplinkWindow: { maxBytes: 256, frameOverheadBytes: 54 },
      uplink: () => (async function* () {})(),
    }
    const remote = new CanvasRemoteController(context.extend({ invocation }), config)
    return { context, id, remote }
  }

  it('pastes the original inputs at successive offsets and keeps the clipboard local to the canvas', () => {
    const { context, id, remote } = menuCanvas()
    const target = { canvasId: id }
    const node = { nodeType: 'video_generation', title: 'Night', prompt: 'rain', params: { seconds: 4 } } as const
    context.canvas.apply(id, [{ op: 'add_node', node, frame: { position: { x: 10, y: 20 } } }], origin)
    const source = context.canvas.read(id).nodes[0]!
    expect(remote.edit(target, { op: 'copy_nodes', nodeIds: [source.id] })).toBe(1)
    context.canvas.apply(id, [{ op: 'update_node', nodeId: source.id, patch: { nodeType: 'video_generation', prompt: 'sun' } }], origin)
    const other = context.canvas.create({ title: 'Other' })
    expect(() => remote.edit({ canvasId: other.id }, { op: 'paste_nodes' })).toThrow()
    const receipt = remote.edit(target, { op: 'paste_nodes' })
    expect(context.canvas.describeChanges(id, 2)).toMatchObject([{ kind: 'node_added' }])
    const copy = context.canvas.read(id).nodes.find(item => item.id !== source.id)!
    expect(receipt).toEqual({ seq: 3, nodeId: copy.id })
    expect(copy).toMatchObject({ data: node, frame: { position: { x: 10, y: -320 } }, createdBy: 'person' })
    remote.edit(target, { op: 'paste_nodes' })
    expect(context.canvas.read(id).nodes.map(item => item.frame.position)).toContainEqual({ x: 10, y: 360 })
    remote.undo(target)
    expect(context.canvas.read(id).nodes).toHaveLength(2)
    remote.redo(target)
    expect(context.canvas.read(id).nodes).toHaveLength(3)
  })

  it('duplicates groups atomically and detaches members without moving siblings or deleting empty groups', () => {
    const { context, id, remote } = menuCanvas()
    const target = { canvasId: id }
    const { created } = context.canvas.apply(id, [
      { op: 'add_node', tempId: 'a', node: { nodeType: 'text', title: 'A' } },
      { op: 'add_node', tempId: 'b', node: { nodeType: 'text', title: 'B' } },
      { op: 'group', tempId: 'inner', memberTempIds: ['a', 'b'], nodeIds: [] },
      { op: 'group', tempId: 'outer', memberTempIds: ['inner'], nodeIds: [] },
    ], origin)
    remote.edit(target, { op: 'duplicate_nodes', nodeIds: [created.outer!, created.a!] })
    expect(context.canvas.read(id).nodes).toHaveLength(8)
    remote.undo(target)
    const before = context.canvas.read(id).nodes
    expect(before).toHaveLength(4)
    const since = context.canvas.read(id).seq
    remote.edit(target, { op: 'detach', nodeId: created.a! })
    expect(context.canvas.describeChanges(id, since)).toMatchObject([{
      kind: 'field_changed', nodeId: created.a, field: 'frame', summary: `position (0, 0), group ${created.outer}`,
    }])
    const member = () => context.canvas.read(id).nodes.find(item => item.id === created.a)!
    expect(member().frame).toEqual({ position: { x: 0, y: 0 }, parentId: created.outer })
    expect(context.canvas.read(id).nodes.find(item => item.id === created.b)?.frame.parentId).toBe(created.inner)
    remote.edit(target, { op: 'detach', nodeId: created.b! })
    expect(context.canvas.read(id).nodes).toHaveLength(4)
    remote.undo(target)
    remote.undo(target)
    expect(context.canvas.read(id).nodes).toEqual(before)
  })

  it('moves nested contents with the dropped group and refuses illegal nesting without partial writes', () => {
    const { context, id, remote } = menuCanvas()
    const target = { canvasId: id }
    const { created } = context.canvas.apply(id, [
      { op: 'add_node', tempId: 'a', node: { nodeType: 'text', title: 'A' } },
      { op: 'add_node', tempId: 'b', node: { nodeType: 'text', title: 'B' } },
      { op: 'group', tempId: 'flow', memberTempIds: ['a'], nodeIds: [] },
      { op: 'group', tempId: 'outer', nodeIds: [], emptyPosition: { x: 400, y: 0 } },
    ], origin)
    const before = context.canvas.read(id)
    const attach = (groupId: string, nodeIds: string[]) => remote.edit(target, { op: 'attach_to_group', groupId, nodeIds })
    expect(() => attach(created.flow!, [created.flow!])).toThrow()
    expect(() => attach(created.outer!, [created.b!, created.a!])).toThrow()
    expect(context.canvas.read(id)).toEqual(before)
    remote.edit(target, {
      op: 'attach_to_group', groupId: created.outer!, nodeIds: [created.flow!], position: { x: 420, y: 80 },
    })
    const nodes = context.canvas.read(id).nodes
    expect(nodes.find(node => node.id === created.a)?.frame).toEqual({ position: { x: 444, y: 144 }, parentId: created.flow })
    expect(nodes.find(node => node.id === created.flow)?.frame.parentId).toBe(created.outer)
    remote.undo(target)
    expect(context.canvas.read(id).nodes).toEqual(before.nodes)
  })

  it('checks both sides of nested membership changes and ignores unchanged membership in a batch', () => {
    const { context, id } = menuCanvas()
    const { created } = context.canvas.apply(id, [
      { op: 'add_node', tempId: 'leaf', node: { nodeType: 'text', title: 'A' } },
      { op: 'group', tempId: 'inner', nodeIds: [], memberTempIds: ['leaf'] },
      { op: 'group', tempId: 'outer', nodeIds: [], memberTempIds: ['inner'] },
    ], origin)
    const before = context.canvas.read(id)
    const check = vi.fn(() => true as const)
    const off = context.on('hua/canvas/membership-busy', check)
    expect(() => context.canvas.apply(id, [{ op: 'ungroup', groupId: created.outer! }], origin)).toThrow(/current run/)
    expect(check).toHaveBeenCalledWith({ canvasId: id, nodeIds: new Set(Object.values(created)) })
    expect(context.canvas.read(id)).toEqual(before)
    context.canvas.apply(id, [
      { op: 'move', detach: true, frames: { [created.leaf!]: { position: { x: 80, y: 90 } } } },
      { op: 'attach_to_group', groupId: created.inner!, nodeIds: [created.leaf!] },
    ], origin)
    expect(check).toHaveBeenCalledTimes(1)
    off()
  })

  it.each(['duplicate_nodes', 'paste_nodes'] as const)('%s clears a folded group far from its members', op => {
    const { context, id, remote } = menuCanvas()
    const target = { canvasId: id }
    const { created } = context.canvas.apply(id, [
      { op: 'group', tempId: 'group', nodeIds: [], emptyPosition: { x: 0, y: 0 } },
      { op: 'add_node', tempId: 'far', node: { nodeType: 'text', title: 'Far' }, frame: { position: { x: 1200, y: 0 } } },
      { op: 'add_node', tempId: 'source', node: { nodeType: 'text', title: 'Copy' }, frame: { position: { x: 0, y: 208 } } },
    ], origin)
    remote.edit(target, { op: 'attach_to_group', groupId: created.group!, nodeIds: [created.far!] })
    const nodeIds = [created.source!]
    const viewport = { x: 0, y: 0, width: 1700, height: 900 }
    const groupBounds = [{ x: 0, y: 0, width: 280, height: 77 }]
    expect(() => remote.edit(target, { op: 'duplicate_nodes', nodeIds, groupBounds: [{ ...viewport, width: 0 }] }))
      .toThrow(/visible group bounds/)
    if (op === 'paste_nodes') remote.edit(target, { op: 'copy_nodes', nodeIds })
    const result = remote.edit(target, op === 'paste_nodes' ? { op, viewport, groupBounds } : { op, viewport, groupBounds, nodeIds })
    if (typeof result === 'number') throw new Error('Missing copy')
    const { x, y } = context.canvas.read(id).nodes.find(node => node.id === result.nodeId)!.frame.position
    expect(x >= 280 + 112 || y >= 77 + 48).toBe(true)
    expect(x >= 224 + 112 || y >= 208 + 160 + 48).toBe(true)
    expect(x + 224).toBeLessThanOrEqual(viewport.width)
    expect(y + 160).toBeLessThanOrEqual(viewport.height)
  })

  it('resizes and copies empty groups, attaches with a drop in one undo step and keeps the frame after removal', () => {
    const { context, id, remote } = menuCanvas()
    const target = { canvasId: id }
    remote.edit(target, { op: 'add_node', node: { nodeType: 'node_group', title: 'Flow' }, x: 30, y: 20 })
    const groupId = context.canvas.read(id).nodes[0]!.id
    const resize = { op: 'resize_group', groupId, x: 20, y: 25, width: 720, height: 420 } as const
    remote.edit(target, resize)
    remote.edit(target, { op: 'duplicate_nodes', nodeIds: [groupId] })
    expect(context.canvas.read(id).nodes.map(node => node.frame.size)).toEqual(Array(2).fill({ width: 720, height: 420 }))
    remote.undo(target)
    remote.edit(target, { op: 'add_image', title: 'A', x: 900, y: 60 })
    const before = context.canvas.read(id)
    const image = before.nodes.find(node => node.id !== groupId)!
    const drop = { op: 'attach_to_group', groupId, nodeIds: [image.id], position: { x: 75, y: 75 } } as const
    for (const nodeIds of [[], [groupId], [image.id, image.id], [image.id, newNodeId()]]) {
      expect(() => remote.edit(target, { ...drop, nodeIds })).toThrow()
    }
    const off = context.on('hua/canvas/membership-busy', ({ nodeIds }) => nodeIds.has(image.id) ? true : undefined)
    expect(() => remote.edit(target, drop)).toThrow()
    off()
    expect(context.canvas.read(id)).toEqual(before)
    remote.edit(target, drop)
    expect(() => remote.edit(target, resize)).toThrow()
    expect(() => remote.edit(target, drop)).toThrow()
    const after = context.canvas.read(id)
    expect(after.nodes.find(node => node.id === image.id)?.frame).toEqual({ parentId: groupId, position: drop.position })
    remote.undo(target)
    expect(context.canvas.read(id).nodes).toEqual(before.nodes)
    remote.redo(target)
    expect(context.canvas.read(id).nodes).toEqual(after.nodes)
    remote.edit(target, { op: 'remove_nodes', nodeIds: [image.id] })
    expect(context.canvas.read(id).nodes).toEqual(before.nodes.filter(node => node.id === groupId))
  })

  it('removes connected nodes in one gesture and restores edges and positions across undo and redo', () => {
    const { context, id, remote } = menuCanvas()
    const target = { canvasId: id }
    remote.edit(target, { op: 'add_image', title: 'A', x: 10, y: 20 })
    remote.edit(target, { op: 'add_image', title: 'B', x: 30, y: 40 })
    const [a, b] = context.canvas.read(id).nodes
    context.canvas.apply(id, [{ op: 'connect', edge: { kind: 'reference', source: a!.id, target: b!.id } }],
      { author: 'person', clientId: 'peer' })
    const before = context.canvas.read(id)
    remote.edit(target, { op: 'move', positions: [{ id: a!.id, x: 50, y: 60 }] })
    const moved = context.canvas.read(id)
    const remove = { op: 'remove_nodes', nodeIds: [a!.id, b!.id] } as const
    expect(remote.edit(target, remove)).toBe(5)
    expect(context.canvas.describeChanges(id, 4).map(change => change.kind).sort())
      .toEqual(['edge_changed', 'node_removed', 'node_removed'])
    expect(context.canvas.read(id)).toMatchObject({ nodes: [], edges: [] })
    remote.undo(target)
    expect(context.canvas.read(id)).toMatchObject({ nodes: moved.nodes, edges: moved.edges })
    remote.undo(target)
    expect(context.canvas.read(id).nodes).toEqual(before.nodes)
    remote.redo(target)
    expect(context.canvas.read(id).nodes).toEqual(moved.nodes)
    remote.redo(target)
    expect(context.canvas.read(id)).toMatchObject({ nodes: [], edges: [] })
  })

  it('orders distinct image and video results by media ID and limits thumbnail fallbacks', () => {
    const provider = createProvider(createDatabase(databases), providers)
    const context = new Context()
    contexts.push(context)
    new CanvasServiceController(context, provider)
    const remote = new CanvasRemoteController(context, config)
    const { id } = provider.create({ title: 'Gallery' })
    const ids = Array.from({ length: 4 }, () => newMediaObjectId()).sort()
    const result = (...mediaIds: typeof ids) => ({ taskId: newGenTaskId(), mediaIds })
    provider.transact(id, origin, [
      { kind: 'write_node', node: { ...createTextNodeProjection(), data: {
        nodeType: 'video_generation', title: 'Film', prompt: '', params: {}, mediaSlots: {}, mediaView: { versions: [result(ids[3]!)] },
      } } },
      { kind: 'write_node', node: { ...createTextNodeProjection(), data: {
        nodeType: 'image_generation', title: 'Still', prompt: '', params: {}, mediaSlots: {}, mediaView: { versions: [
          result(ids[0]!, ids[2]!), result(ids[1]!, ids[2]!),
        ] },
      } } },
    ])
    expect(remote.preview({ canvasId: id })).toEqual({ count: 2, covers: ids.reverse().slice(0, 3) })
  })

  it('creates every add-menu node kind at the requested point as one person undo step', () => {
    const { context, id, remote } = menuCanvas()
    const target = { canvasId: id }
    const video = remote.edit(target, { op: 'add_node', node: { nodeType: 'video_generation', title: 'Video', model: 'vid' }, x: 10, y: 20 })
    remote.edit(target, { op: 'add_node', node: { nodeType: 'text', title: 'Text' }, x: 30, y: 40 })
    remote.edit(target, { op: 'add_node', node: { nodeType: 'local_upload', title: 'Upload' }, x: 50, y: 60 })
    const flow = remote.edit(target, {
      op: 'add_node', node: { nodeType: 'node_group', title: 'Flow' }, x: 70, y: 80,
    })
    const nodes = context.canvas.read(id).nodes
    expect(video).toEqual({ seq: 1, nodeId: nodes.find(node => node.data.nodeType === 'video_generation')?.id })
    expect(nodes.map(node => [node.data.nodeType, node.frame.position])).toEqual(expect.arrayContaining([
      ['video_generation', { x: 10, y: 20 }], ['text', { x: 30, y: 40 }], ['local_upload', { x: 50, y: 60 }],
      ['node_group', { x: 70, y: 80 }],
    ]))
    expect(nodes.find(node => node.data.nodeType === 'video_generation')?.data).toMatchObject({ model: 'vid', prompt: '' })
    expect(typeof flow === 'object' && flow.seq).toBe(4)
    const group = nodes.find(node => node.data.nodeType === 'node_group')
    expect(typeof flow === 'object' && flow.nodeId).toBe(group?.id)
    expect(nodes).toHaveLength(4)
    remote.undo(target)
    expect(context.canvas.read(id).nodes.map(node => node.data.nodeType).sort()).toEqual(['local_upload', 'text', 'video_generation'])
    remote.redo(target)
    expect(context.canvas.read(id).nodes).toHaveLength(4)
    const node = remote.edit(target, { op: 'add_node', node: { nodeType: 'node_group', title: 'Notes' }, x: 0, y: 0 })
    expect(typeof node === 'object' && remote.edit(target, { op: 'undo_add_image', seq: node.seq })).toBe(8)
    expect(context.canvas.read(id).nodes).toHaveLength(4)
    remote.edit(target, { op: 'remove_nodes', nodeIds: [group!.id] })
    expect(context.canvas.read(id).nodes).toHaveLength(3)
    remote.undo(target)
    remote.edit(target, { op: 'add_image', title: 'Image', x: 50, y: 60 })
    const image = context.canvas.read(id).nodes.find(item => item.data.nodeType === 'image_generation')!
    const downstream = {
      op: 'add_node', x: 400, y: 20,
      node: { nodeType: 'video_generation', title: 'Video', prompt: 'Pan', params: { durationSeconds: 8, ratio: 'adaptive' } },
      incoming: { kind: 'media', source: image.id, targetSlot: 'firstFrame' },
    } as const
    expect(() => remote.edit(target, { ...downstream, incoming: { ...downstream.incoming, source: newNodeId() } })).toThrow()
    const beforeAdd = context.canvas.read(id).seq
    const added = remote.edit(target, downstream)
    if (typeof added !== 'object') throw new Error('Missing downstream receipt')
    expect(added.seq).toBe(beforeAdd + 1)
    const snapshot = context.canvas.read(id)
    expect(snapshot.edges).toMatchObject([{ ...downstream.incoming, target: added.nodeId }])
    expect(snapshot.nodes.find(item => item.id === added.nodeId)?.data).toMatchObject({
      ...downstream.node,
      mediaSlots: { firstFrame: [{ source: { type: 'node_output', nodeId: image.id } }] },
    })
    remote.undo(target)
    expect(context.canvas.read(id).nodes).toHaveLength(5)
    expect(context.canvas.read(id).edges).toEqual([])
    remote.redo(target)
    expect(context.canvas.read(id).edges).toEqual(snapshot.edges)
    expect(context.canvas.read(id).nodes.find(item => item.id === added.nodeId)?.data).toMatchObject(downstream.node)
  })

  it('registers the module migration and internal service through the plugin entry', () => {
    const database = openTestDatabase()
    databases.push(database)
    const context = Object.assign(new Context(), { huaDb: database.database })
    contexts.push(context)
    apply(context, config)

    const canvas = context.canvasYjs.create({ title: 'Plugin canvas' })
    expect(canvas.title).toBe('Plugin canvas')
    const first = SessionId('session-first')
    const competing = SessionId('session-racing')
    expect(context.canvas.canvasForSession(first)).toBeUndefined()
    expect(context.canvas.bindSession(canvas.id, first)).toBe('session-first')
    expect(context.canvas.bindSession(canvas.id, competing)).toBe('session-first')
    expect(context.canvas.canvasForSession(first)).toBe(canvas.id)
    expect(context.canvas.canvasForSession(competing)).toBeUndefined()
    expect(context.canvas.list()[0]?.sessionId).toBe('session-first')
    expect(database.database.read(session => session.get(
      'SELECT name FROM sqlite_master WHERE type = ? AND name = ?',
      ['table', 'canvas_updates'],
    ))?.name).toBe('canvas_updates')
  })

  it('returns the desktop profile directory with the canvas list even without a bound canvas', async () => {
    const database = createDatabase(databases)
    const context = new Context()
    contexts.push(context)
    new CanvasServiceController(context, createProvider(database, providers))
    context.provide('huaDb', database.database)
    const desktopProfileDir = '/home/user/.hua/profiles/hua'
    const remote = new CanvasRemoteController(context, { ...config, desktopProfileDir })
    expect(await remote.list()).toEqual({ items: [], views: [], desktopProfileDir })
  })

  it('persists each generation choice independently across copying, undo, restart and backup restore', () => {
    const database = createDatabase(databases)
    const context = new Context()
    contexts.push(context)
    new CanvasServiceController(context, createProvider(database, providers))
    const canvas = context.canvas
    const { id } = canvas.create({ title: 'Original' })
    const image = { model: 'image/example', params: { size: '2K' } }
    const video = { model: 'video/example', params: { durationSeconds: 8 } }
    const set = { op: 'set_generation_default', kind: 'image', choice: image } as const
    expect(() => canvas.apply(id, [{ ...set, choice: { ...image, model: ' ' } }], origin)).toThrow()
    canvas.apply(id, [set, { op: 'set_real_person_mode', enabled: true }], origin)
    canvas.apply(id, [{ ...set, kind: 'video', choice: video }], { author: 'person', clientId: 'second' })
    const copy = canvas.manage({ action: 'duplicate', canvasId: id, title: 'Copy' })
    const backup = database.database.backup()
    canvas.undo(id, origin)
    expect(canvas.read(id).generationDefaults).toEqual({ video })
    canvas.apply(id, [{ ...set, kind: 'video', choice: null }], origin)
    const reopened = createProvider(database, providers)
    expect(reopened.read(copy.id).realPersonMode).toBe(true)
    expect(reopened.read(id).realPersonMode).toBeUndefined()
    expect(reopened.read(copy.id).generationDefaults).toEqual({ image, video })
    expect(reopened.read(id).generationDefaults).toBeUndefined()

    const home = dirname(database.path)
    const target = resolveConfig(DbConfig({ path: join(home, 'restored.db') }), { HUA_HOME: home })
    restoreDatabase(target, backup)
    const restored = HuaDatabase.open(target)
    try {
      const provider = new CanvasYjsProviderService(restored, config)
      try {
        for (const canvasId of [id, copy.id]) expect(provider.read(canvasId).generationDefaults).toEqual({ image, video })
      } finally { provider.dispose() }
    } finally { restored.close() }
  })

  it('reopens a copy with independent node and edge identities and no session or undo history', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const context = new Context()
    contexts.push(context)
    new CanvasServiceController(context, provider)
    context.provide('huaDb', database.database)
    const remote = new CanvasRemoteController(context, config)
    const projectId = newProjectId()
    const { id } = context.canvas.create({ title: 'Original', projectId })
    const first = createTextNodeProjection()
    const second = createTextNodeProjection()
    provider.transact(id, origin, [
      { kind: 'write_node', node: first }, { kind: 'write_node', node: second },
      { kind: 'write_edge', edge: { id: newEdgeId(), kind: 'reference', source: first.id, target: second.id } },
    ])
    const copy = remote.manage({ canvasId: id, action: 'duplicate', title: ' Copy ' })
    expect(copy).toMatchObject({ title: 'Copy', projectId })
    expect(remote.preview({ canvasId: copy.id })).toEqual({ count: 2, covers: [] })
    remote.manage({ canvasId: id, action: 'delete', title: 'Original' })
    const reopened = createProvider(database, providers)
    expect(() => reopened.read(id)).toThrow()
    const { nodes, edges, seq } = reopened.read(copy.id)
    expect(seq).toBe(0)
    expect(nodes.map(node => node.id)).not.toContain(first.id)
    expect(edges[0]).toMatchObject({ source: nodes[0]?.id, target: nodes[1]?.id })
  })

  it('saves validated layout preferences separately from the canvas', async () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const context = new Context()
    contexts.push(context)
    new CanvasServiceController(context, provider)
    context.provide('huaDb', database.database)
    const remote = new CanvasRemoteController(context, config)
    const { id } = await remote.create({ title: 'Layout' })
    const view = { canvasId: id, width: 400, mode: 'floating' } as const
    expect((await remote.list()).views).toEqual([])
    remote.saveView(view)
    expect((await remote.list()).views).toEqual([view])
    expect(() => remote.saveView({ ...view, width: 650 })).toThrow()
    remote.saveView({ ...view, mode: 'collapsed' })
    expect((await remote.list()).views[0]?.mode).toBe('collapsed')
  })

  it.each(['timeout', 'abort'])('ends an unacknowledged stream on %s and resumes from the last vector', async reason => {
    const database = openTestDatabase()
    databases.push(database)
    const context = Object.assign(new Context(), { huaDb: database.database })
    contexts.push(context)
    apply(context, config)
    const { id } = context.canvas.create({ title: 'Deadline' })
    const controller = new AbortController()
    const { signal } = controller
    const invocation: RemoteInvocation = {
      request: { namespace: 'canvas', method: 'follow', args: {} }, service: 'canvasRemote', signal,
      peer: { id: 'peer' as PeerId, ctx: context, principal: { kind: 'owner' }, interactions: 'answer', signal, dispose: async () => {} },
      uplink: <In>() => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<IteratorResult<In>>(() => {}) }) }),
    }
    const remote = new CanvasRemoteController(context.extend({ invocation }), { maxFrameBytes: config.maxFrameBytes, ackTimeoutMs: 100 })
    const add = () => context.canvas.apply(id, [{ op: 'add_node', node: { nodeType: 'text', title: 'Note', text: 'Hello' } }], origin)
    add()
    const target = { canvasId: id }
    const stream = remote.follow(target, 0, signal)[Symbol.asyncIterator]()
    const first = await stream.next()
    if (first.done) throw new Error('Missing first frame')
    const replica = new Y.Doc()
    vi.useFakeTimers()
    try {
      Y.applyUpdate(replica, Buffer.from(first.value.update, 'base64'))
      add()
      const end = stream.next()
      await vi.advanceTimersByTimeAsync(99)
      expect(vi.getTimerCount()).toBe(1)
      if (reason === 'abort') controller.abort()
      else await vi.advanceTimersByTimeAsync(1)
      expect((await end).done).toBe(true)
      expect(vi.getTimerCount()).toBe(0)
      const delta = remote.snapshot(target, Buffer.from(Y.encodeStateVector(replica)).toString('base64'))
      Y.applyUpdate(replica, delta.update)
      expect(delta.seq).toBe(2)
      expect(replica.getMap('nodes').size).toBe(2)
    } finally {
      vi.useRealTimers()
      replica.destroy()
    }
  })

  it('counts the complete encoded item and recovers oversized edits through a differential snapshot', async () => {
    const database = openTestDatabase()
    databases.push(database)
    const context = Object.assign(new Context(), { huaDb: database.database })
    contexts.push(context)
    apply(context, config)
    const { id } = context.canvas.create({ title: 'Budget' })
    const signal = new AbortController().signal
    const invocation: RemoteInvocation = {
      request: { namespace: 'canvas', method: 'follow', args: {} }, service: 'canvasRemote', signal,
      peer: { id: 'peer' as PeerId, ctx: context, principal: { kind: 'owner' }, interactions: 'answer', signal, dispose: async () => {} },
      uplinkWindow: { maxBytes: 256, frameOverheadBytes: 54 },
      uplink: () => (async function* () {})(),
    }
    const limits = { maxFrameBytes: config.maxFrameBytes, ackTimeoutMs: config.ackTimeoutMs }
    const remote = new CanvasRemoteController(context.extend({ invocation }), limits)
    const target = { canvasId: id }
    const follow = (seq: number) => remote.follow(target, seq, signal)[Symbol.asyncIterator]().next()
    const add = (text: string) => context.canvas.apply(id, [{ op: 'add_node', node: { nodeType: 'text', title: 'Note', text } }], origin)
    const replica = new Y.Doc()
    try {
      add('first')
      const delta = await context.canvasYjs.nextDelta(id, 0, signal)
      expect(delta?.origin).toEqual(origin)
      const frame = { seq: 1, update: Buffer.from(delta!.update).toString('base64'), origin }
      limits.maxFrameBytes = 54 + Buffer.byteLength(JSON.stringify(frame))
      expect(await follow(0)).toEqual({ done: false, value: frame })
      limits.maxFrameBytes--
      expect((await follow(0)).done).toBe(true)
      Y.applyUpdate(replica, Buffer.from(frame.update, 'base64'))
      limits.maxFrameBytes = config.maxFrameBytes
      add('字'.repeat(280_000))
      expect((await follow(1)).done).toBe(true)
      const vector = Buffer.from(Y.encodeStateVector(replica)).toString('base64')
      const recovered = remote.snapshot(target, vector)
      expect(recovered.seq).toBe(2)
      Y.applyUpdate(replica, recovered.update)
      expect(replica.getMap('nodes').size).toBe(2)
      expect(Buffer.from(Y.encodeStateAsUpdate(replica)).equals(remote.snapshot(target, '').update)).toBe(true)
      add('resumed')
      expect((await follow(2)).done).toBe(false)
    } finally {
      replica.destroy()
    }
  })

  it('replays durable frames, wakes readers and requests a snapshot after compaction', async () => {
    const provider = createProvider(createDatabase(databases), providers)
    const context = new Context()
    contexts.push(context)
    const canvas = new CanvasServiceController(context, provider)
    const { id } = canvas.create({ title: 'Sync' })
    const controller = new AbortController()
    const next = (seq: number) => provider.nextDelta(id, seq, controller.signal)
    const waiting = next(0)
    canvas.apply(id, [{ op: 'add_node', node: { nodeType: 'text', title: 'One', text: 'First' } }], origin)
    const frame = await waiting
    expect(frame?.seq).toBe(1)
    expect(await next(0)).toEqual(frame)
    provider.compact(id)
    expect(await next(0)).toBeNull()
    const pending = next(1)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('applies text-node add, update and move operations through the Host service and restores them', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const context = new Context()
    contexts.push(context)
    const canvas = provider.create({ title: 'Text operations' })
    new CanvasServiceController(context, provider)
    const service = context.canvas
    const added = service.apply(canvas.id, [{
      op: 'add_node',
      tempId: 'draft',
      node: { nodeType: 'text', title: 'Draft', text: 'first' },
    }], origin)
    const nodeId = added.created.draft
    if (nodeId === undefined) throw new Error('Missing draft ID')

    service.apply(canvas.id, [
      { op: 'update_node', nodeId, patch: { nodeType: 'text', title: 'Final', text: 'second' } },
      { op: 'move', frames: { [nodeId]: { position: { x: 140, y: 220 } } } },
    ], origin)
    expect(service.read(canvas.id)).toMatchObject({
      seq: 2,
      nodes: [{ id: nodeId, data: { nodeType: 'text', title: 'Final', text: 'second' }, frame: { position: { x: 140, y: 220 } } }],
    })

    provider.dispose()
    const restored = createProvider(database, providers)
    expect(restored.read(canvas.id)).toMatchObject({
      seq: 2,
      nodes: [{ id: nodeId, data: { nodeType: 'text', title: 'Final', text: 'second' }, frame: { position: { x: 140, y: 220 } } }],
    })
  })

  it('authorizes only live Agent-call undo and reports already-undone state', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const context = new Context()
    contexts.push(context)
    new CanvasServiceController(context, provider)
    const { id } = context.canvas.create({ title: 'Undo authorization' })
    const callOrigin = { author: 'agent', sessionId: SessionId('session-undo'), callId: 'call-undo' } as const
    context.canvas.bindSession(id, callOrigin.sessionId)
    context.canvas.apply(id, [{ op: 'add_node', node: { nodeType: 'text', title: 'Agent note', text: 'Draft' } }], callOrigin)

    expect(context.canvas.canUndoAgentCall(id, 'missing')).toBe('unknown-call')
    expect(context.canvas.canUndoAgentCall(id, callOrigin.callId)).toBe('available')
    expect(context.canvas.undoAgentCall(id, callOrigin.callId)).toBe('undone')
    expect(context.canvas.read(id).nodes).toEqual([])
    expect(context.canvas.canUndoAgentCall(id, callOrigin.callId)).toBe('already-undone')
  })

  it('keeps creation order when canvases share a millisecond and IDs sort in reverse', () => {
    const provider = createProvider(createDatabase(databases), providers)
    const context = new Context()
    contexts.push(context)
    const service = new CanvasServiceController(context, provider)
    const sessionId = SessionId('session-tie')
    const [low, high] = [newCanvasId(), newCanvasId()].sort()
    const generate = vi.spyOn(ids, 'newCanvasId').mockReturnValueOnce(high!).mockReturnValueOnce(low!)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now())
    onTestFinished(() => {
      clock.mockRestore()
      generate.mockRestore()
    })
    const first = provider.create({ title: 'First' })
    const second = provider.create({ title: 'Second' })
    expect(first.createdAt).toBe(second.createdAt)
    for (const { id } of [second, first]) {
      service.apply(id, [{ op: 'add_node', node: { nodeType: 'text', title: 'Note' } }], {
        author: 'agent', sessionId, callId: id,
      })
    }
    expect(provider.canvasesChangedBy(sessionId)).toEqual([high, low])
  })

  it('lists live canvases changed by one Session in creation order', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const context = new Context()
    contexts.push(context)
    new CanvasServiceController(context, provider)
    const session = SessionId('session-run')
    const add = { op: 'add_node', node: { nodeType: 'text', title: 'Note' } } as const
    const [first, second, removed, other, untouched] = ['1', '2', '3', '4', '5'].map(title => context.canvas.create({ title }).id)
    for (const [index, id] of [second!, first!, first!, removed!].entries()) {
      context.canvas.apply(id, [add], { author: 'agent', sessionId: session, callId: `call-${index}` })
    }
    context.canvas.apply(other!, [add], { author: 'agent', sessionId: SessionId('session-other'), callId: 'call-0' })
    context.canvas.apply(untouched!, [add], { author: 'person', clientId: 'window' })
    context.canvas.manage({ canvasId: removed!, action: 'delete', title: '3' })
    expect(context.canvas.canvasesChangedBy?.(session)).toEqual([first, second])
    expect(context.canvas.canvasesChangedBy?.(SessionId('session-none'))).toEqual([])
  })

  it('matches agent receipts across sessions and rejects identity or scope supplied by a client', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const context = new Context()
    contexts.push(context)
    const service = new CanvasServiceController(context, provider)
    const remote = new CanvasRemoteController(context, config)
    const { id } = service.create({ title: 'Authorization' })
    const target = { canvasId: id }
    const add = { op: 'add_node', node: { nodeType: 'text', title: 'Other' } } as const
    const other = { author: 'agent', sessionId: 'other', callId: 'call' } as const
    const { seq } = service.apply(id, [add], other)
    const nodeId = service.read(id).nodes[0]!.id
    expect(remote.hasNode(target, nodeId)).toBe(true)
    expect(remote.hasNode(target, newNodeId())).toBe(false)
    expect(remote.hasNode({ canvasId: newCanvasId() }, nodeId)).toBe(false)
    expect(remote.canUndoAgentCall(target, 'call', seq)).toBe('available')
    expect(remote.undoAgentCall(target, 'unrelated', seq)).toBe('unknown-call')
    expect(remote.redoAgentCall(target, 'call', seq + 1)).toBe('unknown-call')
    expect(() => remote.undoAgentCall(target, 'call', 0)).toThrow()
    service.undo(id, other)
    expect(service.read(id).nodes).toHaveLength(0)
    service.redo(id, other)
    service.bindSession(id, SessionId('main'))
    expect(() => { remote.undo(target) }).toThrow()
    expect(() => { remote.redo(target) }).toThrow()
    for (const extra of [{ clientId: 'other' }, { author: 'agent' }, { sessionId: 'other' }, { scope: 'all' }]) {
      const forged = { ...target, ...extra }
      expect(() => remote.canUndoAgentCall(forged, 'call', seq)).toThrow()
      expect(() => remote.undoAgentCall(forged, 'call', seq)).toThrow()
      expect(() => remote.redoAgentCall(forged, 'call', seq)).toThrow()
      expect(() => { remote.undo(forged) }).toThrow(/Unexpected canvas/)
      expect(() => { remote.redo(forged) }).toThrow(/Unexpected canvas/)
    }
    const main = service.apply(id, [add], { author: 'agent', sessionId: 'main', callId: 'call' })
    provider.compact(id)
    expect(remote.undoAgentCall(target, 'call', seq)).toBe('undone')
    expect(remote.undoAgentCall(target, 'call', seq)).toBe('already-undone')
    expect(remote.canUndoAgentCall(target, 'call', main.seq)).toBe('available')
    expect(service.read(id).nodes.map(node => node.id)).not.toContain(nodeId)
    expect(remote.redoAgentCall(target, 'call', seq)).toBe('available')
    expect(remote.hasNode(target, nodeId)).toBe(true)
    expect(service.read(id).nodes).toHaveLength(2)
  })

  function historyCanvas() {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const context = new Context()
    contexts.push(context)
    const service = new CanvasServiceController(context, provider)
    const { id } = service.create({ title: 'History' })
    const sessionId = service.bindSession(id, SessionId('main'))
    const call = { author: 'agent', sessionId, callId: 'call' } as const
    return { service, id, call, database, provider }
  }

  it('separates creation and each drag while grouping consecutive edits of the same text', () => {
    const { service, id } = historyCanvas()
    const node = { nodeType: 'text', title: 'Note', text: 'initial' } as const
    const nodeId = service.apply(id, [{ op: 'add_node', tempId: 'a', node, frame: { position: { x: 0, y: 0 } } }], origin).created.a!
    for (const x of [100, 200]) {
      service.apply(id, [{ op: 'move', frames: { [nodeId]: { position: { x, y: 0 } } } }], origin)
    }
    for (const text of ['a', 'ab']) {
      service.apply(id, [{ op: 'update_node', nodeId, patch: { nodeType: 'text', text } }], origin)
    }
    for (const x of [200, 100, 0]) {
      service.undo(id, origin)
      expect(service.read(id).nodes).toMatchObject([{ data: node, frame: { position: { x } } }])
    }
    service.undo(id, origin)
    expect(service.read(id).nodes).toEqual([])
    for (const x of [0, 100, 200]) {
      service.redo(id, origin)
      expect(service.read(id).nodes).toMatchObject([{ data: node, frame: { position: { x } } }])
    }
    service.redo(id, origin)
    expect(service.read(id).nodes).toMatchObject([{ data: { text: 'ab' } }])
  })

  it.each([false, true])('rejects a stale person text replacement when the Agent restores the initial value: %s', restore => {
    const { service, id, call, provider, database } = historyCanvas()
    const node = { nodeType: 'text', title: 'Note', text: 'initial' } as const
    const nodeId = service.apply(id, [{ op: 'add_node', tempId: 'a', node }], { ...call, callId: 'create' }).created.a!
    const replace = (text: string) => ({ op: 'update_node', nodeId, patch: { nodeType: 'text', text } } as const)
    service.apply(id, [replace('user')], origin)
    service.undo(id, origin)
    service.apply(id, [replace('agent')], call)
    if (restore) service.apply(id, [replace('initial')], call)
    const before = service.read(id)
    service.redo(id, origin)
    expect(service.read(id)).toEqual(before)
    expect(service.undoAgentCall(id, call.callId)).toBe('undone')
    expect(service.read(id).nodes).toMatchObject([{ data: node }])
    provider.dispose()
    expect(createProvider(database, providers).read(id)).toMatchObject({ seq: before.seq + 1, nodes: [{ data: node }] })
  })

  it('keeps unrelated history when another connection moves a node back to the same position', () => {
    const { service, id, call } = historyCanvas()
    const other = { ...origin, clientId: 'other' }
    const node = { nodeType: 'text', title: 'Note' } as const
    const nodeId = service.apply(id, [{ op: 'add_node', tempId: 'a', node, frame: { position: { x: 0, y: 0 } } }], origin).created.a!
    const move = (x: number) => ({ op: 'move', frames: { [nodeId]: { position: { x, y: 0 } } } } as const)
    service.apply(id, [move(100)], origin)
    service.undo(id, origin)
    service.apply(id, [move(200)], other)
    service.apply(id, [move(0)], other)
    service.apply(id, [{ op: 'add_node', node }], call)
    const before = service.read(id)
    service.redo(id, origin)
    expect(service.read(id)).toEqual(before)
    expect(service.canUndoAgentCall(id, call.callId)).toBe('available')
    expect(service.undoAgentCall(id, call.callId)).toBe('undone')
    service.undo(id, other)
    expect(service.read(id).nodes).toMatchObject([{ id: nodeId, frame: { position: { x: 200 } } }])
  })

  it('rejects the entire title and text gesture when an Agent writes the initial title again', () => {
    const { service, id, call, provider, database } = historyCanvas()
    const node = { nodeType: 'text', title: 'initial', text: 'initial' } as const
    const nodeId = service.apply(id, [{ op: 'add_node', tempId: 'a', node }], origin).created.a!
    service.apply(id, [{ op: 'update_node', nodeId, patch: { nodeType: 'text', title: 'user', text: 'user' } }], origin)
    service.undo(id, origin)
    for (const title of ['agent', 'initial']) {
      service.apply(id, [{ op: 'update_node', nodeId, patch: { nodeType: 'text', title } }], call)
    }
    const before = service.read(id)
    service.redo(id, origin)
    expect(service.read(id)).toEqual(before)
    expect(service.canUndoAgentCall(id, call.callId)).toBe('available')
    provider.dispose()
    expect(createProvider(database, providers).read(id)).toEqual(before)
  })

  it.each(['undo', 'redo'] as const)('skips an overwritten text edit to %s an independent creation', action => {
    const { service, id, call } = historyCanvas()
    const node = { nodeType: 'text', title: 'Note', text: 'initial' } as const
    const nodeId = service.apply(id, [{ op: 'add_node', tempId: 'a', node }], { ...call, callId: 'create' }).created.a!
    const replace = (text: string) => ({ op: 'update_node', nodeId, patch: { nodeType: 'text', text } } as const)
    const add = () => service.apply(id, [{ op: 'add_node', tempId: 'b', node }], origin).created.b!
    if (action === 'redo') service.apply(id, [replace('user')], origin)
    const independent = add()
    if (action === 'undo') {
      service.apply(id, [replace('user')], origin)
    } else {
      service.undo(id, origin)
      service.undo(id, origin)
    }
    service.apply(id, [replace('agent')], call)
    const { seq } = service.read(id)
    service[action](id, origin)
    const replayed = service.read(id)
    expect(replayed.seq).toBe(seq + 1)
    expect(replayed.nodes.find(entry => entry.id === nodeId)?.data).toEqual({ ...node, text: 'agent' })
    expect(replayed.nodes.some(entry => entry.id === independent)).toBe(action === 'redo')
    service[action](id, origin)
    expect(service.read(id)).toEqual(replayed)
    expect(service.canUndoAgentCall(id, call.callId)).toBe('available')
    service[action === 'undo' ? 'redo' : 'undo'](id, origin)
    expect(service.read(id).nodes.some(entry => entry.id === independent)).toBe(action === 'undo')
  })

  it('supersedes an undone Agent edit when its target creation is undone', () => {
    const { service, id, call } = historyCanvas()
    const node = { nodeType: 'text', title: 'Initial' } as const
    const nodeId = service.apply(id, [{ op: 'add_node', tempId: 'a', node }], origin).created.a!
    service.apply(id, [{ op: 'update_node', nodeId, patch: { nodeType: 'text', title: 'Agent' } }], call)
    expect(service.undoAgentCall(id, call.callId)).toBe('undone')
    service.undo(id, origin)
    expect(service.read(id)).toMatchObject({ nodes: [], seq: 4 })
    expect(service.redoAgentCall(id, call.callId)).toBe('superseded')
    expect(service.read(id)).toMatchObject({ nodes: [], seq: 4 })
    service.redo(id, origin)
    expect(service.read(id)).toMatchObject({ nodes: [{ id: nodeId, data: node }], seq: 5 })
    expect(service.canUndoAgentCall(id, call.callId)).toBe('superseded')
  })

  it('keeps every history when another connection still references a node being undone', () => {
    const { service, id, call } = historyCanvas()
    const other = { ...origin, clientId: 'other' }
    const add = { op: 'add_node', tempId: 'a', node: { nodeType: 'image_generation', title: 'Image' } } as const
    const source = service.apply(id, [add], origin).created.a!
    const target = service.apply(id, [add], call).created.a!
    service.apply(id, [{ op: 'connect', edge: { kind: 'reference', source, target } }], other)
    const before = service.read(id)
    expect(() => { service.undo(id, origin) }).toThrow(expect.objectContaining({ code: 'HUA_CANVAS_GRAPH_INVALID' }))
    expect(service.read(id)).toEqual(before)
    expect(service.canUndoAgentCall(id, call.callId)).toBe('available')
    service.undo(id, other)
    expect(service.read(id).edges).toEqual([])
    service.undo(id, origin)
    expect(service.read(id).nodes).toMatchObject([{ id: target }])
    expect(service.undoAgentCall(id, call.callId)).toBe('undone')
    expect(service.read(id)).toMatchObject({ nodes: [], seq: 6 })
  })

  it('isolates person gestures and Agent calls across undo, redo, compaction and restart', async () => {
    const database = createDatabase(databases)
    const provider = new CanvasYjsProviderService(database.database, { ...config, captureTimeout: 0 })
    providers.push(provider)
    const context = new Context()
    contexts.push(context)
    const service = new CanvasServiceController(context, provider)
    const { id } = service.create({ title: 'Scoped history' })
    const sessionId = service.bindSession(id, SessionId('main'))
    const call = { author: 'agent', sessionId, callId: 'call' } as const
    const add = (title: string) => ({ op: 'add_node', node: { nodeType: 'text', title } } as const)
    service.apply(id, [add('Person')], origin)
    service.apply(id, [add('Agent')], call)
    service.apply(id, [add('More')], origin)
    const before = service.read(id)
    service.undo(id, origin)
    expect(service.read(id).nodes).toHaveLength(2)
    service.undo(id, call)
    expect(service.read(id).nodes).toMatchObject([{ data: { title: 'Person' } }])
    service.redo(id, { ...call, sessionId: 'other' })
    expect(service.read(id).seq).toBe(5)
    service.redo(id, origin)
    expect(service.read(id).nodes.map(node => node.data.title)).toEqual(expect.arrayContaining(['Person', 'More']))
    const delta = provider.nextDelta(id, 6, new AbortController().signal)
    service.redo(id, call)
    expect(await delta).toMatchObject({ seq: 7, origin: call })
    expect(service.read(id)).toEqual({ ...before, seq: 7 })
    expect(service.describeChanges(id, 3)).toMatchObject([
      { origin, field: 'undo' }, { origin: call, field: 'undo' },
      { origin, field: 'redo' }, { origin: call, field: 'redo' },
    ])
    service.redo(id, origin)
    service.redo(id, call)
    expect(service.read(id).seq).toBe(7)
    service.undo(id, origin)
    service.undo(id, call)
    const snapshot = service.read(id)
    provider.compact(id)
    provider.dispose()
    const restarted = createProvider(database, providers)
    expect(restarted.redoAgentCall(id, call.callId)).toBe('history-cleared')
    expect(restarted.undoAgentCall(id, call.callId, 2)).toBe('history-cleared')
    restarted.undo(id, origin)
    restarted.redo(id, origin)
    expect(restarted.read(id)).toEqual(snapshot)
  })

  it('undoes a selected call across unrelated edits, preserving later data and frame changes on replay', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const context = new Context()
    contexts.push(context)
    const service = new CanvasServiceController(context, provider)
    const { id } = service.create({ title: 'Interleaved writes' })
    const sessionId = service.bindSession(id, SessionId('main'))
    const first = { author: 'agent', sessionId, callId: 'first' } as const
    const second = { ...first, callId: 'second' }
    const add = { op: 'add_node', node: { nodeType: 'text', title: 'Original' } } as const
    const nodeId = service.apply(id, [{ ...add, tempId: 'a' }], origin).created.a
    if (!nodeId) throw new Error('Missing created node')
    service.apply(id, [{ op: 'update_node', nodeId, patch: { nodeType: 'text', title: 'Updated' } }], first)
    service.apply(id, [{ op: 'update_node', nodeId, patch: { nodeType: 'text', text: 'Keep' } }], second)
    service.apply(id, [add], first)
    service.apply(id, [{ op: 'move', frames: { [nodeId]: { position: { x: 25, y: 30 } } } }], origin)
    const original = service.read(id)
    expect(service.undoAgentCall(id, first.callId)).toBe('undone')
    expect(service.canUndoAgentCall(id, second.callId)).toBe('available')
    const snapshot = service.read(id)
    expect(snapshot.nodes).toMatchObject([{ data: { title: 'Original', text: 'Keep' }, frame: { position: { x: 25, y: 30 } } }])
    expect(service.redoAgentCall(id, first.callId)).toBe('available')
    expect(service.read(id)).toEqual({ ...original, seq: snapshot.seq + 1 })
    provider.dispose()
    // A Y.Map may replay in a different iteration order.
    const byId = (state: CanvasSnapshot) => ({ ...state, nodes: state.nodes.toSorted((a, b) => a.id.localeCompare(b.id)) })
    expect(byId(createProvider(database, providers).read(id))).toEqual({ ...byId(original), seq: snapshot.seq + 1 })
  })

  it('opens a v6 group without section metadata and fences pre-section readers', () => {
    const database = openTestDatabase()
    databases.push(database)
    const old = CANVAS_MIGRATIONS.slice(0, 6)
    const release = database.database.registerMigrations('canvas', old)
    const provider = createProvider(database, providers)
    const { id } = provider.create({ title: 'v6' })
    const groupId = newNodeId()
    const node = createTextNodeProjection()
    provider.transact(id, origin, [
      { kind: 'write_node', node: { ...node, frame: { ...node.frame, parentId: groupId } } },
      { kind: 'write_node', node: { ...node, id: groupId, data: { nodeType: 'node_group', title: 'Legacy' } } },
    ])
    const before = provider.read(id)
    provider.compact(id)
    provider.dispose()
    release()
    database.database.registerMigrations('canvas', CANVAS_MIGRATIONS)()
    expect(createProvider(database, providers).read(id)).toEqual(before)
    expect(() => database.database.registerMigrations('canvas', old))
      .toThrow(expect.objectContaining({ code: 'HUA_DB_MODULE_TOO_NEW' }))
  })

  it('reads pre-M2 data after upgrade and rejects an older reader before opening rooms', () => {
    const database = openTestDatabase()
    databases.push(database)
    const old = CANVAS_MIGRATIONS.slice(0, 4)
    const release = database.database.registerMigrations('canvas', old)
    const provider = createProvider(database, providers)
    const { id } = provider.create({ title: 'M1' })
    const node = createTextNodeProjection()
    provider.transact(id, origin, [{ kind: 'write_node', node }])
    provider.compact(id)
    provider.dispose()
    release()
    database.database.registerMigrations('canvas', CANVAS_MIGRATIONS)()
    expect(createProvider(database, providers).read(id).nodes).toEqual([node])
    expect(() => database.database.registerMigrations('canvas', old))
      .toThrow(expect.objectContaining({ code: 'HUA_DB_MODULE_TOO_NEW' }))
  })

  it('indexes existing v3 Agent origins once and retains their status after compaction', () => {
    const database = openTestDatabase()
    databases.push(database)
    const release = database.database.registerMigrations('canvas', CANVAS_MIGRATIONS.slice(0, 3))
    const provider = createProvider(database, providers)
    const { id } = provider.create({ title: 'Before upgrade' })
    const sessionId = provider.bindSession(id, SessionId('main'))
    const call = { author: 'agent', sessionId, callId: 'old-call' }
    provider.transact(id, origin, [{ kind: 'write_node', node: createTextNodeProjection() }])
    database.database.transaction(session => {
      session.run('UPDATE canvas_updates SET origin_json = ? WHERE canvas_id = ?', [JSON.stringify(call), id])
    })
    release()
    database.database.registerMigrations('canvas', CANVAS_MIGRATIONS)()
    database.database.registerMigrations('canvas', CANVAS_MIGRATIONS)
    provider.compact(id)
    provider.dispose()
    const restarted = createProvider(database, providers)
    expect(restarted.undoAgentCall(id, call.callId)).toBe('history-cleared')
    expect(restarted.read(id).seq).toBe(1)
  })

  it.each(['undo', 'redo'] as const)('reopens the committed document after a %s storage failure', action => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const { id } = provider.create({ title: 'Undo rollback' })
    const sessionId = provider.bindSession(id, SessionId('main'))
    const call = { author: 'agent', sessionId, callId: 'undo' } as const
    provider.transact(id, call, [{ kind: 'write_node', node: createTextNodeProjection() }])
    if (action === 'redo') provider.undoAgentCall(id, call.callId)
    const before = provider.read(id)
    database.database.transaction(session => {
      session.exec('CREATE TRIGGER reject_undo BEFORE INSERT ON canvas_updates BEGIN SELECT RAISE(ABORT, "disk full"); END')
    })
    expect(() => { provider[action](id, call) }).toThrow(expect.objectContaining({ code: 'HUA_CANVAS_STORAGE_FAILED' }))
    expect(provider.read(id)).toEqual(before)
    expect(provider.canUndoAgentCall(id, call.callId)).toBe('history-cleared')
  })

  it('reports cleared history after provider restart and superseded after a later edit', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const context = new Context()
    contexts.push(context)
    new CanvasServiceController(context, provider)
    const { id } = context.canvas.create({ title: 'Undo history' })
    const callOrigin = { author: 'agent', sessionId: SessionId('session-undo'), callId: 'call-undo' } as const
    context.canvas.bindSession(id, callOrigin.sessionId)
    context.canvas.apply(id, [{ op: 'add_node', node: { nodeType: 'text', title: 'Agent note', text: 'Draft' } }], callOrigin)
    const node = context.canvas.read(id).nodes[0]
    if (!node || node.data.nodeType !== 'text') throw new Error('Expected the Agent text node')
    context.canvas.apply(id, [{ op: 'update_node', nodeId: node.id, patch: { nodeType: 'text', title: 'Person edited' } }], origin)
    expect(context.canvas.canUndoAgentCall(id, callOrigin.callId)).toBe('superseded')
    expect(context.canvas.undoAgentCall(id, callOrigin.callId)).toBe('superseded')
    provider.compact(id)
    provider.dispose()
    const restarted = createProvider(database, providers)
    expect(restarted.canUndoAgentCall(id, callOrigin.callId)).toBe('history-cleared')
  })

  it('places each new text node to the right of the current bounds and maps only supplied temporary IDs', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const context = new Context()
    contexts.push(context)
    const service = new CanvasServiceController(context, provider)
    const { id } = service.create({ title: 'Bounds' })
    const node = { nodeType: 'text', title: 'Text' } as const
    expect(service.apply(id, [
      { op: 'add_node', node, frame: { position: { x: -600, y: -70 } } },
      { op: 'add_node', node, frame: { position: { x: 1200, y: 80 }, size: { width: 540, height: 100 } } },
    ], origin)).toEqual({ seq: 1, created: {} })

    const result = service.apply(id, [
      { op: 'add_node', node, tempId: 'first' },
      { op: 'add_node', node },
      { op: 'add_node', node, tempId: 'last' },
    ], origin)
    const nodes = service.read(id).nodes
    const first = nodes.find(entry => entry.frame.position.x === 1980)
    const last = nodes.find(entry => entry.frame.position.x === 2908)
    expect(first?.frame.position.y).toBe(-70)
    expect(last?.frame.position.y).toBe(-70)
    expect(nodes).toHaveLength(5)
    expect(result).toEqual({ seq: 2, created: { first: first?.id, last: last?.id } })
    expect(() => service.apply(id, [
      { op: 'add_node', node, tempId: 'same' },
      { op: 'add_node', node, tempId: 'same' },
    ], origin)).toThrow(expect.objectContaining({ code: 'HUA_CANVAS_OP_INVALID' }))
    expect(service.read(id).seq).toBe(2)
  })

  function mediaCanvas() {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const context = new Context()
    contexts.push(context)
    new CanvasServiceController(context, provider)
    const { id } = provider.create({ title: 'Shots' })
    const run = (...ops: CanvasOp[]) => context.canvas.apply(id, ops, origin)
    const { created } = run(
      { op: 'add_node', tempId: 'image', node: { nodeType: 'image_generation', title: 'Image' } },
      { op: 'add_node', tempId: 'a', node: { nodeType: 'video_generation', title: 'A' } },
      { op: 'add_node', tempId: 'b', node: { nodeType: 'video_generation', title: 'B' } },
    )
    if (!created.a || !created.b || !created.image) throw new Error('Missing media nodes')
    return { id, provider, database, run, read: () => context.canvas.read(id), a: created.a, b: created.b, image: created.image }
  }

  it('persists a group inside another group and restores membership on ungroup', () => {
    const { run, read, a, b, image, provider, database, id } = mediaCanvas()
    const frame = read().nodes.find(node => node.id === a)!.frame
    run({ op: 'group', nodeIds: [a, b, image] })
    const outer = read().nodes.find(node => node.data.nodeType === 'node_group')!.id
    run({ op: 'group', nodeIds: [a, b] })
    const flow = read().nodes.find(node => node.data.nodeType === 'node_group' && node.id !== outer)!
    expect(flow.frame.parentId).toBe(outer)
    expect(read().nodes.find(node => node.id === a)?.frame).toEqual({ ...frame, parentId: flow.id })
    run({ op: 'ungroup', groupId: flow.id })
    expect(read().nodes.find(node => node.id === a)?.frame.parentId).toBe(outer)
    run({ op: 'ungroup', groupId: outer })
    expect(read().nodes.map(node => node.frame.parentId)).toEqual([undefined, undefined, undefined])
    run({ op: 'group', nodeIds: [a, b] })
    const snapshot = read()
    provider.compact(id)
    provider.dispose()
    expect(createProvider(database, providers).read(id)).toEqual(snapshot)
  })

  it('rejects empty, repeated, missing and mixed-parent group members atomically', () => {
    const { run, read, a, b, image } = mediaCanvas()
    run({ op: 'group', nodeIds: [a, b] })
    const before = read()
    const group = before.nodes.find(node => node.data.nodeType === 'node_group')!
    for (const nodeIds of [[], [image, image], [newNodeId()], [a, image], [group.id, a]]) {
      expect(() => run(
        { op: 'update_node', nodeId: a, patch: { nodeType: 'video_generation', prompt: 'discard' } },
        { op: 'group', nodeIds },
      )).toThrow()
    }
    expect(() => run({ op: 'ungroup', groupId: image })).toThrow()
    expect(() => run({ op: 'move', frames: { [image]: { position: { x: 1, y: 2 }, parentId: a } } })).toThrow()
    expect(read()).toEqual(before)
  })

  it('nests groups at any depth, and rejects groups that contain themselves or an episode section', () => {
    const { run, read, a, b, provider, database, id } = mediaCanvas()
    let member = a
    for (const tempId of ['inner', 'middle', 'outer', 'outermost']) {
      const next = run({ op: 'group', tempId, nodeIds: [member] }).created[tempId]
      if (!next) throw new Error('Missing group')
      member = next
    }
    const { nodes } = read()
    const chain: string[] = []
    for (let parent = nodes.find(node => node.id === a)?.frame.parentId; parent; parent = nodes.find(node => node.id === parent)?.frame.parentId) chain.push(parent)
    expect(chain).toHaveLength(4)
    expect(collectGroupRunIds(nodes, member)).toEqual([a])
    const [inner] = chain
    const cyclic = nodes.map(node => node.id === member ? { ...node, frame: { ...node.frame, parentId: inner as NodeId } } : node)
    expect(() => { validateCanvas(cyclic, []) }).toThrow('cannot contain themselves')

    const section = { kind: 'episode_shots', episodeId: { scriptId: ScriptIdSchema.parse(uuidv7()), episode: 1 } } as const
    const sectionId = run({ op: 'ensure_section', section, title: 'Shots', tempId: 'section' }).created.section!
    const before = read()
    expect(() => run({ op: 'group', nodeIds: [sectionId, b] })).toThrow()
    expect(() => run({ op: 'attach_to_group', groupId: member, nodeIds: [sectionId] })).toThrow()
    expect(read()).toEqual(before)
    provider.compact(id)
    provider.dispose()
    const parents = (snapshot: CanvasSnapshot) => new Map(snapshot.nodes.map(node => [node.id, node.frame.parentId]))
    expect(parents(createProvider(database, providers).read(id))).toEqual(parents(before))
  })

  it('keeps references out of the DAG and binds media items through disconnect and source deletion', () => {
    const { run, read, a, b, image, id, database } = mediaCanvas()
    const edge = { kind: 'media', source: image, target: a, targetSlot: 'firstFrame' } as const
    run(
      { op: 'update_node', nodeId: a, patch: { nodeType: 'video_generation', prompt: 'Pan' } },
      { op: 'connect', edge },
      { op: 'connect', edge: { kind: 'continuation', source: a, target: b } },
      { op: 'connect', edge: { kind: 'reference', source: b, target: image } },
    )
    const snapshot = read()
    const media = snapshot.edges.find(item => item.kind === 'media')!
    expect(snapshot.nodes.find(node => node.id === a)?.data).toMatchObject({
      prompt: 'Pan', mediaSlots: { firstFrame: [{ id: media.targetSlotItemId, source: { type: 'node_output', nodeId: image } }] },
    })
    expect(createProvider(database, providers).read(id)).toEqual(snapshot)
    run({ op: 'disconnect', edgeId: media.id })
    expect(read().nodes.find(node => node.id === a)?.data).toHaveProperty('mediaSlots', {})
    run({ op: 'connect', edge }, { op: 'remove_node', nodeId: image })
    expect(read().edges).toMatchObject([{ kind: 'continuation' }])
    expect(read().nodes.find(node => node.id === a)?.data).toHaveProperty('mediaSlots', {})
  })

  it('places a connected item at the requested position and rejects an invalid one', () => {
    const { run, read, a, image } = mediaCanvas()
    const edge = { kind: 'media', source: image, target: a, targetSlot: 'referenceImages' } as const
    run({ op: 'connect', edge, order: 3 }, { op: 'connect', edge }, { op: 'connect', edge, order: 0 })
    const data = read().nodes.find(node => node.id === a)?.data
    expect(data?.nodeType === 'video_generation' && data.mediaSlots.referenceImages?.map(item => item.order)).toEqual([3, 4, 0])
    for (const order of [-1, 0.5]) {
      expect(() => run({ op: 'connect', edge, order })).toThrow(expect.objectContaining({ code: 'HUA_CANVAS_OP_INVALID' }))
    }
  })

  it('rejects invalid endpoints, cycles, first-frame conflicts and missing slot bindings', () => {
    const { run, read, a, b, image } = mediaCanvas()
    run({ op: 'connect', edge: { kind: 'continuation', source: a, target: b } })
    const before = read()
    const invalid: CanvasOp[] = [
      { op: 'connect', edge: { kind: 'continuation', source: b, target: a } },
      { op: 'connect', edge: { kind: 'continuation', source: image, target: a } },
      { op: 'connect', edge: { kind: 'media', source: image, target: b, targetSlot: 'firstFrame' } },
      { op: 'connect', edge: { kind: 'media', source: b, target: a, targetSlot: 'referenceVideos' } },
      { op: 'connect', edge: { kind: 'media', source: b, target: image, targetSlot: 'inputImages' } },
      { op: 'update_node', nodeId: a, patch: { nodeType: 'video_generation', mediaSlots: {
        firstFrame: [{ id: newSlotItemId(), order: 0, required: true, source: { type: 'node_output', nodeId: image } }],
      } } },
    ]
    for (const op of invalid) expect(() => run(op)).toThrow(expect.objectContaining({ code: 'HUA_CANVAS_GRAPH_INVALID' }))
    expect(read()).toEqual(before)
  })

  it('rejects an invalid CanvasOp batch before persisting any valid prefix', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const context = new Context()
    contexts.push(context)
    const canvas = provider.create({ title: 'Atomic operations' })
    new CanvasServiceController(context, provider)
    const service = context.canvas

    expect(() => service.apply(canvas.id, [
      { op: 'add_node', node: { nodeType: 'text', title: 'Draft', text: 'uncommitted' } },
      {
        op: 'connect',
        edge: {
          kind: 'media',
          source: newNodeId(),
          target: newNodeId(),
          targetSlot: 'inputImages',
        },
      },
    ], origin)).toThrow(expect.objectContaining({ code: 'HUA_CANVAS_OP_INVALID' }))
    expect(service.read(canvas.id)).toMatchObject({ seq: 0, nodes: [], edges: [] })
    expect(database.database.read(session => session.all('SELECT seq FROM canvas_updates WHERE canvas_id = ?', [canvas.id]))).toEqual([])
  })

  it('keeps the persisted room unchanged when an operation write fails in SQLite', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const context = new Context()
    contexts.push(context)
    const canvas = provider.create({ title: 'Storage failure' })
    new CanvasServiceController(context, provider)
    const service = context.canvas
    database.database.transaction(session => {
      session.exec('CREATE TRIGGER reject_canvas_operation BEFORE INSERT ON canvas_updates BEGIN SELECT RAISE(ABORT, "disk full"); END')
    })

    expect(() => service.apply(canvas.id, [
      { op: 'add_node', node: { nodeType: 'text', title: 'Draft', text: 'not persisted' } },
    ], origin)).toThrow(expect.objectContaining({ code: 'HUA_CANVAS_STORAGE_FAILED' }))
    expect(service.read(canvas.id)).toMatchObject({ seq: 0, nodes: [], edges: [] })
  })

  it('restores an accepted Yjs update after provider restart and snapshot compaction', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: '  Story  ' })
    const node = createTextNodeProjection()
    provider.transact(canvas.id, origin, [{ kind: 'write_node', node }])

    expect(provider.read(canvas.id).nodes[0]?.data).toEqual({ nodeType: 'text', title: 'Notes', text: 'Draft' })
    expect(provider.snapshot(canvas.id).seq).toBe(1)

    provider.dispose()
    const replayed = createProvider(database, providers)
    expect(replayed.read(canvas.id).seq).toBe(1)
    replayed.compact(canvas.id)
    replayed.dispose()

    const restored = createProvider(database, providers)
    expect(restored.read(canvas.id)).toMatchObject({
      id: canvas.id,
      seq: 1,
      nodes: [{
        id: node.id,
        createdBy: 'person',
        data: { nodeType: 'text', title: 'Notes', text: 'Draft' },
        frame: { position: { x: 10, y: 20 } },
      }],
      edges: [],
    })
    expect(database.database.read(session => session.all('SELECT seq FROM canvas_updates WHERE canvas_id = ?', [canvas.id]))).toEqual([])
    expect(database.database.read(session => session.get('SELECT last_seq FROM canvas_snapshots WHERE canvas_id = ?', [canvas.id]))?.last_seq).toBe(1)
    restored.dispose()
  })

  it('persists origin-filtered changes and expires cursors covered by compaction', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const serviceContext = new Context()
    contexts.push(serviceContext)
    const service = new CanvasServiceController(serviceContext, provider)
    const canvas = service.create({ title: 'Facts' })
    const first = service.apply(canvas.id, [{
      op: 'add_node', tempId: 'first', node: { nodeType: 'text', title: 'Draft', text: 'Original' },
    }], origin)
    const nodeId = first.created.first
    if (nodeId === undefined) throw new Error('Missing node ID')
    service.apply(canvas.id, [{ op: 'update_node', nodeId, patch: { nodeType: 'text', title: 'Edited' } }], {
      author: 'agent', sessionId: 'facts-session', callId: 'facts-call',
    })
    const beforeFingerprint = service.fingerprint(canvas.id)
    expect(service.describeChanges(canvas.id, 0)).toEqual(expect.arrayContaining([
      expect.objectContaining({ seq: 1, kind: 'node_added', nodeId }),
      expect.objectContaining({ seq: 2, kind: 'field_changed', field: 'title', nodeId }),
    ]))
    expect(service.describeChanges(canvas.id, 0, { excludeOrigin: 'agent' })).toEqual([
      expect.objectContaining({ seq: 1, kind: 'node_added', nodeId }),
    ])
    service.apply(canvas.id, [{ op: 'move', frames: { [nodeId]: { position: { x: 100, y: 40 } } } }], origin)
    expect(service.fingerprint(canvas.id)).not.toBe(beforeFingerprint)
    provider.compact(canvas.id)
    expect(() => service.describeChanges(canvas.id, 0)).toThrow(expect.objectContaining({ code: 'HUA_CANVAS_CHANGE_CURSOR_EXPIRED' }))
    expect(service.describeChanges(canvas.id, 3)).toEqual([])
  })

  it('rejects an invalid update batch without persisting or publishing it', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Canvas' })
    const invalidEdge = {
      id: newEdgeId(),
      kind: 'media' as const,
      source: newNodeId(),
      target: newNodeId(),
      targetSlot: 'inputImages' as const,
      targetSlotItemId: newSlotItemId(),
    }

    expect(() => provider.transact(canvas.id, origin, [
      { kind: 'write_node', node: createTextNodeProjection() },
      { kind: 'write_edge', edge: invalidEdge },
    ]))
      .toThrow(expect.objectContaining({ code: 'HUA_CANVAS_GRAPH_INVALID' }))
    expect(provider.read(canvas.id).nodes).toEqual([])
    expect(database.database.read(session => session.all('SELECT seq FROM canvas_updates WHERE canvas_id = ?', [canvas.id]))).toEqual([])
    provider.dispose()
  })

  it('rejects changes to a node creation identity without committing the transaction', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Canvas' })
    const original = createTextNodeProjection()
    provider.transact(canvas.id, origin, [{ kind: 'write_node', node: original }])
    const changedIdentity = { ...original, createdBy: 'agent' as const }

    expect(() => provider.transact(canvas.id, origin, [{ kind: 'write_node', node: changedIdentity }]))
      .toThrow(expect.objectContaining({ code: 'HUA_CANVAS_OP_INVALID' }))
    expect(provider.read(canvas.id)).toMatchObject({ seq: 1, nodes: [original] })
    provider.dispose()
  })

  it('returns a Yjs differential update against a replica state vector', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Canvas' })
    provider.transact(canvas.id, origin, [{ kind: 'write_node', node: createTextNodeProjection() }])
    const replica = new Y.Doc()
    const differential = provider.snapshot(canvas.id, Y.encodeStateVector(replica))
    Y.applyUpdate(replica, differential.update)
    expect(differential.seq).toBe(1)
    expect(replica.getMap('nodes').size).toBe(1)
    expect(replica.getMap<Y.Map<unknown>>('nodes').get(provider.read(canvas.id).nodes[0]!.id)?.get('data'))
      .toBeInstanceOf(Y.Map)
    const node = replica.getMap<Y.Map<unknown>>('nodes').get(provider.read(canvas.id).nodes[0]!.id)!
    const data = node.get('data') as Y.Map<unknown>
    expect(data.get('text')).toBeInstanceOf(Y.Text)
    replica.destroy()
    provider.dispose()
  })

  it('reports invalid replica state vectors with a stable sync error', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Canvas' })
    expect(() => provider.snapshot(canvas.id, Uint8Array.from([255])))
      .toThrow(expect.objectContaining({ code: 'HUA_CANVAS_SYNC_INVALID' }))
    provider.dispose()
  })

  it('keeps the room unchanged when SQLite rejects the update transaction', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Canvas' })
    database.database.transaction(session => {
      session.exec('CREATE TRIGGER reject_canvas_updates BEFORE INSERT ON canvas_updates BEGIN SELECT RAISE(ABORT, "disk full"); END')
    })

    expect(() => provider.transact(canvas.id, origin, [{ kind: 'write_node', node: createTextNodeProjection() }]))
      .toThrow(expect.objectContaining({ code: 'HUA_CANVAS_STORAGE_FAILED' }))
    expect(provider.read(canvas.id)).toMatchObject({ seq: 0, nodes: [], edges: [] })
    provider.dispose()
  })

  it('stops recovery at a corrupt update and preserves the remaining log from compaction', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Canvas' })
    const original = createTextNodeProjection()
    provider.transact(canvas.id, origin, [{ kind: 'write_node', node: original }])
    const doc = new Y.Doc()
    Y.applyUpdate(doc, database.database.read(session => session.get(
      'SELECT "update" FROM canvas_updates WHERE canvas_id = ? AND seq = ?',
      [canvas.id, 1],
    ))?.update as Uint8Array)
    const storedNode = doc.getMap<Y.Map<unknown>>('nodes').get(original.id)!
    const storedData = storedNode.get('data') as Y.Map<unknown>
    const storedText = storedData.get('text') as Y.Text
    let stateVector = Y.encodeStateVector(doc)
    doc.transact(() => { storedText.delete(0, storedText.length); storedText.insert(0, 'Middle') }, origin)
    const middleUpdate = Y.encodeStateAsUpdate(doc, stateVector)
    stateVector = Y.encodeStateVector(doc)
    doc.transact(() => { storedText.delete(0, storedText.length); storedText.insert(0, 'Latest') }, origin)
    const latestUpdate = Y.encodeStateAsUpdate(doc, stateVector)
    doc.destroy()
    database.database.transaction(session => {
      session.run('INSERT INTO canvas_updates (canvas_id, seq, "update", origin_json, created_at) VALUES (?, ?, ?, ?, ?)', [
        canvas.id, 2, middleUpdate, JSON.stringify(origin), Date.now(),
      ])
      session.run('INSERT INTO canvas_updates (canvas_id, seq, "update", origin_json, created_at) VALUES (?, ?, ?, ?, ?)', [
        canvas.id, 3, latestUpdate, JSON.stringify(origin), Date.now(),
      ])
    })
    provider.dispose()
    database.database.transaction(session => {
      session.run('UPDATE canvas_updates SET "update" = ? WHERE canvas_id = ? AND seq = ?', [Uint8Array.from([255]), canvas.id, 2])
    })
    const warnings: unknown[] = []
    const restored = createProvider(database, providers, error => warnings.push(error))

    expect(() => restored.read(canvas.id)).toThrow(expect.objectContaining({ code: 'HUA_CANVAS_STORAGE_FAILED' }))
    expect(() => { restored.compact(canvas.id) }).toThrow(expect.objectContaining({ code: 'HUA_CANVAS_STORAGE_FAILED' }))
    expect(warnings).toHaveLength(2)
    expect(database.database.read(session => session.all('SELECT seq FROM canvas_updates WHERE canvas_id = ? ORDER BY seq', [canvas.id])))
      .toEqual([{ seq: 1 }, { seq: 2 }, { seq: 3 }])
    restored.dispose()

    const restarted = createProvider(database, providers)
    expect(() => restarted.read(canvas.id)).toThrow(expect.objectContaining({ code: 'HUA_CANVAS_STORAGE_FAILED' }))
    expect(database.database.read(session => session.get('SELECT last_seq FROM canvas_snapshots WHERE canvas_id = ?', [canvas.id])))
      .toBeUndefined()
    restarted.dispose()
  })

  it('stops recovery at an update with a malformed persisted origin', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Canvas' })
    provider.dispose()
    database.database.transaction(session => {
      session.run('INSERT INTO canvas_updates (canvas_id, seq, "update", origin_json, created_at) VALUES (?, ?, ?, ?, ?)', [
        canvas.id, 1, Uint8Array.from([0, 0]), '{invalid', Date.now(),
      ])
    })
    const warnings: unknown[] = []
    const restored = createProvider(database, providers, error => warnings.push(error))

    expect(() => restored.read(canvas.id)).toThrow(expect.objectContaining({ code: 'HUA_CANVAS_STORAGE_FAILED' }))
    expect(warnings).toHaveLength(1)
  })

  it('canonicalizes extra runtime origin fields before persistence and recovery', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Canvas' })
    const extendedOrigin = Object.assign({}, origin, { requestTag: 'transient' })
    provider.transact(canvas.id, extendedOrigin, [{ kind: 'write_node', node: createTextNodeProjection() }])
    provider.dispose()

    const restored = createProvider(database, providers)
    expect(restored.read(canvas.id).seq).toBe(1)
    expect(database.database.read(session => session.get(
      'SELECT origin_json FROM canvas_updates WHERE canvas_id = ? AND seq = ?',
      [canvas.id, 1],
    ))?.origin_json).toBe(JSON.stringify(origin))
    restored.dispose()
  })

  it('persists latest agent and plan node attributions across snapshots, compaction, restart, and undo', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Attribution Canvas' })
    const sessionId = SessionId('sess-attr')
    provider.bindSession(canvas.id, sessionId)

    const personNode = createTextNodeProjection(newNodeId())
    const agentNode = { ...createTextNodeProjection(newNodeId()), createdBy: 'agent' as const, data: { nodeType: 'text' as const, title: 'Generated', text: 'By agent' } }
    const planNode = { ...createTextNodeProjection(newNodeId()), createdBy: 'plan' as const, data: { nodeType: 'text' as const, title: 'Planned', text: 'By plan' } }

    provider.transact(canvas.id, { author: 'person', clientId: 'c1' }, [{ kind: 'write_node', node: personNode }])
    provider.transact(canvas.id, { author: 'agent', sessionId, callId: 'call-create' }, [{ kind: 'write_node', node: agentNode }])
    provider.transact(canvas.id, { author: 'agent', sessionId, callId: 'call-modify' }, [{
      kind: 'write_node',
      node: { ...personNode, data: { ...personNode.data, title: 'Refined by Agent' } },
    }])
    provider.transact(canvas.id, { author: 'plan', planRunId: 'plan-run-1' }, [{ kind: 'write_node', node: planNode }])

    provider.compact(canvas.id)
    provider.dispose()

    const restored = createProvider(database, providers)
    const snapshot = restored.snapshot(canvas.id)
    const replica = new Y.Doc()
    Y.applyUpdate(replica, snapshot.update)
    const attributions = replica.getMap('nodeAttributions')
    expect(attributions.get(agentNode.id)).toHaveProperty('timestamp', expect.any(Number))
    expect(attributions.get(agentNode.id)).toMatchObject({
      author: 'agent', action: 'created', seq: 2, sessionId, callId: 'call-create',
    })
    expect(attributions.get(personNode.id)).toHaveProperty('timestamp', expect.any(Number))
    expect(attributions.get(personNode.id)).toMatchObject({
      author: 'agent', action: 'modified', seq: 3, sessionId, callId: 'call-modify',
    })
    expect(attributions.get(planNode.id)).toHaveProperty('timestamp', expect.any(Number))
    expect(attributions.get(planNode.id)).toMatchObject({
      author: 'plan', action: 'created', seq: 4, planRunId: 'plan-run-1',
    })
    replica.destroy()
    restored.dispose()
  })

  it('preserves other nodes attributions when undoing the first agent call', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Undo First Call Canvas' })
    const sessionId = SessionId('sess-undo-first')
    provider.bindSession(canvas.id, sessionId)

    const personNode = createTextNodeProjection(newNodeId())
    const agentNodeA = {
      ...createTextNodeProjection(newNodeId()),
      createdBy: 'agent' as const,
      data: { nodeType: 'text' as const, title: 'Added by A', text: 'From call A' },
    }

    provider.transact(canvas.id, { author: 'person', clientId: 'c1' }, [{ kind: 'write_node', node: personNode }])
    provider.transact(canvas.id, { author: 'agent', sessionId, callId: 'call-A' }, [{ kind: 'write_node', node: agentNodeA }])
    provider.transact(canvas.id, { author: 'agent', sessionId, callId: 'call-B' }, [{
      kind: 'write_node',
      node: { ...personNode, data: { ...personNode.data, title: 'Updated by B' } },
    }])

    expect(provider.undoAgentCall(canvas.id, 'call-A')).toBe('undone')

    const readAfterUndo = provider.read(canvas.id)
    expect(readAfterUndo.nodes.find(n => n.id === agentNodeA.id)).toBeUndefined()
    expect(readAfterUndo.nodes.find(n => n.id === personNode.id)?.data.title).toBe('Updated by B')

    const replica = new Y.Doc()
    Y.applyUpdate(replica, provider.snapshot(canvas.id).update)
    const attributions = replica.getMap('nodeAttributions')
    expect(attributions.get(agentNodeA.id)).toBeUndefined()
    expect(attributions.get(personNode.id)).toHaveProperty('timestamp', expect.any(Number))
    expect(attributions.get(personNode.id)).toMatchObject({
      author: 'agent', action: 'modified', seq: 3, sessionId, callId: 'call-B',
    })
    replica.destroy()
  })

  it('clears a person node attribution in both live delta and snapshot when its agent edit is undone', async () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Undo Modify Canvas' })
    const sessionId = SessionId('sess-undo-modify')
    provider.bindSession(canvas.id, sessionId)

    const personNode = createTextNodeProjection(newNodeId())
    provider.transact(canvas.id, { author: 'person', clientId: 'c1' }, [{ kind: 'write_node', node: personNode }])
    const seqAfterEdit = provider.transact(canvas.id, { author: 'agent', sessionId, callId: 'call-A' }, [{
      kind: 'write_node',
      node: { ...personNode, data: { ...personNode.data, title: 'Modified by A' } },
    }])

    const liveDoc = new Y.Doc()
    Y.applyUpdate(liveDoc, provider.snapshot(canvas.id).update)
    expect(liveDoc.getMap('nodeAttributions').get(personNode.id)).toHaveProperty('timestamp', expect.any(Number))
    expect(liveDoc.getMap('nodeAttributions').get(personNode.id)).toMatchObject({
      author: 'agent', action: 'modified', seq: seqAfterEdit, sessionId, callId: 'call-A',
    })

    const controller = new AbortController()
    const nextDeltaPromise = provider.nextDelta(canvas.id, seqAfterEdit, controller.signal)
    expect(provider.undoAgentCall(canvas.id, 'call-A')).toBe('undone')
    const undoDelta = await nextDeltaPromise
    expect(undoDelta).not.toBeNull()
    Y.applyUpdate(liveDoc, undoDelta!.update)
    expect(liveDoc.getMap('nodeAttributions').get(personNode.id)).toBeUndefined()

    const reopenedDoc = new Y.Doc()
    Y.applyUpdate(reopenedDoc, provider.snapshot(canvas.id).update)
    expect(reopenedDoc.getMap('nodeAttributions').get(personNode.id)).toBeUndefined()
    expect(provider.read(canvas.id).nodes.find(n => n.id === personNode.id)?.data.title).toBe(personNode.data.title)

    liveDoc.destroy()
    reopenedDoc.destroy()
  })
})

function createDatabase(databases: ReturnType<typeof openTestDatabase>[]): ReturnType<typeof openTestDatabase> {
  const database = openTestDatabase()
  databases.push(database)
  database.database.registerMigrations('canvas', CANVAS_MIGRATIONS)
  return database
}

function createProvider(
  database: ReturnType<typeof openTestDatabase>,
  providers: CanvasYjsProviderService[],
  warn?: (error: unknown) => void,
): CanvasYjsProviderService {
  const provider = new CanvasYjsProviderService(database.database, config, warn)
  providers.push(provider)
  return provider
}

function createTextNodeProjection(id = newNodeId()) {
  return {
    id,
    createdBy: 'person' as const,
    data: { nodeType: 'text' as const, title: 'Notes', text: 'Draft' },
    frame: { position: { x: 10, y: 20 } },
  }
}
