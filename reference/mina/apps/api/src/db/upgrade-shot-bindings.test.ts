import { expect, test } from 'bun:test'
import * as Y from 'yjs'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { createWorkflowYDoc, exportWorkflowSnapshotFromYDoc, importWorkflowSnapshotToYDoc, type WorkflowYDocHandles } from '../modules/workflows/collaboration/workflow-yjs-document'
import { migrateLegacyShotRefs } from './upgrade-shot-bindings'

const ref = (shotId: string) => ({ documentId: 'storyboard', shotId })
const group = (id: string): WorkflowCanvasNode => ({ id, type: 'flow_group', position: { x: 0, y: 0 }, data: { nodeType: 'flow_group', title: 'Shot', config: {} } })
const video = (id: string, parentId?: string): WorkflowCanvasNode => ({
  id, type: 'video_generation', position: { x: 0, y: 0 }, ...(parentId ? { parentId } : {}),
  data: { nodeType: 'video_generation', title: id, config: {} },
})

/** A canvas as the previous build stored it: `shotRef` inside each node's config. */
const legacyCanvas = (nodes: WorkflowCanvasNode[], shotRefs: Record<string, ReturnType<typeof ref>>): WorkflowYDocHandles => {
  const y = createWorkflowYDoc()
  importWorkflowSnapshotToYDoc(y, { nodes, edges: [] })
  y.ydoc.transact(() => {
    for (const [id, shot] of Object.entries(shotRefs)) ((y.nodes.get(id) as Y.Map<Y.Map<Y.Map<unknown>>>).get('data')!.get('config')!).set('shotRef', shot)
  })
  return y
}

const configOf = (y: WorkflowYDocHandles, id: string) =>
  ((y.nodes.get(id) as Y.Map<Y.Map<Y.Map<unknown>>>).get('data')!.get('config')!).toJSON()

test('a legacy shot video and its group become one binding with origins, keeping shotRef for the old build', () => {
  const y = legacyCanvas([group('g1'), video('v1', 'g1'), video('free')], { g1: ref('sh_aaa1'), v1: ref('sh_aaa1') })
  const result = migrateLegacyShotRefs(y)
  expect(result).toMatchObject({ changed: true, origins: 2, conflicts: [], bindings: [{ key: 'storyboard:sh_aaa1', video: 'v1', group: 'g1' }] })
  expect(exportWorkflowSnapshotFromYDoc(y).shotBindings).toEqual({ 'storyboard:sh_aaa1': { video: 'v1', group: 'g1' } })
  expect(configOf(y, 'v1')).toEqual({ shotRef: ref('sh_aaa1'), origin: { kind: 'shot', ...ref('sh_aaa1') } })
  expect(configOf(y, 'free')).toEqual({})
  // Repeatable: a second run changes nothing.
  expect(migrateLegacyShotRefs(y)).toEqual({ changed: false, origins: 0, bindings: [], conflicts: [] })
})

test('several legacy videos for one shot need an explicit choice; the others stay as candidates', () => {
  const y = legacyCanvas([video('a'), video('b')], { a: ref('sh_bbb2'), b: ref('sh_bbb2') })
  const first = migrateLegacyShotRefs(y)
  expect(first.bindings).toEqual([])
  expect(first.conflicts).toEqual([{ key: 'storyboard:sh_bbb2', shot: ref('sh_bbb2'), candidates: [
    { id: 'a', title: 'a', hasMedia: false, hasTask: false }, { id: 'b', title: 'b', hasMedia: false, hasTask: false },
  ] }])
  expect(y.shotBindings.size).toBe(0)
  const chosen = migrateLegacyShotRefs(y, { 'storyboard:sh_bbb2': 'b' })
  expect(chosen).toEqual({ changed: true, origins: 0, bindings: [{ key: 'storyboard:sh_bbb2', video: 'b' }], conflicts: [] })
  expect(configOf(y, 'a').origin).toEqual({ kind: 'shot', ...ref('sh_bbb2') })
})

test('a shot the new model already decided is never overwritten, even when its binding dangles', () => {
  const y = legacyCanvas([video('old')], { old: ref('sh_ccc3') })
  y.shotBindings.set('storyboard:sh_ccc3', { video: 'deleted-by-user' })
  const result = migrateLegacyShotRefs(y)
  expect(result.bindings).toEqual([])
  expect(y.shotBindings.get('storyboard:sh_ccc3')).toEqual({ video: 'deleted-by-user' })
  expect(result.origins).toBe(1)
})

test('the upgrade reaches other replicas as an ordinary Yjs update', () => {
  const y = legacyCanvas([video('v')], { v: ref('sh_ddd4') })
  const peer = createWorkflowYDoc()
  Y.applyUpdate(peer.ydoc, Y.encodeStateAsUpdate(y.ydoc))
  const vector = Y.encodeStateVector(y.ydoc)
  migrateLegacyShotRefs(y)
  Y.applyUpdate(peer.ydoc, Y.encodeStateAsUpdate(y.ydoc, vector))
  expect(exportWorkflowSnapshotFromYDoc(peer).shotBindings).toEqual({ 'storyboard:sh_ddd4': { video: 'v' } })
  expect(exportWorkflowSnapshotFromYDoc(peer).nodes[0]!.data.config).toEqual({ origin: { kind: 'shot', ...ref('sh_ddd4') } })
})
