import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import type { Task } from '@mina/contracts/modules/tasks'

import {
  FakeBillingRepository,
  FakeTaskRepository,
  FakeWorkflowNodeTaskRepository,
  FakeWorkflowRunRepository,
} from '../../test/doubles'
import { BillingService } from './billing.service'

afterEach(() => {
  setSystemTime()
})

const createService = (options: { trace?: boolean } = {}) => {
  const repository = new FakeBillingRepository({ account: 100 })
  const taskRepository = new FakeTaskRepository()
  const runs = new FakeWorkflowRunRepository()
  const nodeTasks = new FakeWorkflowNodeTaskRepository(runs, taskRepository)
  const service = new BillingService(repository, {
    getStorageOverview: async () => ({
      planName: 'Free',
      quotaBytes: 1024,
      usedBytes: 256,
    }),
  }, options.trace ? { taskRepository, workflowNodeTasks: nodeTasks } : {})
  return { nodeTasks, repository, runs, service, taskRepository }
}

const taskFixture = (patch: Partial<Task> = {}): Task => ({
  accountId: 'account',
  config: {
    kind: 'image_generation',
    media: { inputImages: [], referenceAudios: [], referenceImages: [], referenceVideos: [] },
    model: 'doubao-seedream-5-0-260128',
    params: { count: 2, size: '2048x2048' },
    prompt: 'Generate a clean product image.',
    provider: 'volcengine',
  },
  cost: {
    estimatedCost: 2,
    usage: { amount: 2, metric: 'image' },
  },
  createdAt: '2026-06-18T00:00:00.000Z',
  id: 'task_image',
  kind: 'image_generation',
  mode: 'sync',
  model: 'doubao-seedream-5-0-260128',
  provider: 'volcengine',
  retryCount: 0,
  status: 'succeeded',
  updatedAt: '2026-06-18T00:01:00.000Z',
  ...patch,
})

