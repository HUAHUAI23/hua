import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { NodeExecutionOutput, Task } from '@mina/contracts/modules/tasks'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { sql as statement } from 'drizzle-orm'
import { DrizzleQuotaRepository } from '../../growth/quota.drizzle-repository'
import { taskIdForCreateInput } from '../../tasks/task-identity'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import type { MinaDbClient } from '../../../db/client'
import { normalizePostgresUrl } from '../../../db/database-url'
import { createSchemaTables } from '../../../test/db/create-schema-tables'
import { DrizzleTaskRepository } from '../../tasks/tasks.drizzle-repository'
import { DrizzleWorkflowDefinitionRepository } from './drizzle-workflow-definition.repository'
import { DrizzleWorkflowNodeTaskRepository } from './drizzle-workflow-node-task.repository'
import { DrizzleWorkflowRunNodeStateRepository } from './drizzle-workflow-run-node-state.repository'
import { DrizzleWorkflowRunRepository } from './drizzle-workflow-run.repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL

type SqlClient = ReturnType<typeof postgres>

const quoteIdentifier = (value: string): string => `"${value.replaceAll('"', '""')}"`

const scopedDatabaseUrl = (schemaName: string): string => {
  const url = new URL(normalizePostgresUrl(databaseUrl!))
  url.searchParams.set('search_path', schemaName)
  return url.toString()
}

const createScopedSqlClient = async (schemaName: string): Promise<SqlClient> => {
  const sql = postgres(scopedDatabaseUrl(schemaName), { max: 1, prepare: false })
  await sql.unsafe(`SET search_path TO ${quoteIdentifier(schemaName)}`)
  return sql
}

const createDb = (schemaName: string): MinaDbClient =>
  drizzle({ connection: { url: scopedDatabaseUrl(schemaName), prepare: false } }) as MinaDbClient

const createTestSchema = async (sql: SqlClient): Promise<void> => {
  await createSchemaTables(sql, ['users', 'accounts', 'billing_holds', 'tasks', 'task_resources', 'workflows',
    'workflow_runs', 'workflow_run_nodes', 'workflow_run_edges', 'workflow_run_node_states',
    'workflow_run_node_dependencies', 'workflow_run_node_tasks', 'workflow_yjs_snapshots', 'workflow_yjs_updates', 'account_quota_usage'])
}

const seedAccount = async (sql: SqlClient): Promise<void> => {
  await sql`
    INSERT INTO "users" ("id", "email", "display_name", "role")
    VALUES ('user_drizzle_workflow_test', 'drizzle-workflow-test@mina.local', 'Workflow Repo Test', 'admin')
  `
  await sql`
    INSERT INTO "accounts" ("id", "owner_user_id", "name", "storage_root_prefix")
    VALUES ('account_drizzle_workflow_test', 'user_drizzle_workflow_test', 'Workflow Repo Test', 'test/workflow-repo')
  `
}

const resetRows = async (sql: SqlClient): Promise<void> => {
  await sql.unsafe(`TRUNCATE TABLE
    "workflow_run_node_tasks",
    "account_quota_usage", "workflow_yjs_updates", "workflow_yjs_snapshots",
    "workflow_run_node_dependencies",
    "workflow_run_node_states",
    "workflow_run_edges",
    "workflow_run_nodes",
    "workflow_runs",
    "workflows",
    "task_resources",
    "tasks",
    "billing_holds",
    "accounts",
    "users"
    RESTART IDENTITY CASCADE`)
}

const imageNode = (id: string): WorkflowCanvasNode => ({
  id,
  type: 'image_generation',
  position: { x: 0, y: 0 },
  data: {
    nodeType: 'image_generation',
    title: id,
    config: {},
  },
})

