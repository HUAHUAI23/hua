import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { Task } from '@mina/contracts/modules/tasks'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { upgradeTaskExecution } from '../../db/upgrade-task-execution'
import { upgradeTaskProviderReceipts } from '../../db/upgrade-task-provider-receipts'
import { DrizzleTaskRepository } from './tasks.drizzle-repository'
import { getTaskExecutionBinding, TaskExecutionLostError } from './execution-binding'
import { TaskLifecycle } from './lifecycle'
import { FakeMediaObjectRepository, FakeObjectStorage, FakeTaskEventLog } from '../../test/doubles'
import { MediaObjectService } from '../media/media-object.service'
import { TaskOutputFinalizer } from './output/task-output-finalizer'
import { OutputPostProcessor } from './output/output-post-processor'
import { DeterministicVideoFrameGenerator } from './output/video-frame-generator'
import type { ProviderStartResult, TaskProvider } from './providers/provider'
import { taskResourceFromOutput } from './resources'

const lifecycleFor = (repository: DrizzleTaskRepository, provider: TaskProvider) => {
  const media = new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), {
    fetch: async () => { throw new Error('Only local synthetic media are allowed.') },
  })
  return new TaskLifecycle({
    config: { maxRunningSeconds: 60, providerErrorMaxRetries: 3, retry: { defaultIntervalSeconds: 1, maxIntervalSeconds: 10 } },
    outputFinalizer: new TaskOutputFinalizer(media),
    outputPostProcessor: new OutputPostProcessor(new DeterministicVideoFrameGenerator(media)),
    taskEventLog: new FakeTaskEventLog(), taskProvider: provider, taskRepository: repository,
  })
}
const successfulResult = { status: 'succeeded' as const, output: { resources: [], variables: { imageUrls: ['mina://saved-paid-result'] } } }
const rawImageResult: ProviderStartResult = { status: 'succeeded', actualUsage: { amount: 1, metric: 'image' },
  metadata: { providerRequestId: 'request-synthetic' }, route: { source: 'system', channelId: 'channel-synthetic' },
  output: { resources: [{ id: 'paid:image:0', index: 0, kind: 'image', role: 'generated_image',
    url: 'data:image/png;base64,aW1hZ2U=' }], variables: { imageUrls: ['data:image/png;base64,aW1hZ2U='] } } }
const storedImageOutput = { resources: [{ id: 'paid:image:0', index: 0, kind: 'image' as const, role: 'generated_image' as const,
  url: '/media/synthetic', mediaObjectId: 'media-synthetic' }], variables: { imageUrls: ['/media/synthetic'], actualCost: 3 } }

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `task_execution_${crypto.randomUUID().replaceAll('-', '')}`
const fixture = (id: string): Task => ({
  id, accountId: 'tenant-a', kind: 'image_generation', mode: 'sync', provider: 'dev', model: 'dev-image', status: 'queued',
  config: { kind: 'image_generation', provider: 'dev', model: 'dev-image', prompt: 'Synthetic fixture', params: {},
    media: { inputImages: [], referenceAudios: [], referenceImages: [], referenceVideos: [] } },
  cost: { estimatedCost: 0, usage: { amount: 1, metric: 'image' } },
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), retryCount: 0,
})

