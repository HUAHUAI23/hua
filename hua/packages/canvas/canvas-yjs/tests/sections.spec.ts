import { Context } from '@deepseek-ai/cordis'
import { collectSectionMemberIds, ensureSection, type CanvasOrigin } from '@hua/canvas'
import { CanvasSectionSchema, type CanvasNode } from '@hua/contracts'
import { newEdgeId, newNodeId, uuidv7 } from '@hua/ids'
import { expect, it, onTestFinished } from 'vitest'
import { openTestDatabase } from '../../../foundation/db/src/index.ts'
import { CANVAS_MIGRATIONS, CanvasServiceController, CanvasYjsProviderService } from '../src/index.ts'

const origin = { author: 'person', clientId: 'person' } as const
const other = { author: 'person', clientId: 'other' } as const
const section = CanvasSectionSchema.parse({ kind: 'episode_assets', episodeId: { scriptId: uuidv7(), episode: 1 } })

function setup() {
  const { database, cleanup } = openTestDatabase()
  database.registerMigrations('canvas', CANVAS_MIGRATIONS)
  const config = { snapshotUpdateThreshold: 50, snapshotIdleMs: 30_000, maxFrameBytes: 1_048_576, ackTimeoutMs: 30_000 }
  const provider = new CanvasYjsProviderService(database, config)
  const context = new Context()
  const canvas = new CanvasServiceController(context, provider)
  onTestFinished(async () => {
    await context.fiber.dispose()
    provider.dispose()
    cleanup()
  })
  const { id } = canvas.create({ title: 'Sections' })
  const ensure = (author: CanvasOrigin = origin) => ensureSection(canvas, id, section, 'Assets', author)
  const read = () => canvas.read(id)
  return { canvas, provider, id, ensure, read }
}

it('resolves the authoritative section without overwriting a rename or adding undo steps', () => {
  const { id, canvas, read, ensure } = setup()
  const groupId = ensure()
  canvas.apply(id, [{ op: 'update_node', nodeId: groupId, patch: { nodeType: 'node_group', title: 'Custom' } }], other)
  const before = read()
  expect(ensure(other)).toBe(groupId)
  expect(read()).toEqual(before)
  expect(read().nodes[0]?.data).toEqual({ nodeType: 'node_group', title: 'Custom', config: { section } })
  expect(() => canvas.apply(id, [{ op: 'ungroup', groupId }], origin)).toThrow()
  canvas.undo(id, other)
  expect(read().nodes[0]?.data.title).toBe('Assets')
  canvas.undo(id, origin)
  expect(read().nodes).toEqual([])
  canvas.redo(id, origin)
  expect(ensure()).toBe(groupId)
})

it('distinguishes kind, episode number and work within the same batch', () => {
  const { id, canvas, read } = setup()
  const { created } = canvas.apply(id, [
    section, section, { ...section, kind: 'episode_shots' as const },
    { ...section, episodeId: { ...section.episodeId, episode: 2 } },
    CanvasSectionSchema.parse({ ...section, episodeId: { scriptId: uuidv7(), episode: 1 } }),
  ].map((value, index) => ({ op: 'ensure_section', section: value, tempId: String(index), title: 'Group' })), origin)
  expect(created[0]).toBe(created[1])
  expect(new Set(Object.values(created)).size).toBe(4)
  expect(read().nodes).toHaveLength(4)
  canvas.undo(id, origin)
  expect(read().nodes).toEqual([])
})

it('keeps populated concurrent sections and references, removing only empty duplicates in one undo step', () => {
  const { canvas, provider, id, read, ensure } = setup()
  const empty = ensure(other)
  const small = newNodeId()
  const large = newNodeId()
  const linked = newNodeId()
  const nested = newNodeId()
  const child = newNodeId()
  const root = read().nodes[0]!
  const nodes: CanvasNode[] = [
    ...[small, large, linked].map(id => ({ ...root, id })),
    { ...root, id: nested, data: { nodeType: 'node_group', title: 'Nested' }, frame: { ...root.frame, parentId: large } },
    ...[nested, small].map(parentId => ({
      ...root, id: parentId === nested ? child : newNodeId(), data: { nodeType: 'text' as const, title: 'Note', text: '' },
      frame: { ...root.frame, parentId },
    })),
  ]
  provider.transact(id, other, [
    ...nodes.map(node => ({ kind: 'write_node' as const, node })),
    { kind: 'write_edge', edge: { id: newEdgeId(), kind: 'reference', source: linked, target: small } },
  ])
  const before = read()
  expect(ensure()).toBe(large)
  expect(read().nodes).toEqual(before.nodes.filter(node => node.id !== empty))
  expect(read().edges).toEqual(before.edges)
  expect(collectSectionMemberIds(read().nodes, large)).toEqual([large, nested, child])
  expect(collectSectionMemberIds(read().nodes, empty)).toEqual([])
  canvas.undo(id, origin)
  expect(read().nodes).toEqual(before.nodes)
  canvas.redo(id, origin)
  expect(read().nodes).toEqual(before.nodes.filter(node => node.id !== empty))
})
