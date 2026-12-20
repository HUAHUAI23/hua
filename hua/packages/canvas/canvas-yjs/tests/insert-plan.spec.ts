import { CanvasError, type PlanOrigin } from '@hua/canvas'
import { PlanGraphSchema, type NodeMediaView } from '@hua/contracts'
import { newGenTaskId, newMediaObjectId, newNodeId, uuidv7 } from '@hua/ids'
import { afterEach, describe, expect, it } from 'vitest'
import { insertPlanContract } from '../../canvas/tests/insert-plan-contract.ts'
import { openTestDatabase } from '../../../foundation/db/src/index.ts'
import { CANVAS_MIGRATIONS, CanvasYjsProviderService } from '../src/index.ts'

const config = { snapshotUpdateThreshold: 50, snapshotIdleMs: 30_000, maxFrameBytes: 1_048_576, ackTimeoutMs: 30_000 } as const
const databases: ReturnType<typeof openTestDatabase>[] = []
const providers: CanvasYjsProviderService[] = []

afterEach(() => {
  for (const provider of providers.splice(0)) provider.dispose()
  for (const database of databases.splice(0)) database.cleanup()
})

function createProviderFactory() {
  const database = openTestDatabase()
  databases.push(database)
  database.database.registerMigrations('canvas', CANVAS_MIGRATIONS)
  return function open() {
    const provider = new CanvasYjsProviderService(database.database, config)
    providers.push(provider)
    return provider
  }
}

const person = { author: 'person', clientId: 'editor' } as const

function version() {
  return { taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] }
}

function setupPlan() {
  const open = createProviderFactory()
  const provider = open()
  const id = provider.create({ title: 'Plan' }).id
  const documentId = uuidv7()
  function insert(planRunId: string, { prompt = 'P1', fingerprint = 'a', shotIds = ['shot-1'], host = provider } = {}) {
    const graph = PlanGraphSchema.parse({
      items: shotIds.map(shotId => ({
        identity: { kind: 'shot', documentId, shotId }, inputFingerprint: fingerprint.repeat(64),
        nodes: [{ key: shotId, nodeType: 'video_generation', title: 'Shot', prompt, model: 'video', params: {}, bindings: [] }],
        edges: [], report: { adjustments: [], blockedRefs: [], issues: [] },
      })),
    })
    return host.insertPlan(id, {
      scope: { kind: 'canvas', id }, canvasId: id, expectedFingerprint: host.fingerprint(id), graph,
    }, { author: 'plan', planRunId })
  }
  function edit(patch: { prompt?: string; mediaView?: NodeMediaView }) {
    const node = provider.read(id).nodes[0]
    if (!node || !('prompt' in node.data)) throw new Error('Missing generation node')
    provider.transact(id, person, [{ kind: 'write_node', node: { ...node, data: { ...node.data, ...patch } } }])
  }
  return { open, provider, id, insert, edit }
}

