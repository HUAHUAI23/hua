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
  function insert(planRunId: string, { prompt = 'P1', fingerprint = 'a', shotId = 'shot-1', host = provider } = {}) {
    const graph = PlanGraphSchema.parse({
      items: [{
        identity: { kind: 'shot', documentId, shotId }, inputFingerprint: fingerprint.repeat(64),
        nodes: [{ key: 'video', nodeType: 'video_generation', title: 'Shot', prompt, model: 'video', params: {}, bindings: [] }],
        edges: [], report: { adjustments: [], blockedRefs: [], issues: [] },
      }],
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

  it('undoes and redoes all writes associated with one plan origin', () => {
    const database = openTestDatabase()
    databases.push(database)
    database.database.registerMigrations('canvas', CANVAS_MIGRATIONS)
    const provider = new CanvasYjsProviderService(database.database, config)
    providers.push(provider)
    const id = provider.create({ title: 'Undo plan' }).id
    const input = {
      scope: { kind: 'canvas' as const, id }, canvasId: id, expectedFingerprint: provider.fingerprint(id),
      graph: PlanGraphSchema.parse({
        items: [{ identity: { kind: 'shot', documentId: uuidv7(), shotId: 'shot-undo' }, inputFingerprint: 'a'.repeat(64),
          nodes: [{ key: 'text-undo', nodeType: 'text', title: 'Shot', text: 'Description' }], edges: [],
          report: { adjustments: [], blockedRefs: [], issues: [] } }],
      }),
    }
    const origin = { author: 'plan' as const, planRunId: 'run-undo' }
    provider.insertPlan(id, input, origin)
    expect(provider.read(id).nodes).toHaveLength(1)
    provider.undo(id, origin)
    expect(provider.read(id)).toMatchObject({ seq: 2, nodes: [], edges: [] })
    provider.redo(id, origin)
    expect(provider.read(id)).toMatchObject({ seq: 3, nodes: [{ data: { text: 'Description' } }] })
  })
})