const taskInput = (id: string, idempotencyKey?: string): Task => {
  const timestamp = new Date().toISOString()
  return {
    id,
    ...(idempotencyKey ? { idempotencyKey } : {}),
    accountId: 'account_drizzle_workflow_test',
    kind: 'image_generation',
    mode: 'sync',
    provider: 'dev',
    model: 'dev-image',
    status: 'queued',
    config: {
      kind: 'image_generation',
      provider: 'dev',
      model: 'dev-image',
      prompt: 'generate',
      params: {},
      media: {
        inputImages: [],
        referenceImages: [],
        referenceAudios: [],
        referenceVideos: [],
      },
    },
    cost: {
      estimatedCost: 0,
      usage: { metric: 'image', amount: 1 },
    },
    retryCount: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  }
}

const output: NodeExecutionOutput = {
  resources: [
    {
      id: 'resource_a',
      kind: 'image',
      role: 'generated_image',
      index: 0,
      url: 'https://cdn.test/a.png',
    },
  ],
  variables: {
    imageUrls: ['https://cdn.test/a.png'],
  },
}

if (!databaseUrl) {
  test.skip('Drizzle workflow repository concurrency tests require MINA_POSTGRES_TEST_DATABASE_URL', () => {})
} else {
  describe('Drizzle workflow repositories concurrency', () => {
    const schemaName = `mina_workflow_repo_${process.pid}_${Date.now()}`

    let sql: SqlClient
    let db: MinaDbClient
    let definitions: DrizzleWorkflowDefinitionRepository
    let runs: DrizzleWorkflowRunRepository
    let nodeStates: DrizzleWorkflowRunNodeStateRepository
    let tasks: DrizzleTaskRepository

    const createRun = async (input: {
      dependencies?: Array<{ dependsOnNodeId: string; nodeId: string }>
      executableNodeIds?: string[]
      idempotencyKey?: string
      inputDigests?: Record<string, string>
      nodes?: WorkflowCanvasNode[]
      runId: string
      workflowId?: string
    }) => {
      const nodes = input.nodes ?? [imageNode('node_a')]
      const workflowId = input.workflowId ?? `workflow_${input.runId}`
      const timestamp = new Date().toISOString()
      if (!input.workflowId) await definitions.create({
          id: workflowId,
          accountId: 'account_drizzle_workflow_test',
          name: input.runId,
          version: 1,
          timestamp,
        })
      return runs.createRunWithSnapshot({
        dependencies: (input.dependencies ?? []).map((dependency) => ({
          ...dependency,
          workflowRunId: input.runId,
        })),
        executableNodeIds: input.executableNodeIds ?? [nodes[0]!.id],
        ...(input.inputDigests ? { inputDigests: input.inputDigests } : {}),
        run: {
          id: input.runId,
          workflowId,
          accountId: 'account_drizzle_workflow_test',
          workflowVersion: 1,
          runMode: 'isolated_node',
          selectedNodeId: nodes[0]!.id,
          ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
          status: 'running',
          createdAt: timestamp,
          updatedAt: timestamp,
          startedAt: timestamp,
        },
        snapshotEdges: [],
        snapshotNodes: nodes,
      })
    }

    const createWorkerRunRepository = async (): Promise<{
      repository: DrizzleWorkflowRunRepository
      sql: SqlClient
    }> => {
      const workerSql = await createScopedSqlClient(schemaName)
      return {
        repository: new DrizzleWorkflowRunRepository(createDb(schemaName)),
        sql: workerSql,
      }
    }

    beforeAll(async () => {
      sql = await createScopedSqlClient(schemaName)
      await sql.unsafe(`CREATE SCHEMA ${quoteIdentifier(schemaName)}`)
      await sql.unsafe(`SET search_path TO ${quoteIdentifier(schemaName)}`)
      await createTestSchema(sql)
      db = createDb(schemaName)
      definitions = new DrizzleWorkflowDefinitionRepository(db)
      runs = new DrizzleWorkflowRunRepository(db)
      nodeStates = new DrizzleWorkflowRunNodeStateRepository(db)
      tasks = new DrizzleTaskRepository(db)
    })

    beforeEach(async () => {
      await resetRows(sql)
      await seedAccount(sql)
    })

    afterAll(async () => {
      if (sql) {
        await sql.unsafe(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schemaName)} CASCADE`)
        await sql.end()
      }
    })

    test('A17: concurrent BYOK creation charges once and failed task refunds once, preserving other units', async () => {
      const accountId = 'account_drizzle_workflow_test'
      const started = new Date().toISOString()
      await sql`insert into account_quota_usage (account_id, window_started_at, window_ends_at, images_used)
        values (${accountId}, ${started}::timestamptz, now() + interval '1 hour', 2)`
      const attempts = await Promise.all(Array.from({ length: 6 }, () =>
        tasks.create(taskInput('task_byok', 'same-request'), [], async tx => {
          await tx.execute(statement`update account_quota_usage set images_used = images_used + 1 where account_id=${accountId}`)
          return { bucket: 'window', windowStartedAt: started }
        })))
      expect(attempts.filter(r => r.created)).toHaveLength(1)
      const used = async () => (await sql`select images_used from account_quota_usage where account_id=${accountId}`)[0]?.images_used
      expect(await used()).toBe(3)
      const quotas = new DrizzleQuotaRepository(db)
      await quotas.refundOnce(accountId, 'image', 'task_byok')
      expect(await used()).toBe(3)
      await sql`update tasks set status='failed' where id='task_byok'`
      await Promise.all(Array.from({ length: 5 }, () => quotas.refundOnce(accountId, 'image', 'task_byok')))
      expect(await used()).toBe(2)
      await expect(tasks.create(taskInput('task_abort', 'abort'), [], async () => { throw new Error('quota fault') })).rejects.toThrow('quota fault')
      expect(await tasks.findByIdempotencyKey(accountId, 'abort')).toBeUndefined()
    })

    test('A08/A15/A17: a prepared run and its receipt are durable, account-scoped and gated by Yjs version', async () => {
      const workflowId = 'wf_restricted', accountId = 'account_drizzle_workflow_test', runId = 'restricted'
      const at = new Date().toISOString()
      await definitions.create({ id: workflowId, accountId, name: 'test', version: 1, timestamp: at })
      await sql`insert into workflow_yjs_snapshots(workflow_id,state_vector,snapshot_bin,version)
        values(${workflowId}, ''::bytea, ''::bytea, 1)`
      const insert = () => db.transaction(tx => runs.insertPrepared({
        dependencies: [], snapshotNodes: [imageNode('a')], snapshotEdges: [], executableNodeIds: ['a'],
        run: { id: runId, workflowId, accountId, workflowVersion: 1, runMode: 'isolated_node', selectedNodeId: 'a',
          idempotencyKey: 'admission_key', status: 'running', createdAt: at, updatedAt: at, startedAt: at,
          executionConstraints: { version: 1, semanticHash: 'hash', nodes: { a: {
            billingMode: 'platform_credit', usageHash: 'usage', credits: 10, realPersonMode: false, provider: 'dev', model: 'dev-image', metric: 'image', usage: 1,
          } } } },
      }, tx))
      await sql`insert into workflow_yjs_updates(id,workflow_id,update_bin) values('x',${workflowId},''::bytea)`
      await expect(insert()).rejects.toMatchObject({ code: 'WORKFLOW_VERSION_CONFLICT' })
      await sql`delete from workflow_yjs_updates`
      expect(await insert()).toBe(runId)
      expect(await insert()).toBe(runId)
      expect(await runs.costReceipt(accountId, workflowId, runId)).toBeUndefined()
      const key = `workflow_run:${runId}:node:a`, taskId = taskIdForCreateInput(accountId, key)
      await sql`insert into billing_holds(id,account_id,operation_key,source_type,source_id,status,original_amount,currency,reason,description)
        values('hold',${accountId},'op','task',${taskId},'held',10,'credit','task_generation','test')`
      const task = taskInput(taskId, key)
      task.cost.billingHoldId = 'hold'
      task.cost.estimatedCost = 10
      await tasks.create(task, [])
      await sql`update workflow_runs set status='succeeded' where id=${runId}`
      await sql`update tasks set status='succeeded' where id=${taskId}`
      await sql`update workflow_run_node_states set task_id=${taskId},status='succeeded' where workflow_run_id=${runId}`
      expect(await runs.costReceipt(accountId, workflowId, runId)).toBeUndefined()
      await sql`update billing_holds set status='captured', captured_amount=6.125001 where id='hold'`
      expect(await runs.costReceipt(accountId, workflowId, runId)).toMatchObject({ spent: 6.125001 })
      expect(await runs.costReceipt('wrong', workflowId, runId)).toBeUndefined()
    })

    test('two concurrent claimRunningRuns calls do not claim the same run', async () => {
      await createRun({ runId: 'run_claim_once' })
      const workerA = await createWorkerRunRepository()
      const workerB = await createWorkerRunRepository()

      try {
        const [claimedA, claimedB] = await Promise.all([
          workerA.repository.claimRunningRuns({ instanceId: 'worker_a', leaseSeconds: 30, limit: 1 }),
          workerB.repository.claimRunningRuns({ instanceId: 'worker_b', leaseSeconds: 30, limit: 1 }),
        ])
        const ids = [...claimedA, ...claimedB].map((run) => run.id)

        expect(ids).toContain('run_claim_once')
        expect(ids).toHaveLength(1)
      } finally {
        await workerA.sql.end()
        await workerB.sql.end()
      }
    })

    test('non-expired leases are not reclaimed and expired leases are reclaimed', async () => {
      await createRun({ runId: 'run_lease' })
      const firstClaim = await runs.claimRunningRuns({ instanceId: 'worker_a', leaseSeconds: 30, limit: 1 })

      expect(firstClaim.map((run) => run.id)).toEqual(['run_lease'])
      await expect(runs.claimRunningRuns({ instanceId: 'worker_b', leaseSeconds: 30, limit: 1 })).resolves.toEqual([])

      await sql`UPDATE "workflow_runs" SET "lease_until" = now() - interval '1 second' WHERE "id" = 'run_lease'`
      const reclaimed = await runs.claimRunningRuns({ instanceId: 'worker_b', leaseSeconds: 30, limit: 1 })

      expect(reclaimed.map((run) => run.id)).toEqual(['run_lease'])
      expect(reclaimed[0]?.leaseToken).not.toBe(firstClaim[0]?.leaseToken)
    })

    test('ready-node selection waits for predecessor success', async () => {
      await createRun({
        runId: 'run_ready_nodes',
        nodes: [imageNode('node_a'), imageNode('node_b')],
        executableNodeIds: ['node_a', 'node_b'],
        dependencies: [{ nodeId: 'node_b', dependsOnNodeId: 'node_a' }],
      })

      expect((await nodeStates.listRunnableNodes({ workflowRunId: 'run_ready_nodes', limit: 10 })).map((item) => item.node.id)).toEqual([
        'node_a',
      ])

      const task = (await tasks.create(taskInput('task_node_a'), [])).task
      expect(
        await nodeStates.markNodeRunning({
          workflowRunId: 'run_ready_nodes',
          nodeId: 'node_a',
          taskId: task.id,
          startedAt: new Date().toISOString(),
        }),
      ).toBe(true)
      expect(
        await nodeStates.markNodeSucceeded({
          workflowRunId: 'run_ready_nodes',
          nodeId: 'node_a',
          taskId: task.id,
          output,
          completedAt: new Date().toISOString(),
        }),
      ).toBe(true)

      expect((await nodeStates.listRunnableNodes({ workflowRunId: 'run_ready_nodes', limit: 10 })).map((item) => item.node.id)).toEqual([
        'node_b',
      ])
    })

    test('conditional node running update fails once a node is no longer pending', async () => {
      await createRun({ runId: 'run_conditional_node' })
      const task = (await tasks.create(taskInput('task_conditional_node'), [])).task

      expect(
        await nodeStates.markNodeRunning({
          workflowRunId: 'run_conditional_node',
          nodeId: 'node_a',
          taskId: task.id,
          startedAt: new Date().toISOString(),
        }),
      ).toBe(true)
      expect(
        await nodeStates.markNodeRunning({
          workflowRunId: 'run_conditional_node',
          nodeId: 'node_a',
          taskId: 'task_not_inserted',
          startedAt: new Date().toISOString(),
        }),
      ).toBe(false)
    })

    test('failed conditional node updates do not touch the parent run', async () => {
      await createRun({ runId: 'run_failed_conditional_touch' })
      const task = (await tasks.create(taskInput('task_touch_node'), [])).task
      const startedAt = '2026-01-01T00:00:00.000Z'
      const failedAttemptAt = '2026-01-01T00:10:00.000Z'

      expect(
        await nodeStates.markNodeRunning({
          workflowRunId: 'run_failed_conditional_touch',
          nodeId: 'node_a',
          taskId: task.id,
          startedAt,
        }),
      ).toBe(true)
      const beforeFailedUpdate = await runs.findRunById('run_failed_conditional_touch')

      expect(
        await nodeStates.markNodeRunning({
          workflowRunId: 'run_failed_conditional_touch',
          nodeId: 'node_a',
          taskId: 'task_not_inserted',
          startedAt: failedAttemptAt,
        }),
      ).toBe(false)
      const afterFailedUpdate = await runs.findRunById('run_failed_conditional_touch')

      expect(beforeFailedUpdate?.updatedAt).toBe(startedAt)
      expect(afterFailedUpdate?.updatedAt).toBe(startedAt)
    })

    test('duplicate task idempotency keys return the existing task', async () => {
      const key = 'workflow_run:run_task_idempotency:node:node_a'
      const workerASql = await createScopedSqlClient(schemaName)
      const workerBSql = await createScopedSqlClient(schemaName)

      try {
        const workerA = new DrizzleTaskRepository(createDb(schemaName))
        const workerB = new DrizzleTaskRepository(createDb(schemaName))
        const [first, second] = await Promise.all([
          workerA.create(taskInput('task_idempotency_a', key), []),
          workerB.create(taskInput('task_idempotency_b', key), []),
        ])
        const rows = await sql<{ count: number }[]>`
          SELECT count(*)::int AS count FROM "tasks" WHERE "idempotency_key" = ${key}
        `

        expect(first.task.id).toBe(second.task.id)
        expect(Number(rows[0]?.count)).toBe(1)
      } finally {
        await workerASql.end()
        await workerBSql.end()
      }
    })

    test('run receipt prefixes use literal characters and stop at the call boundary', async () => {
      const workflowId = 'workflow_receipt_prefix'
      await definitions.create({ id: workflowId, accountId: 'account_drizzle_workflow_test', name: workflowId, version: 1, timestamp: new Date().toISOString() })
      const receipts: Array<[string, string]> = [
        ['run_call_1', 'session:call-1:node:node_a'],
        ['run_call_10', 'session:call-10:node:node_a'],
        ['run_wildcard', 'session:call%_x:node:node_a'],
        ['run_wildcard_other', 'session:callZZx:node:node_a'],
      ]
      for (const [runId, idempotencyKey] of receipts) await createRun({ runId, workflowId, idempotencyKey })

      expect((await runs.findRunsByIdempotencyPrefix('account_drizzle_workflow_test', workflowId, 'session:call-1')).map(run => run.id))
        .toEqual(['run_call_1'])
      expect((await runs.findRunsByIdempotencyPrefix('account_drizzle_workflow_test', workflowId, 'session:call%_x')).map(run => run.id))
        .toEqual(['run_wildcard'])
    })

    test('a node still to finish in another running run of the workflow is active (design 38)', async () => {
      const workflowId = 'workflow_active_node_state'
      await definitions.create({ id: workflowId, accountId: 'account_drizzle_workflow_test', name: workflowId, version: 1, timestamp: new Date().toISOString() })
      await createRun({ runId: 'run_active_source', workflowId })
      await createRun({ runId: 'run_active_consumer', workflowId })
      const active = (exceptWorkflowRunId: string) => nodeStates.hasActiveNodeState({ workflowId, nodeId: 'node_a', exceptWorkflowRunId })
      expect(await active('run_active_consumer')).toBe(true)
      expect(await nodeStates.hasActiveNodeState({ workflowId, nodeId: 'node_other', exceptWorkflowRunId: 'run_active_consumer' })).toBe(false)
      await runs.cancelRun('run_active_source', new Date().toISOString())
      expect(await active('run_active_consumer')).toBe(false)
      expect(await active('run_active_source')).toBe(true)
    })

    test('concurrent node starts create one task and one node-task link', async () => {
      await createRun({ runId: 'run_concurrent_node_start' })
      const key = 'workflow_run:run_concurrent_node_start:node:node_a'
      const workflowId = 'workflow_run_concurrent_node_start'

      const startNode = async (suffix: string) => {
        const scopedSql = await createScopedSqlClient(schemaName)
        const scopedDb = createDb(schemaName)
        try {
          const scopedStates = new DrizzleWorkflowRunNodeStateRepository(scopedDb)
          const scopedTasks = new DrizzleTaskRepository(scopedDb)
          const scopedLinks = new DrizzleWorkflowNodeTaskRepository(scopedDb)
          const canStart = await scopedStates.tryMarkNodeStarting({
            workflowRunId: 'run_concurrent_node_start',
            nodeId: 'node_a',
          })
          if (!canStart) {
            return false
          }
          const task = (await scopedTasks.create(taskInput(`task_concurrent_${suffix}`, key), [])).task
          await scopedLinks.linkNodeTask({
            nodeId: 'node_a',
            taskId: task.id,
            workflowId,
            workflowRunId: 'run_concurrent_node_start',
          })
          return scopedStates.markNodeRunning({
            workflowRunId: 'run_concurrent_node_start',
            nodeId: 'node_a',
            taskId: task.id,
            startedAt: new Date().toISOString(),
          })
        } finally {
          await scopedSql.end()
        }
      }

      const results = await Promise.all([startNode('a'), startNode('b')])
      const taskRows = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM "tasks" WHERE "idempotency_key" = ${key}
      `
      const linkRows = await sql<{ count: number }[]>`
        SELECT count(*)::int AS count FROM "workflow_run_node_tasks"
        WHERE "workflow_run_id" = 'run_concurrent_node_start' AND "node_id" = 'node_a'
      `
      const run = await runs.findRunById('run_concurrent_node_start')

      expect(results.filter(Boolean)).toHaveLength(1)
      expect(Number(taskRows[0]?.count)).toBe(1)
      expect(Number(linkRows[0]?.count)).toBe(1)
      expect(run?.nodeStates.node_a?.status).toBe('running')
    })

    test('the digest a run recorded for a node is read back with its task', async () => {
      await createRun({ runId: 'run_digest', inputDigests: { node_a: 'digest_a' } })
      const links = new DrizzleWorkflowNodeTaskRepository(db)
      const task = (await tasks.create(taskInput('task_digest'), [])).task
      await links.linkNodeTask({ nodeId: 'node_a', taskId: task.id, workflowId: 'workflow_run_digest', workflowRunId: 'run_digest' })
      expect(await nodeStates.markNodeRunning({ workflowRunId: 'run_digest', nodeId: 'node_a', taskId: task.id, startedAt: new Date().toISOString() })).toBe(true)

      expect((await runs.findRunById('run_digest'))?.nodeStates.node_a).toMatchObject({ inputDigest: 'digest_a', status: 'running' })
      expect((await nodeStates.listRunningNodes({ workflowRunId: 'run_digest' }))[0]?.state.inputDigest).toBe('digest_a')
      expect(await links.listLatestNodeTasks('workflow_run_digest')).toEqual([expect.objectContaining({ inputDigest: 'digest_a', latestTaskId: task.id })])
      expect((await links.listTaskRuntimeLinks([task.id]))[0]?.inputDigest).toBe('digest_a')
      expect((await links.findTaskRuntimeLink(task.id))?.inputDigest).toBe('digest_a')
      expect((await links.listNodeTaskLinks({ limit: 5, nodeId: 'node_a', workflowId: 'workflow_run_digest' })).items[0]?.inputDigest).toBe('digest_a')
    })

    test('a node whose latest task failed reads its latest success alongside (design 37)', async () => {
      await createRun({ runId: 'run_success_a' })
      await createRun({ runId: 'run_success_b', workflowId: 'workflow_run_success_a' })
      const links = new DrizzleWorkflowNodeTaskRepository(db)
      const ok = (await tasks.create(taskInput('task_success_ok'), [])).task
      await links.linkNodeTask({ nodeId: 'node_a', taskId: ok.id, workflowId: 'workflow_run_success_a', workflowRunId: 'run_success_a' })
      await new Promise(resolve => setTimeout(resolve, 5))
      const failed = (await tasks.create(taskInput('task_success_failed'), [])).task
      await links.linkNodeTask({ nodeId: 'node_a', taskId: failed.id, workflowId: 'workflow_run_success_a', workflowRunId: 'run_success_b' })
      await sql`UPDATE "tasks" SET "status" = 'succeeded' WHERE "id" = ${ok.id}`
      await sql`UPDATE "tasks" SET "status" = 'failed' WHERE "id" = ${failed.id}`
      expect(await links.listLatestNodeTasks('workflow_run_success_a')).toEqual([expect.objectContaining({ latestTaskId: failed.id, status: 'failed', latestSucceededTaskId: ok.id })])
      await sql`UPDATE "tasks" SET "status" = 'succeeded' WHERE "id" = ${failed.id}`
      expect((await links.listLatestNodeTasks('workflow_run_success_a'))[0]).not.toHaveProperty('latestSucceededTaskId')
    })

    test('updating one node state does not overwrite another node state', async () => {
      await createRun({
        runId: 'run_row_level_states',
        nodes: [imageNode('node_a'), imageNode('node_b')],
        executableNodeIds: ['node_a', 'node_b'],
      })
      const taskA = (await tasks.create(taskInput('task_row_level_a'), [])).task
      const taskB = (await tasks.create(taskInput('task_row_level_b'), [])).task

      expect(
        await nodeStates.markNodeRunning({
          workflowRunId: 'run_row_level_states',
          nodeId: 'node_a',
          taskId: taskA.id,
          startedAt: new Date().toISOString(),
        }),
      ).toBe(true)
      expect(
        await nodeStates.markNodeRunning({
          workflowRunId: 'run_row_level_states',
          nodeId: 'node_b',
          taskId: taskB.id,
          startedAt: new Date().toISOString(),
        }),
      ).toBe(true)
      expect(
        await nodeStates.markNodeSucceeded({
          workflowRunId: 'run_row_level_states',
          nodeId: 'node_a',
          taskId: taskA.id,
          output,
          completedAt: new Date().toISOString(),
        }),
      ).toBe(true)

      const run = await runs.findRunById('run_row_level_states')
      expect(run?.nodeStates.node_a?.status).toBe('succeeded')
      expect(run?.nodeStates.node_b?.status).toBe('running')
      expect(run?.nodeStates.node_b?.taskId).toBe(taskB.id)
    })
  })
}