describe('CanvasService.insertPlan (Yjs Host)', () => {
  insertPlanContract(projectId => {
    const open = createProviderFactory()
    const provider = open()
    const id = provider.create({ title: 'Plan', ...(projectId ? { projectId } : {}) }).id
    return {
      canvas: provider,
      id,
      get origins() {
        const origins = new Map<number, PlanOrigin>()
        for (const { seq, origin } of provider.describeChanges(id, 0)) {
          if (origin.author === 'plan') origins.set(seq, origin)
        }
        return [...origins.values()]
      },
      editNode(nodeId, edit) {
        const node = provider.read(id).nodes.find(candidate => candidate.id === nodeId)
        if (!node || !('prompt' in node.data)) throw new CanvasError('Expected a generation node', 'HUA_CANVAS_OP_INVALID')
        provider.transact(id, { author: 'person', clientId: 'plan-test' }, [{
          kind: 'write_node',
          node: {
            ...node,
            data: {
              ...node.data,
              ...(edit.prompt === undefined ? {} : { prompt: edit.prompt }),
              ...(edit.mediaView === undefined ? {} : { mediaView: edit.mediaView }),
            },
            ...(edit.frame === undefined ? {} : { frame: edit.frame }),
          },
        }])
      },
    }
  })

  it('spaces two video shots by their default width and leaves both frames unchanged on replay', () => {
    const { provider, id, insert } = setupPlan()
    const shots = { shotIds: ['shot-1', 'shot-2'] }
    const first = insert('run-1', shots)
    const before = provider.read(id)
    expect(first.items.map(item => before.nodes.find(node => node.id === item.nodes[0]?.nodeId)?.frame)).toEqual([
      { position: { x: 0, y: 0 } }, { position: { x: 630, y: 0 } },
    ])
    const replay = insert('run-2', shots)
    expect(replay.seq).toBe(first.seq)
    expect(replay.items.map(item => item.nodes[0]?.action)).toEqual(['skipped', 'skipped'])
    expect(provider.read(id)).toEqual(before)
  })

  it('appends a shot beyond the right edge of a moved and resized shot without moving it', () => {
    const { provider, id, insert } = setupPlan()
    insert('run-1')
    const node = provider.read(id).nodes[0]!
    const frame = { position: { x: 100, y: 45 }, size: { width: 750, height: 300 } }
    provider.transact(id, person, [{ kind: 'write_node', node: { ...node, frame } }])
    const result = insert('run-2', { shotIds: ['shot-2', 'shot-1'] })
    const nodes = provider.read(id).nodes
    expect(nodes.find(item => item.id === node.id)?.frame).toEqual(frame)
    expect(nodes.find(item => item.id === result.items[0]?.nodes[0]?.nodeId)?.frame).toEqual({ position: { x: 1090, y: 0 } })
  })

  it('keeps nodes created by independent plan operations', () => {
    const { provider, id, insert } = setupPlan()
    const node = {
      id: newNodeId(), createdBy: 'plan' as const, frame: { position: { x: 20, y: 40 } },
      data: { nodeType: 'text' as const, title: 'Notes', text: 'Keep' },
    }
    provider.transact(id, { author: 'plan', planRunId: 'other' }, [{ kind: 'write_node', node }])
    expect(insert('run-1').orphanNodeIds).toEqual([])
    expect(provider.read(id).nodes).toContainEqual(node)
    expect(insert('run-2').seq).toBe(2)
  })

  it('restores stable plan mappings after the Host provider restarts', () => {
    const { open, provider, insert } = setupPlan()
    const first = insert('run-1')
    const nodeId = first.items[0]?.nodes[0]?.nodeId
    if (!nodeId) throw new Error('Missing plan node')
    provider.dispose()
    const replay = insert('run-2', { host: open() })
    expect(replay.seq).toBe(first.seq)
    expect(replay.items[0]?.nodes[0]).toMatchObject({ nodeId, action: 'skipped', skipReason: 'unchanged' })
  })

  it('records the manual prompt at generation time across a restart', () => {
    const { insert, edit, provider, open } = setupPlan()
    insert('run-1')
    edit({ prompt: 'Manual' })
    edit({ mediaView: { versions: [version()] } })
    provider.dispose()
    const replay = insert('run-2', { host: open() })
    expect(replay.items[0]?.nodes[0]).toMatchObject({ skipReason: 'prompt_edited', staleOutput: false })
  })

  it('refreshes stale output only when versions change and clears the baseline with them', () => {
    const { insert, edit } = setupPlan()
    const first = version()
    insert('run-1')
    edit({ mediaView: { versions: [first] } })
    const recompile = () => insert('run-2', { fingerprint: 'b' }).items[0]?.nodes[0]
    expect(recompile()).toMatchObject({ staleOutput: true })
    edit({ mediaView: { versions: [first], selected: { taskId: first.taskId, index: 0 } } })
    expect(recompile()).toMatchObject({ staleOutput: true })
    edit({ mediaView: { versions: [first, version()] } })
    expect(recompile()).toMatchObject({ staleOutput: false })
    edit({ mediaView: { versions: [] } })
    expect(insert('run-3').items[0]?.nodes[0]).toMatchObject({ staleOutput: false })
  })

  it('undoes and redoes all writes from one plan run in one sequence each', () => {
    const { provider, id, insert } = setupPlan()
    const origin = { author: 'plan', planRunId: 'run-1' } as const
    insert('run-1')
    insert('run-1', { prompt: 'P2', fingerprint: 'b' })
    const before = provider.read(id)
    expect(before).toMatchObject({ seq: 2, nodes: [{ data: { prompt: 'P2' } }] })
    provider.undo(id, origin)
    expect(provider.read(id)).toMatchObject({ seq: 3, nodes: [], edges: [] })
    provider.redo(id, origin)
    expect(provider.read(id)).toEqual({ ...before, seq: 4 })
    expect(insert('run-2', { prompt: 'P3' }).items[0]?.nodes[0]).toMatchObject({ action: 'updated' })
  })

  it('keeps the entire run when a later edit invalidates its last write', () => {
    const { provider, id, insert } = setupPlan()
    insert('run-1')
    const secondId = insert('run-1', { shotIds: ['shot-2'] }).items[0]?.nodes[0]?.nodeId
    const second = provider.read(id).nodes.find(node => node.id === secondId)
    if (!second || !('prompt' in second.data)) throw new Error('Missing second node')
    provider.transact(id, person, [{ kind: 'write_node', node: { ...second, data: { ...second.data, prompt: 'Manual' } } }])
    const before = provider.read(id)
    provider.undo(id, { author: 'plan', planRunId: 'run-1' })
    expect(provider.read(id)).toEqual(before)
  })

  it.each(['undo', 'remove'] as const)('excludes missing nodes after %s and restores mappings with history', action => {
    const { provider, id, insert } = setupPlan()
    const origin = { author: 'plan', planRunId: 'run-1' } as const
    const nodeId = insert('run-1').items[0]?.nodes[0]?.nodeId
    if (!nodeId) throw new Error('Missing plan node')
    if (action === 'undo') provider.undo(id, origin)
    else provider.transact(id, person, [{ kind: 'remove_node', nodeId }])
    expect(insert('run-2', { shotIds: ['shot-2'] }).orphanNodeIds).toEqual([])
    if (action === 'undo') provider.redo(id, origin)
    else provider.undo(id, person)
    const replay = insert('run-3')
    expect(replay.items[0]?.nodes[0]).toMatchObject({ nodeId, skipReason: 'unchanged' })
    expect(replay.orphanNodeIds).toHaveLength(1)
  })

  it.each(['undo', 'redo'] as const)('restores the projected prompt after %s and restart', action => {
    const { provider, id, insert, open } = setupPlan()
    const origin = { author: 'plan', planRunId: 'run-2' } as const
    const nodeId = insert('run-1').items[0]?.nodes[0]?.nodeId
    insert('run-2', { prompt: 'P2', fingerprint: 'b' })
    provider.undo(id, origin)
    if (action === 'redo') provider.redo(id, origin)
    provider.dispose()
    const host = open()
    expect(host.read(id).nodes[0]?.data).toMatchObject({ prompt: action === 'undo' ? 'P1' : 'P2' })
    expect(insert('run-3', { prompt: 'P3', host }).items[0]?.nodes[0]).toMatchObject({ nodeId, action: 'updated' })
    expect(host.read(id).nodes[0]?.data).toMatchObject({ prompt: 'P3' })
  })

  it('keeps newer outputs when reverting plan inputs and restores the baseline on output undo', () => {
    const { provider, id, insert, edit } = setupPlan()
    const origin = { author: 'plan', planRunId: 'run-2' } as const
    insert('run-1')
    edit({ mediaView: { versions: [version()] } })
    insert('run-2', { prompt: 'P2', fingerprint: 'b' })
    edit({ mediaView: { versions: [version()] } })
    provider.undo(id, origin)
    expect(insert('run-3').items[0]?.nodes[0]).toMatchObject({ staleOutput: true })
    provider.undo(id, person)
    expect(insert('run-4').items[0]?.nodes[0]).toMatchObject({ staleOutput: false })
    provider.redo(id, person)
    expect(insert('run-5').items[0]?.nodes[0]).toMatchObject({ staleOutput: true })
  })
})
