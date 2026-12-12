import { expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as Y from 'yjs'
import * as encoding from 'lib0/encoding'
import * as sync from 'y-protocols/sync'
import type { WorkflowSummary } from '@mina/contracts/modules/workflows'
import type { MinaDbClient } from '../db/client'
import { createSchemaTables } from '../test/db/create-schema-tables'
import { DrizzleWorkflowYjsRepository } from '../modules/workflows/collaboration/drizzle-workflow-yjs.repository'
import { WorkflowYjsRoomService } from '../modules/workflows/collaboration/workflow-yjs-room.service'
import { createWorkflowYDoc } from '../modules/workflows/collaboration/workflow-yjs-document'
import { ServerLifecycle } from './server-lifecycle'

test('shutdown commits an admitted canvas update before closing PostgreSQL and a new pool restores it', async () => {
  if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use scripts/test-offline.py.')
  const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL!
  const scope = `shutdown_${crypto.randomUUID().replaceAll('-', '')}`
  const admin = postgres(url, { max: 1, onnotice() {} })
  await admin.unsafe(`CREATE SCHEMA "${scope}"`)
  const scoped = new URL(url); scoped.searchParams.set('search_path', scope)
  const client = postgres(scoped.toString(), { max: 2, onnotice() {} })
  const restartedClient = postgres(scoped.toString(), { max: 1, onnotice() {} })
  const rooms = new WorkflowYjsRoomService(new DrizzleWorkflowYjsRepository(drizzle({ client }) as MinaDbClient))
  const restarted = new WorkflowYjsRoomService(new DrizzleWorkflowYjsRepository(drizzle({ client: restartedClient }) as MinaDbClient))
  const y = createWorkflowYDoc()
  const gate = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>()
  let closed = false
  const lifecycle = new ServerLifecycle({
    stopAccepting() {}, async drain() {}, abort() {}, closeRooms: () => rooms.close(),
    async closeDatabase(timeout) { await client.end({ timeout }); closed = true },
    report(error) { throw error },
  }, { graceMs: 2000, abortMs: 1000, databaseTimeoutSeconds: 1 })
  try {
    await createSchemaTables(client, ['workflow_yjs_snapshots', 'workflow_yjs_updates'])
    const workflow = { id: 'canvas', accountId: 'owner', name: 'Shutdown fixture', version: 1,
      createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString() } as WorkflowSummary
    await rooms.initializeWorkflow(workflow, { edges: [], nodes: [{ id: 'text', type: 'text', position: { x: 0, y: 0 },
      data: { nodeType: 'text', title: 'Text', config: { text: 'saved' } } }] })
    const repository = new DrizzleWorkflowYjsRepository(drizzle({ client }) as MinaDbClient)
    Y.applyUpdate(y.ydoc, (await repository.getSnapshot(workflow.id))!.snapshotBin)
    const vector = Y.encodeStateVector(y.ydoc)
    y.nodeFrames.set('text', { position: { x: 120, y: 340 } })
    const encoder = encoding.createEncoder(); encoding.writeVarUint(encoder, 0)
    sync.writeUpdate(encoder, Y.encodeStateAsUpdate(y.ydoc, vector))
    const connection = { readyState: 1, close() {}, send() {} }
    await rooms.connect({ connection, workflow })
    const request = lifecycle.handle(new Request('http://local/canvas/update'), async () => {
      entered.resolve(); await gate.promise
      await rooms.handleMessage({ connection, workflow, canWrite: true, message: encoding.toUint8Array(encoder) })
      return new Response('saved')
    })
    await entered.promise
    const shutdown = lifecycle.shutdown()
    expect(closed).toBe(false)
    gate.resolve()
    expect((await request).status).toBe(200)
    expect(await shutdown).toEqual({ graceful: true, drained: true, errors: [] })
    expect(closed).toBe(true)
    const result = await restarted.snapshotForWorkflow(workflow)
    expect(result.nodes[0]?.position).toEqual({ x: 120, y: 340 })
    expect((await restartedClient`SELECT count(*)::int AS count FROM workflow_yjs_updates`)[0]?.count).toBe(0)
    const afterClose = await client`SELECT 1`.then(() => undefined, error => error)
    expect(afterClose?.code).toBe('CONNECTION_ENDED')
  } finally {
    gate.resolve(); y.ydoc.destroy()
    await rooms.close().catch(() => undefined)
    await restarted.close().catch(() => undefined)
    await client.end({ timeout: 1 }); await restartedClient.end({ timeout: 1 })
    await admin.unsafe(`DROP SCHEMA "${scope}" CASCADE`); await admin.end({ timeout: 1 })
  }
}, 15_000)