describe.skipIf(!url)('durable task execution ownership', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>
  let a: DrizzleTaskRepository, b: DrizzleTaskRepository
  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 4, onnotice: () => {} })
    await createSchemaTables(client, ['accounts', 'billing_holds', 'billing_transactions', 'tasks', 'task_resources', 'task_provider_receipts'])
    const db = drizzle({ client }) as MinaDbClient
    a = new DrizzleTaskRepository(db); b = new DrizzleTaskRepository(db)
  })
  beforeEach(async () => {
    await client`TRUNCATE task_provider_receipts, task_resources, tasks, billing_transactions, billing_holds, accounts`
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix, credit_balance)
      VALUES ('tenant-a', 'user-a', 'Synthetic tenant', 'synthetic-a', 5)`
  })
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end({ timeout: 1 }) }
  })

  const heldTask = async (id: string): Promise<Task> => {
    const task = fixture(id)
    await client`INSERT INTO billing_holds
      (id, account_id, operation_key, source_type, source_id, status, original_amount, currency, reason, description)
      VALUES (${`hold-${id}`}, 'tenant-a', ${`task-${id}`}, 'task', ${id}, 'held', 5, 'credit', 'test', 'Synthetic reservation')`
    task.cost.billingHoldId = `hold-${id}`
    task.cost.estimatedCost = 5
    await a.create(task, [])
    return a.update({ ...(await a.claimQueuedTask(id, 30))!, status: 'running' })
  }

  const financialState = async (id: string) => {
    const [hold] = await client`SELECT status, captured_amount, refunded_amount FROM billing_holds WHERE id = ${`hold-${id}`}`
    const [account] = await client`SELECT credit_balance FROM accounts WHERE id = 'tenant-a'`
    const transactions = await client`SELECT type, amount FROM billing_transactions WHERE source_id = ${id}`
    return { hold, balance: Number(account!.credit_balance), transactions }
  }

  test('additive migration preserves old tasks and can run twice', async () => {
    await a.create(fixture('old-task'), [])
    await client`ALTER TABLE tasks DROP COLUMN lease_token, DROP COLUMN lease_expires_at`
    await upgradeTaskExecution(client)
    await upgradeTaskExecution(client)
    expect((await a.findById('old-task'))?.config.prompt).toBe('Synthetic fixture')
    expect(await a.claimQueuedTask('old-task', 30)).toBeDefined()
  })

  test('simultaneous starts admit exactly one owner without changing retry time', async () => {
    await a.create(fixture('one'), [])
    const claims = await Promise.all([a.claimQueuedTask('one', 30), b.claimQueuedTask('one', 30)])
    expect(claims.filter(Boolean)).toHaveLength(1)
    expect(claims.find(Boolean)?.nextRetryAt).toBeUndefined()
    expect(JSON.stringify(claims.find(Boolean))).not.toContain('lease')
  })

  test('expired A cannot renew, release B, or overwrite cancellation', async () => {
    await a.create(fixture('one'), [])
    const first = (await a.claimQueuedTask('one', 30))!
    await client`UPDATE tasks SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = 'one'`
    expect(await a.renewLease(first, 30)).toBe(false)
    const second = (await b.claimQueuedTask('one', 30))!
    expect(getTaskExecutionBinding(first).lease?.token).not.toBe(getTaskExecutionBinding(second).lease?.token)
    await a.releaseLease(first)
    expect(await b.renewLease(second, 30)).toBe(true)
    await expect(a.update({ ...first, status: 'running' })).rejects.toBeInstanceOf(TaskExecutionLostError)
    await b.cancel('one', 'tenant-a')
    await expect(b.update({ ...second, status: 'running' })).rejects.toBeInstanceOf(TaskExecutionLostError)
    expect((await a.findById('one'))?.status).toBe('cancelled')
  })

  test('the observed state is fenced even while the token is still owned', async () => {
    await a.create(fixture('one'), [])
    const queued = (await a.claimQueuedTask('one', 30))!
    const running = await a.update({ ...queued, status: 'running' })
    await expect(a.update({ ...queued, status: 'running' })).rejects.toBeInstanceOf(TaskExecutionLostError)
    expect(await a.renewLease(running, 60)).toBe(true)
    await a.releaseLease(running)
    await expect(a.update({ ...running, status: 'failed' })).rejects.toBeInstanceOf(TaskExecutionLostError)
  })

  test('stale completion cannot commit after a new owner acquires the task', async () => {
    await a.create(fixture('one'), [])
    const running = await a.update({ ...(await a.claimQueuedTask('one', 30))!, status: 'running', mode: 'async', externalTaskId: 'fake-external' })
    await client`UPDATE tasks SET lease_expires_at = clock_timestamp() - interval '1 second' WHERE id = 'one'`
    const [current] = await b.claimRunningAsyncTasksForPolling(1, 30)
    expect(current).toBeDefined()
    await expect(a.completeWithResources({ ...running, status: 'succeeded' }, [])).rejects.toBeInstanceOf(TaskExecutionLostError)
    expect((await a.findById('one'))?.status).toBe('running')
    await b.cancel('one', 'tenant-a')
    expect((await a.completeWithResources({ ...running, status: 'succeeded' }, [])).status).toBe('cancelled')
    expect(await a.listResources('one')).toEqual([])
  })

  test('expired-task sweeps exclude an already leased task and cancellation is account scoped', async () => {
    await a.create({ ...fixture('one'), status: 'running', expiresAt: new Date(0).toISOString() }, [])
    const [first] = await a.claimExpiredRunningTasks(1, 30)
    expect(first).toBeDefined()
    expect(await b.claimExpiredRunningTasks(1, 30)).toEqual([])
    await expect(a.cancel('one', 'tenant-b')).rejects.toThrow('not found')
    expect((await a.findById('one'))?.status).toBe('running')
  })

  test('receipt migration is additive and repeatable without resubmitting legacy running rows', async () => {
    await a.create({ ...fixture('legacy'), status: 'running' }, [])
    await client`DROP TABLE task_provider_receipts`
    await upgradeTaskProviderReceipts(client)
    await upgradeTaskProviderReceipts(client)
    let calls = 0
    const provider: TaskProvider = {
      start: async () => { calls++; return successfulResult },
      poll: async () => { calls++; return successfulResult },
    }
    const [claimed] = await a.claimRunningAsyncTasksForPolling(1, 30)
    const recovered = await lifecycleFor(a, provider).pollTask(claimed!)
    expect(recovered.status).toBe('running')
    expect(recovered.error?.code).toBe('TASK_SUBMISSION_UNKNOWN')
    expect((await b.findProviderReceipt(recovered))?.state).toBe('unknown')
    expect(calls).toBe(0)
  })

  test('submission intent survives ownership changes and cannot be created by an old execution', async () => {
    await a.create(fixture('one'), [])
    const first = await a.update({ ...(await a.claimQueuedTask('one', 30))!, status: 'running' })
    const intent = await a.beginProviderSubmission(first)
    expect(intent.created).toBe(true)
    await a.releaseLease(first)
    const [second] = await b.claimRunningAsyncTasksForPolling(1, 30)
    await expect(a.beginProviderSubmission(first)).rejects.toBeInstanceOf(TaskExecutionLostError)
    const existing = await b.beginProviderSubmission(second!)
    expect(existing.created).toBe(false)
    expect(existing.receipt.submissionToken).toBe(intent.receipt.submissionToken)
  })

  test('late receipt survives cancellation without resurrecting status or allowing cross-tenant access', async () => {
    await a.create(fixture('one'), [])
    const running = await a.update({ ...(await a.claimQueuedTask('one', 30))!, status: 'running' })
    const { receipt } = await a.beginProviderSubmission(running)
    await b.cancel('one', 'tenant-a')
    await a.recordProviderResult(running, receipt.submissionToken, successfulResult)
    expect((await b.findProviderReceipt(running))?.result).toEqual(successfulResult)
    expect((await b.findById('one'))?.status).toBe('cancelled')
    expect(JSON.stringify(await b.findById('one'))).not.toContain('saved-paid-result')
    expect(JSON.stringify(await b.findById('one'))).not.toContain(receipt.submissionToken)
    expect(await b.findProviderReceipt({ ...running, accountId: 'tenant-b' })).toBeUndefined()
    await expect(b.recordProviderResult({ ...running, accountId: 'tenant-b' }, receipt.submissionToken, successfulResult))
      .rejects.toBeInstanceOf(TaskExecutionLostError)
    await expect(b.recordProviderResult(running, 'wrong-token', successfulResult)).rejects.toBeInstanceOf(TaskExecutionLostError)
    await expect(a.saveProviderOutput(running, 'finalizedOutput', successfulResult.output)).rejects.toBeInstanceOf(TaskExecutionLostError)
    await a.recordProviderResult(running, receipt.submissionToken, { status: 'submitted', externalTaskId: 'stale' })
    await a.markProviderSubmissionUnknown(running, receipt.submissionToken)
    expect((await b.findProviderReceipt(running))?.result).toEqual(successfulResult)
    expect((await b.findProviderReceipt(running))?.state).toBe('ready')
  })

  test('a fresh lifecycle recovers after PostgreSQL rejects completion without another provider call', async () => {
    let starts = 0, polls = 0
    const dataUrl = 'data:image/png;base64,aW1hZ2U='
    const paidResult: ProviderStartResult = { status: 'succeeded', output: {
      resources: [{ id: 'paid:image:0', index: 0, kind: 'image', role: 'generated_image', url: dataUrl }],
      variables: { imageUrls: [dataUrl] },
    } }
    const provider: TaskProvider = {
      start: async () => { starts++; return paidResult },
      poll: async () => { polls++; throw new Error('Saved output must bypass provider polling.') },
    }
    await a.create(fixture('one'), [])
    await client.unsafe(`CREATE FUNCTION reject_test_completion() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic completion failure'; END $$`)
    await client.unsafe(`CREATE TRIGGER reject_test_completion BEFORE UPDATE ON tasks
      FOR EACH ROW WHEN (NEW.status = 'succeeded') EXECUTE FUNCTION reject_test_completion()`)
    let running: Task
    let mediaUrl: string | undefined, mediaObjectId: string | undefined
    try {
      running = await lifecycleFor(a, provider).startTask((await a.claimQueuedTask('one', 30))!)
      expect(running.status).toBe('running')
      expect(running.error?.code).toBe('TASK_BILLING_FAILED')
      const receipt = await b.findProviderReceipt(running)
      mediaUrl = receipt?.processedOutput?.resources[0]?.url
      mediaObjectId = receipt?.processedOutput?.resources[0]?.mediaObjectId
      expect(mediaObjectId).toBeDefined()
      expect(receipt?.processedOutput?.variables.imageUrls).toEqual([mediaUrl!])
      expect(receipt?.result).toEqual(paidResult)
      // An older process could have left normalized resources alongside stale base64 variables.
      await client`UPDATE task_provider_receipts
        SET finalized_output = jsonb_set(finalized_output, '{variables,imageUrls}', ${JSON.stringify([dataUrl])}::jsonb),
            processed_output = jsonb_set(processed_output, '{variables,imageUrls}', ${JSON.stringify([dataUrl])}::jsonb)
        WHERE task_id = 'one'`
      await a.releaseLease(running)
    } finally {
      await client.unsafe('DROP TRIGGER reject_test_completion ON tasks')
      await client.unsafe('DROP FUNCTION reject_test_completion()')
    }
    await client`UPDATE tasks SET next_retry_at = NULL WHERE id = 'one'`
    const [reclaimed] = await b.claimRunningAsyncTasksForPolling(1, 30)
    const completed = await lifecycleFor(b, provider).pollTask(reclaimed!)
    expect(completed.status).toBe('succeeded')
    expect(completed.output?.variables.imageUrls).toEqual([mediaUrl!])
    expect(completed.output?.resources[0]?.mediaObjectId).toBe(mediaObjectId)
    expect(JSON.stringify(completed.output)).not.toContain('base64,')
    const repaired = await b.findProviderReceipt(completed)
    expect(repaired?.finalizedOutput).toBeUndefined()
    expect(repaired?.processedOutput).toBeUndefined()
    expect(repaired?.result).toEqual({ ...paidResult, output: completed.output! })
    expect(JSON.stringify(repaired)).not.toContain('base64,')
    // A duplicate late raw response cannot put the paid image back into a compacted receipt.
    await a.recordProviderResult(running!, repaired!.submissionToken, paidResult)
    expect(await b.findProviderReceipt(completed)).toEqual(repaired)
    expect(starts).toBe(1)
    expect(polls).toBe(0)
    expect((await a.findById('one'))?.status).toBe('succeeded')
  })

  test('successful settlement atomically replaces raw media and removes phase caches', async () => {
    const running = await heldTask('compact')
    const { receipt } = await a.beginProviderSubmission(running)
    await a.recordProviderResult(running, receipt.submissionToken, rawImageResult)
    await a.saveProviderOutput(running, 'finalizedOutput', storedImageOutput)
    await a.saveProviderOutput(running, 'processedOutput', storedImageOutput)
    const completed = await a.completeWithBillingCapture({
      task: { ...running, status: 'succeeded', output: storedImageOutput, cost: { ...running.cost, actualCost: 3 } },
      resources: storedImageOutput.resources.map(resource => taskResourceFromOutput(running.id, running.accountId, resource)),
      billing: { actualAmount: 3, holdId: 'hold-compact', description: 'Synthetic completion' },
    })
    const compacted = await b.findProviderReceipt(completed)
    expect(compacted).toEqual({ submissionToken: receipt.submissionToken, state: 'ready',
      result: { ...rawImageResult, output: completed.output! } })
    expect(JSON.stringify(compacted)).not.toContain('base64,')
    expect((await financialState('compact')).hold?.status).toBe('captured')
    expect((await b.listResources('compact')).filter(resource => resource.direction === 'output')).toHaveLength(1)
    await a.recordProviderResult(running, receipt.submissionToken, rawImageResult)
    expect(await b.findProviderReceipt(completed)).toEqual(compacted)
  })

  test('receipt compaction failure rolls back settlement, output resources and task completion', async () => {
    const running = await heldTask('compact-failure')
    const { receipt } = await a.beginProviderSubmission(running)
    await a.recordProviderResult(running, receipt.submissionToken, rawImageResult)
    await a.saveProviderOutput(running, 'finalizedOutput', storedImageOutput)
    await a.saveProviderOutput(running, 'processedOutput', storedImageOutput)
    await client.unsafe(`CREATE FUNCTION reject_receipt_compaction() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic receipt compaction failure'; END $$`)
    await client.unsafe(`CREATE TRIGGER reject_receipt_compaction BEFORE UPDATE ON task_provider_receipts
      FOR EACH ROW WHEN (OLD.finalized_output IS NOT NULL AND NEW.finalized_output IS NULL)
      EXECUTE FUNCTION reject_receipt_compaction()`)
    const complete = () => a.completeWithBillingCapture({
      task: { ...running, status: 'succeeded' as const, output: storedImageOutput, cost: { ...running.cost, actualCost: 3 } },
      resources: storedImageOutput.resources.map(resource => taskResourceFromOutput(running.id, running.accountId, resource)),
      billing: { actualAmount: 3, holdId: 'hold-compact-failure', description: 'Synthetic completion' },
    })
    try {
      const failure = await complete().catch(error => error)
      expect(failure?.cause?.message).toBe('synthetic receipt compaction failure')
      expect((await b.findById(running.id))?.status).toBe('running')
      expect(await b.listResources(running.id)).toEqual([])
      expect((await b.findProviderReceipt(running))?.result).toEqual(rawImageResult)
      expect((await b.findProviderReceipt(running))?.processedOutput).toEqual(storedImageOutput)
      const state = await financialState(running.id)
      expect(state.hold?.status).toBe('held')
      expect(state.balance).toBe(5)
      expect(state.transactions).toHaveLength(0)
      expect(await a.renewLease(running, 30)).toBe(true)
    } finally {
      await client.unsafe('DROP TRIGGER reject_receipt_compaction ON task_provider_receipts')
      await client.unsafe('DROP FUNCTION reject_receipt_compaction()')
    }
    expect((await complete()).status).toBe('succeeded')
    expect(JSON.stringify(await b.findProviderReceipt(running))).not.toContain('base64,')
    expect((await financialState(running.id)).transactions.filter(row => row.type === 'task_capture')).toHaveLength(1)
  })

  test('an unsettled hold keeps the raw receipt even when completion is called without capture', async () => {
    const running = await heldTask('unsettled')
    const { receipt } = await a.beginProviderSubmission(running)
    await a.recordProviderResult(running, receipt.submissionToken, rawImageResult)
    await a.completeWithResources({ ...running, status: 'succeeded', output: storedImageOutput }, [])
    expect((await b.findProviderReceipt(running))?.result).toEqual(rawImageResult)
    expect((await financialState(running.id)).hold?.status).toBe('held')
  })

  test('persistence rejects inline phase output and final task output before settlement', async () => {
    const running = await heldTask('inline')
    const { receipt } = await a.beginProviderSubmission(running)
    await a.recordProviderResult(running, receipt.submissionToken, rawImageResult)
    if (rawImageResult.status !== 'succeeded') throw new Error('Expected a successful provider fixture.')
    await expect(a.saveProviderOutput(running, 'finalizedOutput', rawImageResult.output)).rejects.toThrow('inline media')
    await expect(a.completeWithBillingCapture({
      task: { ...running, status: 'succeeded', output: rawImageResult.output }, resources: [],
      billing: { actualAmount: 3, holdId: 'hold-inline', description: 'Synthetic completion' },
    })).rejects.toThrow('inline media')
    expect((await b.findById(running.id))?.status).toBe('running')
    expect((await b.findProviderReceipt(running))?.result).toEqual(rawImageResult)
    expect((await financialState(running.id)).hold?.status).toBe('held')
  })

  test('concurrent repeated cancellation releases a reservation exactly once', async () => {
    await heldTask('one')
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => (i % 2 ? a : b).cancel('one', 'tenant-a')))
    expect(results.every(task => task.status === 'cancelled')).toBe(true)
    const state = await financialState('one')
    expect(state.balance).toBe(10)
    expect(state.hold?.status).toBe('released')
    expect(state.transactions).toHaveLength(1)
    expect(Number(state.transactions[0]?.amount)).toBe(5)
  })

  test.each(['cancelled', 'failed'] as const)('%s and its refund both roll back if refund persistence fails', async status => {
    const running = await heldTask('one')
    const terminate = () => status === 'cancelled' ? a.cancel('one', 'tenant-a') : a.update({ ...running, status })
    await client`ALTER TABLE billing_transactions ADD CONSTRAINT reject_test_refund CHECK (type <> 'task_refund')`
    try {
      await expect(terminate()).rejects.toThrow()
      expect((await b.findById('one'))?.status).toBe('running')
      expect(await a.renewLease(running, 30)).toBe(true)
      const state = await financialState('one')
      expect(state.hold?.status).toBe('held')
      expect(state.balance).toBe(5)
      expect(state.transactions).toHaveLength(0)
    } finally { await client`ALTER TABLE billing_transactions DROP CONSTRAINT reject_test_refund` }
    expect((await terminate()).status).toBe(status)
    expect((await financialState('one')).balance).toBe(10)
  })

  test('completion and cancellation serialize task state and hold settlement together', async () => {
    const running = await heldTask('one')
    const { receipt } = await a.beginProviderSubmission(running)
    await a.recordProviderResult(running, receipt.submissionToken, rawImageResult)
    await Promise.all([
      a.completeWithBillingCapture({ task: { ...running, status: 'succeeded', output: storedImageOutput }, resources: [],
        billing: { actualAmount: 3, description: 'Synthetic completion', holdId: 'hold-one' } }),
      b.cancel('one', 'tenant-a'),
    ])
    const final = (await a.findById('one'))!
    const state = await financialState('one')
    if (final.status === 'succeeded') {
      expect(JSON.stringify(await b.findProviderReceipt(final))).not.toContain('base64,')
      expect(state.hold?.status).toBe('captured')
      expect(Number(state.hold?.captured_amount)).toBe(3)
      expect(state.balance).toBe(7)
      expect(state.transactions.filter(row => row.type === 'task_capture')).toHaveLength(1)
      expect(state.transactions.filter(row => row.type === 'task_refund')).toHaveLength(1)
    } else {
      expect(final.status).toBe('cancelled')
      expect((await b.findProviderReceipt(final))?.result).toEqual(rawImageResult)
      expect(state.hold?.status).toBe('released')
      expect(state.balance).toBe(10)
      expect(state.transactions.map(row => row.type)).toEqual(['task_refund'])
    }
    await expect(a.update({ ...running, status: 'failed' })).rejects.toBeInstanceOf(TaskExecutionLostError)
    expect((await financialState('one')).balance).toBe(state.balance)
  })

  test('provider failure releases the hold inside the repository without a second billing call', async () => {
    const running = await heldTask('one')
    const { receipt } = await a.beginProviderSubmission(running)
    await a.recordProviderResult(running, receipt.submissionToken, { status: 'failed', code: 'SYNTHETIC', message: 'Synthetic failure' })
    const lifecycle = lifecycleFor(a, {
      start: async () => { throw new Error('No generation permitted') },
      poll: async () => { throw new Error('No provider polling permitted') },
    })
    expect((await lifecycle.pollTask(running)).status).toBe('failed')
    expect((await financialState('one')).balance).toBe(10)
    expect((await financialState('one')).transactions).toHaveLength(1)
  })
})
