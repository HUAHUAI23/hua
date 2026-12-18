import { CanvasError } from '@hua/canvas'
import { PlanGraphSchema } from '@hua/contracts'
import { uuidv7 } from '@hua/ids'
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

describe('CanvasService.insertPlan (Yjs Host)', () => {
  insertPlanContract(projectId => {
    const database = openTestDatabase()
    databases.push(database)
    database.database.registerMigrations('canvas', CANVAS_MIGRATIONS)
    const provider = new CanvasYjsProviderService(database.database, config)
    providers.push(provider)
    const id = provider.create({ title: 'Plan', ...(projectId ? { projectId } : {}) }).id
    return {
      canvas: provider,
      id,
      origins: provider.planOrigins,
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

  it('restores stable plan mappings after the Host provider restarts', () => {
    const database = openTestDatabase()
    databases.push(database)
    database.database.registerMigrations('canvas', CANVAS_MIGRATIONS)
    const firstProvider = new CanvasYjsProviderService(database.database, config)
    providers.push(firstProvider)
    const id = firstProvider.create({ title: 'Restore plan' }).id
    const graph = PlanGraphSchema.parse({
      items: [{
        identity: { kind: 'shot', documentId: uuidv7(), shotId: 'shot-1' },
        inputFingerprint: 'f'.repeat(64),
        nodes: [{ key: 'text-1', nodeType: 'text', title: 'Shot', text: 'Description' }],
        edges: [], report: { adjustments: [], blockedRefs: [], issues: [] },
      }],
    })
    const input = () => ({ scope: { kind: 'canvas' as const, id }, canvasId: id, expectedFingerprint: firstProvider.fingerprint(id), graph })
    const first = firstProvider.insertPlan(id, input(), { author: 'plan', planRunId: 'run-1' })
    const nodeId = first.items[0]?.nodes[0]?.nodeId
    if (!nodeId) throw new Error('Missing plan node')
    firstProvider.dispose()

    const restored = new CanvasYjsProviderService(database.database, config)
    providers.push(restored)
    const replay = restored.insertPlan(id, { ...input(), expectedFingerprint: restored.fingerprint(id) }, { author: 'plan', planRunId: 'run-2' })
    expect(replay.seq).toBe(first.seq)
    expect(replay.items[0]?.nodes[0]).toMatchObject({ nodeId, action: 'skipped', skipReason: 'unchanged' })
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