describe('BillingService', () => {
  test('reserves credits and captures actual image usage with a refund', async () => {
    const { repository, service } = createService()

    const hold = await service.reserveCredits({
      accountId: 'account',
      amount: 3,
      billingMetric: 'image',
      description: 'Image generation hold',
      metadata: {
        billingMetric: 'image',
        model: 'doubao-seedream-5-0-260128',
        provider: 'volcengine',
        taskKind: 'image_generation',
      },
      model: 'doubao-seedream-5-0-260128',
      operationKey: 'task:seedream',
      provider: 'volcengine',
      reason: 'task_generation',
      sourceId: 'task_seedream',
      sourceType: 'task',
      taskKind: 'image_generation',
    })
    const settled = await service.captureHold({
      actualAmount: 2,
      billingMetric: 'image',
      description: 'Image generation charge',
      holdId: hold.id,
      model: 'doubao-seedream-5-0-260128',
      provider: 'volcengine',
      taskKind: 'image_generation',
    })
    const duplicateSettled = await service.captureHold({
      actualAmount: 2,
      billingMetric: 'image',
      description: 'Image generation charge',
      holdId: hold.id,
      model: 'doubao-seedream-5-0-260128',
      provider: 'volcengine',
      taskKind: 'image_generation',
    })

    expect(settled.captured.amount).toBe(0)
    expect(settled.captured.balanceAfter).toBe(97)
    expect(settled.refund?.amount).toBe(1)
    expect(settled.refund?.balanceAfter).toBe(98)
    expect(duplicateSettled.captured.id).toBe(settled.captured.id)
    expect(duplicateSettled.refund?.id).toBe(settled.refund?.id)
    expect((await repository.getAccountSnapshot('account'))?.creditBalance).toBe(98)
    const filtered = await service.listTransactions({
      accountId: 'account',
      billingMetric: 'image',
      includeInternalSettlements: true,
      limit: 10,
      model: 'doubao-seedream-5-0-260128',
      provider: 'volcengine',
      taskKind: 'image_generation',
    })
    expect(filtered.items.map((transaction) => transaction.type).toSorted()).toEqual([
      'task_capture',
      'task_hold',
      'task_refund',
    ])
    expect(filtered.items.every((transaction) => transaction.provider === 'volcengine')).toBe(true)
  })

  test('hides zero amount task capture settlements from the default transaction list', async () => {
    const { service } = createService()

    const hold = await service.reserveCredits({
      accountId: 'account',
      amount: 10,
      billingMetric: 'duration_second',
      description: 'Video generation hold',
      metadata: {
        billingMetric: 'duration_second',
        model: 'dev-video',
        provider: 'dev',
        taskKind: 'video_generation',
      },
      model: 'dev-video',
      operationKey: 'task:video',
      provider: 'dev',
      reason: 'task_generation',
      sourceId: 'task_video',
      sourceType: 'task',
      taskKind: 'video_generation',
    })

    await service.captureHold({
      actualAmount: 10,
      billingMetric: 'duration_second',
      description: 'Video generation charge',
      holdId: hold.id,
      model: 'dev-video',
      provider: 'dev',
      taskKind: 'video_generation',
    })

    const visible = await service.listTransactions({ accountId: 'account', limit: 10 })
    const internal = await service.listTransactions({
      accountId: 'account',
      includeInternalSettlements: true,
      limit: 10,
    })
    const explicitCaptures = await service.listTransactions({
      accountId: 'account',
      limit: 10,
      type: 'task_capture',
    })

    expect(visible.items.map((transaction) => transaction.type)).toEqual(['task_hold'])
    expect(internal.items.map((transaction) => transaction.type).toSorted()).toEqual(['task_capture', 'task_hold'])
    expect(explicitCaptures.items.map((transaction) => transaction.type)).toEqual(['task_capture'])
    expect(explicitCaptures.items[0]?.amount).toBe(0)
  })

  test('releases the full hold on task failure once', async () => {
    const { repository, service } = createService()
    const hold = await service.reserveCredits({
      accountId: 'account',
      amount: 20,
      billingMetric: 'duration_second',
      description: 'Video generation hold',
      metadata: {
        billingMetric: 'duration_second',
        model: 'doubao-seedance-2-0-260128',
        provider: 'volcengine',
        taskKind: 'video_generation',
      },
      model: 'doubao-seedance-2-0-260128',
      operationKey: 'task:seedance',
      provider: 'volcengine',
      reason: 'task_generation',
      sourceId: 'task_seedance',
      sourceType: 'task',
      taskKind: 'video_generation',
    })

    await service.releaseHold({
      description: 'Task failure refund.',
      holdId: hold.id,
      reason: 'provider_failed',
    })
    await service.releaseHold({
      description: 'Task failure refund.',
      holdId: hold.id,
      reason: 'provider_failed',
    })

    expect((await repository.getAccountSnapshot('account'))?.creditBalance).toBe(100)
    const refunds = await service.listTransactions({
      accountId: 'account',
      limit: 10,
      type: 'task_refund',
    })
    expect(refunds.items).toHaveLength(1)
    expect(refunds.items[0]?.amount).toBe(20)
  })

  test('scopes reserve hold operation keys to the billing account', async () => {
    const { repository, service } = createService()
    repository.seedBalance('other-account', 100)

    const first = await service.reserveCredits({
      accountId: 'account',
      amount: 3,
      billingMetric: 'image',
      description: 'Image generation hold',
      model: 'dev-image',
      operationKey: 'shared-task-operation',
      provider: 'dev',
      reason: 'task_generation',
      sourceId: 'task_account',
      sourceType: 'task',
      taskKind: 'image_generation',
    })
    const second = await service.reserveCredits({
      accountId: 'other-account',
      amount: 4,
      billingMetric: 'image',
      description: 'Image generation hold',
      model: 'dev-image',
      operationKey: 'shared-task-operation',
      provider: 'dev',
      reason: 'task_generation',
      sourceId: 'task_other',
      sourceType: 'task',
      taskKind: 'image_generation',
    })

    expect(second.id).not.toBe(first.id)
    expect(second.accountId).toBe('other-account')
    expect((await repository.getAccountSnapshot('account'))?.creditBalance).toBe(97)
    expect((await repository.getAccountSnapshot('other-account'))?.creditBalance).toBe(96)
  })

  test('deduplicates direct usage charges by idempotency key', async () => {
    const { repository, service } = createService()

    const first = await service.chargeUsage({
      accountId: 'account',
      amount: 4,
      billingMetric: 'token',
      description: 'AI assistant token usage',
      idempotencyKey: 'ai_call:call_1:charge',
      model: 'gpt-test',
      provider: 'mina-ai',
      sourceId: 'call_1',
      sourceType: 'ai_call',
      taskKind: 'ai_chat',
    })
    const second = await service.chargeUsage({
      accountId: 'account',
      amount: 4,
      billingMetric: 'token',
      description: 'AI assistant token usage',
      idempotencyKey: 'ai_call:call_1:charge',
      model: 'gpt-test',
      provider: 'mina-ai',
      sourceId: 'call_1',
      sourceType: 'ai_call',
      taskKind: 'ai_chat',
    })

    expect(second.id).toBe(first.id)
    expect((await repository.getAccountSnapshot('account'))?.creditBalance).toBe(96)
  })

  test('filters AI token usage by source type, transaction type, metric, provider, and model', async () => {
    const { repository, service } = createService()
    repository.seedTransaction({
      accountId: 'account',
      amount: -4,
      balanceAfter: 96,
      billingMetric: 'token',
      createdAt: '2026-06-18T00:00:03.000Z',
      currency: 'credit',
      description: 'AI assistant token usage',
      id: 'billing_txn_ai_match',
      idempotencyKey: 'ai_match:charge',
      model: 'gpt-test',
      provider: 'mina-ai',
      sourceId: 'ai_match',
      sourceType: 'ai_call',
      status: 'succeeded',
      taskKind: 'ai_chat',
      type: 'ai_usage',
    })
    repository.seedTransaction({
      accountId: 'account',
      amount: -3,
      balanceAfter: 93,
      billingMetric: 'image',
      createdAt: '2026-06-18T00:00:02.000Z',
      currency: 'credit',
      description: 'Image generation hold',
      id: 'billing_txn_task_image',
      idempotencyKey: 'task_image:hold',
      model: 'gpt-test',
      provider: 'mina-ai',
      sourceId: 'task_image',
      sourceType: 'task',
      status: 'succeeded',
      taskKind: 'image_generation',
      type: 'task_hold',
    })
    repository.seedTransaction({
      accountId: 'account',
      amount: -2,
      balanceAfter: 91,
      billingMetric: 'token',
      createdAt: '2026-06-18T00:00:01.000Z',
      currency: 'credit',
      description: 'Other AI assistant token usage',
      id: 'billing_txn_ai_other_model',
      idempotencyKey: 'ai_other_model:charge',
      model: 'other-model',
      provider: 'mina-ai',
      sourceId: 'ai_other_model',
      sourceType: 'ai_call',
      status: 'succeeded',
      taskKind: 'ai_chat',
      type: 'ai_usage',
    })

    const filtered = await service.listTransactions({
      accountId: 'account',
      billingMetric: 'token',
      limit: 10,
      model: 'gpt-test',
      provider: 'mina-ai',
      sourceType: 'ai_call',
      taskKind: 'ai_chat',
      type: 'ai_usage',
    })

    expect(filtered.items.map((transaction) => transaction.id)).toEqual(['billing_txn_ai_match'])
  })

  test('narrows transaction type filters with the implied source type', async () => {
    const { repository, service } = createService()
    repository.seedTransaction({
      accountId: 'account',
      amount: -4,
      balanceAfter: 96,
      billingMetric: 'token',
      createdAt: '2026-06-18T00:00:02.000Z',
      currency: 'credit',
      description: 'AI assistant token usage',
      id: 'billing_txn_ai_usage',
      idempotencyKey: 'ai_usage:charge',
      model: 'gpt-test',
      provider: 'mina-ai',
      sourceId: 'ai_usage',
      sourceType: 'ai_call',
      status: 'succeeded',
      taskKind: 'ai_chat',
      type: 'ai_usage',
    })
    repository.seedTransaction({
      accountId: 'account',
      amount: -1,
      balanceAfter: 95,
      billingMetric: 'token',
      createdAt: '2026-06-18T00:00:01.000Z',
      currency: 'credit',
      description: 'Legacy inconsistent usage row',
      id: 'billing_txn_inconsistent_usage',
      idempotencyKey: 'inconsistent:charge',
      model: 'gpt-test',
      provider: 'mina-ai',
      sourceId: 'inconsistent',
      sourceType: 'system',
      status: 'succeeded',
      taskKind: 'ai_chat',
      type: 'ai_usage',
    })

    const filtered = await service.listTransactions({
      accountId: 'account',
      limit: 10,
      type: 'ai_usage',
    })

    expect(filtered.items.map((transaction) => transaction.id)).toEqual(['billing_txn_ai_usage'])
  })

  test('filters task charges by task kind and provider without scanning metadata', async () => {
    const { repository, service } = createService()
    repository.seedTransaction({
      accountId: 'account',
      amount: -10,
      balanceAfter: 90,
      billingMetric: 'duration_second',
      createdAt: '2026-06-18T00:00:02.000Z',
      currency: 'credit',
      description: 'Video generation hold',
      id: 'billing_txn_video_volcengine',
      idempotencyKey: 'video_volcengine:hold',
      model: 'doubao-seedance-2-0-260128',
      provider: 'volcengine',
      sourceId: 'task_video',
      sourceType: 'task',
      status: 'succeeded',
      taskKind: 'video_generation',
      type: 'task_hold',
    })
    repository.seedTransaction({
      accountId: 'account',
      amount: -3,
      balanceAfter: 87,
      billingMetric: 'image',
      createdAt: '2026-06-18T00:00:01.000Z',
      currency: 'credit',
      description: 'Image generation hold',
      id: 'billing_txn_image_volcengine',
      idempotencyKey: 'image_volcengine:hold',
      model: 'doubao-seedream-5-0-260128',
      provider: 'volcengine',
      sourceId: 'task_image',
      sourceType: 'task',
      status: 'succeeded',
      taskKind: 'image_generation',
      type: 'task_hold',
    })

    const filtered = await service.listTransactions({
      accountId: 'account',
      limit: 10,
      provider: 'volcengine',
      taskKind: 'video_generation',
    })

    expect(filtered.items.map((transaction) => transaction.id)).toEqual(['billing_txn_video_volcengine'])
  })

  test('filters transactions by created date range', async () => {
    const { repository, service } = createService()
    for (const [id, createdAt] of [
      ['billing_txn_before', '2026-06-17T23:59:59.000Z'],
      ['billing_txn_inside', '2026-06-18T12:00:00.000Z'],
      ['billing_txn_after', '2026-06-19T00:00:01.000Z'],
    ] as const) {
      repository.seedTransaction({
        accountId: 'account',
        amount: -1,
        balanceAfter: 99,
        billingMetric: 'token',
        createdAt,
        currency: 'credit',
        description: 'AI assistant token usage',
        id,
        idempotencyKey: `${id}:charge`,
        model: 'gpt-test',
        provider: 'mina-ai',
        sourceId: id,
        sourceType: 'ai_call',
        status: 'succeeded',
        taskKind: 'ai_chat',
        type: 'ai_usage',
      })
    }

    const filtered = await service.listTransactions({
      accountId: 'account',
      createdFrom: '2026-06-18T00:00:00.000Z',
      createdTo: '2026-06-19T00:00:00.000Z',
      limit: 10,
    })

    expect(filtered.items.map((transaction) => transaction.id)).toEqual(['billing_txn_inside'])
  })

  test('returns daily billing trend with task refunds reducing spend', async () => {
    setSystemTime(new Date('2026-06-22T12:00:00.000Z'))
    const { repository, service } = createService()
    repository.seedTransaction({
      accountId: 'account',
      amount: -10,
      balanceAfter: 90,
      billingMetric: 'image',
      createdAt: '2026-06-20T10:00:00.000Z',
      currency: 'credit',
      description: 'Image generation hold',
      id: 'billing_txn_hold',
      idempotencyKey: 'hold',
      sourceId: 'task_image',
      sourceType: 'task',
      status: 'succeeded',
      taskKind: 'image_generation',
      type: 'task_hold',
    })
    repository.seedTransaction({
      accountId: 'account',
      amount: 3,
      balanceAfter: 93,
      billingMetric: 'image',
      createdAt: '2026-06-20T10:01:00.000Z',
      currency: 'credit',
      description: 'Image generation refund',
      id: 'billing_txn_refund',
      idempotencyKey: 'refund',
      sourceId: 'task_image',
      sourceType: 'task',
      status: 'succeeded',
      taskKind: 'image_generation',
      type: 'task_refund',
    })
    repository.seedTransaction({
      accountId: 'account',
      amount: -2,
      balanceAfter: 91,
      billingMetric: 'token',
      createdAt: '2026-06-21T11:00:00.000Z',
      currency: 'credit',
      description: 'AI usage',
      id: 'billing_txn_ai',
      idempotencyKey: 'ai',
      sourceId: 'ai_call',
      sourceType: 'ai_call',
      status: 'succeeded',
      taskKind: 'ai_chat',
      type: 'ai_usage',
    })
    repository.seedTransaction({
      accountId: 'account',
      amount: 20,
      balanceAfter: 111,
      createdAt: '2026-06-22T09:00:00.000Z',
      currency: 'credit',
      description: 'Top-up',
      id: 'billing_txn_top_up',
      idempotencyKey: 'top-up',
      sourceId: 'top_up_1',
      sourceType: 'top_up',
      status: 'succeeded',
      type: 'top_up',
    })

    const trend = await service.getTrend('account', '7d')

    expect(trend.items).toHaveLength(7)
    expect(trend.items[0]?.date).toBe('2026-06-16')
    expect(trend.items.at(-1)?.date).toBe('2026-06-22')
    expect(trend.items.find((item) => item.date === '2026-06-20')).toEqual({
      date: '2026-06-20',
      spent: 7,
      toppedUp: 0,
    })
    expect(trend.items.find((item) => item.date === '2026-06-21')?.spent).toBe(2)
    expect(trend.items.find((item) => item.date === '2026-06-22')?.toppedUp).toBe(20)
    expect(trend.summary).toEqual({ spent: 9, toppedUp: 20 })
  })

  test('returns task config and workflow trace only from the clicked transaction detail', async () => {
    const { nodeTasks, repository, runs, service, taskRepository } = createService({ trace: true })
    taskRepository.seedTask(taskFixture())
    await runs.createRunWithSnapshot({
      dependencies: [],
      executableNodeIds: ['node_image'],
      run: {
        accountId: 'account',
        createdAt: '2026-06-18T00:00:00.000Z',
        id: 'workflow_run_1',
        runMode: 'isolated_node',
        selectedNodeId: 'node_image',
        startedAt: '2026-06-18T00:00:00.000Z',
        status: 'running',
        updatedAt: '2026-06-18T00:00:00.000Z',
        workflowId: 'workflow_1',
        workflowVersion: 7,
      },
      snapshotEdges: [],
      snapshotNodes: [],
    })
    await nodeTasks.linkNodeTask({
      nodeId: 'node_image',
      taskId: 'task_image',
      workflowId: 'workflow_1',
      workflowRunId: 'workflow_run_1',
    })
    repository.seedTransaction({
      accountId: 'account',
      amount: -2,
      balanceAfter: 98,
      billingMetric: 'image',
      createdAt: '2026-06-18T00:00:02.000Z',
      currency: 'credit',
      description: 'Image generation hold',
      id: 'billing_txn_task_image',
      idempotencyKey: 'task_image:hold',
      model: 'doubao-seedream-5-0-260128',
      provider: 'volcengine',
      sourceId: 'task_image',
      sourceType: 'task',
      status: 'succeeded',
      taskKind: 'image_generation',
      type: 'task_hold',
    })

    const detail = await service.getTransactionDetail('account', 'billing_txn_task_image')

    expect(detail.task?.config.params).toEqual({ count: 2, size: '2048x2048' })
    expect(detail.workflowTrace).toEqual({
      nodeId: 'node_image',
      taskId: 'task_image',
      workflowId: 'workflow_1',
      workflowRunId: 'workflow_run_1',
      workflowVersion: 7,
    })
  })

  test('scopes direct usage charge idempotency to the billing account', async () => {
    const { repository, service } = createService()
    repository.seedBalance('other-account', 100)

    const first = await service.chargeUsage({
      accountId: 'account',
      amount: 4,
      billingMetric: 'token',
      description: 'AI assistant token usage',
      idempotencyKey: 'shared-charge-key',
      model: 'gpt-test',
      provider: 'mina-ai',
      sourceId: 'call_1',
      sourceType: 'ai_call',
      taskKind: 'ai_chat',
    })
    const second = await service.chargeUsage({
      accountId: 'other-account',
      amount: 4,
      billingMetric: 'token',
      description: 'AI assistant token usage',
      idempotencyKey: 'shared-charge-key',
      model: 'gpt-test',
      provider: 'mina-ai',
      sourceId: 'call_2',
      sourceType: 'ai_call',
      taskKind: 'ai_chat',
    })

    expect(second.id).not.toBe(first.id)
    expect(second.accountId).toBe('other-account')
    expect((await repository.getAccountSnapshot('account'))?.creditBalance).toBe(96)
    expect((await repository.getAccountSnapshot('other-account'))?.creditBalance).toBe(96)
  })

  test('paginates transactions with identical timestamps without skipping rows', async () => {
    const { repository, service } = createService()
    const createdAt = '2026-06-18T00:00:00.000Z'
    for (const id of ['billing_txn_c', 'billing_txn_b', 'billing_txn_a']) {
      repository.seedTransaction({
        accountId: 'account',
        amount: -1,
        balanceAfter: 99,
        billingMetric: 'token',
        createdAt,
        currency: 'credit',
        description: 'AI assistant token usage',
        id,
        idempotencyKey: `${id}:charge`,
        model: 'default',
        provider: 'mina-ai',
        sourceId: id,
        sourceType: 'ai_call',
        status: 'succeeded',
        taskKind: 'ai_chat',
        type: 'ai_usage',
      })
    }

    const firstPage = await service.listTransactions({ accountId: 'account', limit: 2 })
    const secondPage = await service.listTransactions({
      accountId: 'account',
      ...(firstPage.nextCursor ? { cursor: firstPage.nextCursor } : {}),
      limit: 2,
    })

    expect(firstPage.items.map((transaction) => transaction.id)).toEqual(['billing_txn_c', 'billing_txn_b'])
    expect(secondPage.items.map((transaction) => transaction.id)).toEqual(['billing_txn_a'])
  })

  test('rejects malformed transaction cursors instead of repeating the first page', async () => {
    const { service } = createService()

    await expect(service.listTransactions({ accountId: 'account', cursor: 'not-a-cursor', limit: 2 }))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED', status: 400 })
  })
})
