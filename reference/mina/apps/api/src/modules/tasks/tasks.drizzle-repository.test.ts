import { describe, expect, test } from 'bun:test'

import { getTaskExecutionBinding } from './execution-binding'
import { reconcileTaskOutputResources, taskFromRow } from './tasks.drizzle-repository'

describe('taskFromRow', () => {
  test('maps persisted actual usage amount into the task cost', () => {
    const timestamp = new Date('2026-06-18T00:00:00.000Z')
    const task = taskFromRow({
      accountId: 'account_test',
      actualCost: '2.000000',
      actualUsageAmount: '2.000000',
      billingHoldId: 'billing_hold_test',
      quotaCharge: null,
      credentialSource: 'system',
      credentialVersionId: null,
      platformChannelId: null,
      reviewSpace: null, executionAuthorization: null, quotaRefundedAt: null,
      completedAt: timestamp,
      config: {
        kind: 'image_generation',
        media: {
          inputImages: [],
          referenceAudios: [],
          referenceImages: [],
          referenceVideos: [],
        },
        model: 'dev-image',
        params: {},
        prompt: 'Generate an image',
        provider: 'dev',
      },
      createdAt: timestamp,
      errorCode: null,
      errorDebugMessage: null,
      errorMessage: null,
      errorMessageKey: null,
      errorParams: null,
      estimatedCost: '3.000000',
      estimatedUsageAmount: '3.000000',
      expiresAt: null,
      externalTaskId: null,
      id: 'task_test',
      idempotencyKey: null,
      kind: 'image_generation',
      lastPolledAt: null,
      mode: 'sync',
      model: 'dev-image',
      nextRetryAt: null,
      leaseToken: null,
      leaseExpiresAt: null,
      output: null,
      provider: 'dev',
      providerMetadata: null,
      providerStatus: null,
      retryCount: 0,
      startedAt: timestamp,
      status: 'succeeded',
      submittedAt: null,
      updatedAt: timestamp,
      usageMetric: 'image',
    })

    expect(task.cost).toMatchObject({
      actualCost: 2,
      actualUsageAmount: 2,
      billingHoldId: 'billing_hold_test',
      estimatedCost: 3,
      usage: {
        amount: 3,
        metric: 'image',
      },
    })
  })
  test('reads a quota charge in either timestamp form and never fails on a bad one', () => {
    const timestamp = new Date('2026-06-18T00:00:00.000Z')
    const row = (quotaCharge: unknown): Parameters<typeof taskFromRow>[0] => ({
        accountId: 'account_test',
        actualCost: '2.000000',
        actualUsageAmount: '2.000000',
        billingHoldId: 'billing_hold_test',
        quotaCharge: quotaCharge as never,
        credentialSource: 'system',
        credentialVersionId: null,
        platformChannelId: null,
        reviewSpace: null, executionAuthorization: null, quotaRefundedAt: null,
        completedAt: timestamp,
        config: {
          kind: 'image_generation',
          media: {
            inputImages: [],
            referenceAudios: [],
            referenceImages: [],
            referenceVideos: [],
          },
          model: 'dev-image',
          params: {},
          prompt: 'Generate an image',
          provider: 'dev',
        },
        createdAt: timestamp,
        errorCode: null,
        errorDebugMessage: null,
        errorMessage: null,
        errorMessageKey: null,
        errorParams: null,
        estimatedCost: '3.000000',
        estimatedUsageAmount: '3.000000',
        expiresAt: null,
        externalTaskId: null,
        id: 'task_test',
        idempotencyKey: null,
        kind: 'image_generation',
        lastPolledAt: null,
        mode: 'sync',
        model: 'dev-image',
        nextRetryAt: null,
        leaseToken: null,
        leaseExpiresAt: null,
        output: null,
        provider: 'dev',
        providerMetadata: null,
        providerStatus: null,
        retryCount: 0,
        startedAt: timestamp,
        status: 'succeeded',
        submittedAt: null,
        updatedAt: timestamp,
        usageMetric: 'image',
      })
    // `+00:00` is what rows written before the format fix hold.
    expect(taskFromRow(row({ bucket: 'window', windowStartedAt: '2026-10-06T09:23:12.123456+00:00' })).cost.quota)
      .toEqual({ bucket: 'window', windowStartedAt: '2026-10-06T09:23:12.123456+00:00' })
    expect(taskFromRow(row({ bucket: 'window', windowStartedAt: '2026-10-06T09:23:12.123456Z' })).cost.quota)
      .toEqual({ bucket: 'window', windowStartedAt: '2026-10-06T09:23:12.123456Z' })
    expect(taskFromRow(row({ bucket: 'window', windowStartedAt: 'not a time' })).cost.quota).toBeUndefined()
  })
})

describe('reconcileTaskOutputResources', () => {
  test('reuses an already-persisted stable output resource on completion retry', () => {
    const timestamp = new Date('2026-06-18T00:00:00.000Z')
    const base = taskFromRow({
      accountId: 'account_test',
      actualCost: null,
      actualUsageAmount: null,
      billingHoldId: null,
      quotaCharge: null,
      credentialSource: 'system',
      credentialVersionId: null,
      platformChannelId: null,
      reviewSpace: null, executionAuthorization: null, quotaRefundedAt: null,
      completedAt: null,
      config: {
        kind: 'image_generation',
        media: { inputImages: [], referenceAudios: [], referenceImages: [], referenceVideos: [] },
        model: 'dev-image',
        params: {},
        prompt: 'Generate an image',
        provider: 'dev',
      },
      createdAt: timestamp,
      errorCode: null,
      errorDebugMessage: null,
      errorMessage: null,
      errorMessageKey: null,
      errorParams: null,
      estimatedCost: '1.000000',
      estimatedUsageAmount: '1.000000',
      expiresAt: null,
      externalTaskId: null,
      id: 'task_test',
      idempotencyKey: null,
      kind: 'image_generation',
      lastPolledAt: null,
      mode: 'sync',
      model: 'dev-image',
      nextRetryAt: null,
      leaseToken: null,
      leaseExpiresAt: null,
      output: null,
      provider: 'dev',
      providerMetadata: null,
      providerStatus: null,
      retryCount: 0,
      startedAt: timestamp,
      status: 'running',
      submittedAt: null,
      updatedAt: timestamp,
      usageMetric: 'image',
    })
    const completed = reconcileTaskOutputResources({
      ...base,
      status: 'succeeded',
      output: {
        resources: [{
          id: 'task_test:image:0',
          index: 0,
          kind: 'image',
          mediaObjectId: 'media_retry',
          role: 'generated_image',
          url: 's3://bucket/retry.jpg',
        }],
        variables: {},
      },
    }, [{
      accountId: 'account_test',
      direction: 'output',
      id: 'task_test:image:0',
      kind: 'image',
      mediaObjectId: 'media_original',
      outputIndex: 0,
      role: 'generated_image',
      taskId: 'task_test',
      url: 's3://bucket/original.jpg',
    }])

    expect(completed.output?.resources[0]).toMatchObject({
      mediaObjectId: 'media_original',
      url: 's3://bucket/original.jpg',
    })
    expect(completed.output?.variables.imageUrls).toEqual(['s3://bucket/original.jpg'])
  })

  test('carries the pinned credential version through completion', () => {
    // Losing it leaves a BYOK task claiming a user credential it cannot name, which the
    // tasks_credential_binding_check rejects -- the write fails only after the provider was paid.
    const timestamp = new Date('2026-06-18T00:00:00.000Z')
    const byokTask = taskFromRow({
      accountId: 'account_test',
      actualCost: null,
      actualUsageAmount: null,
      billingHoldId: null,
      quotaCharge: null,
      credentialSource: 'user',
      credentialVersionId: 'ai_credential_version_test',
      platformChannelId: null,
      reviewSpace: null, executionAuthorization: null, quotaRefundedAt: null,
      completedAt: null,
      config: {
        kind: 'image_generation',
        media: { inputImages: [], referenceAudios: [], referenceImages: [], referenceVideos: [] },
        model: 'dev-image',
        params: {},
        prompt: 'Generate an image',
        provider: 'dev',
      },
      createdAt: timestamp,
      errorCode: null,
      errorDebugMessage: null,
      errorMessage: null,
      errorMessageKey: null,
      errorParams: null,
      estimatedCost: '1.000000',
      estimatedUsageAmount: '1.000000',
      expiresAt: null,
      externalTaskId: null,
      id: 'task_byok',
      idempotencyKey: null,
      kind: 'image_generation',
      lastPolledAt: null,
      mode: 'sync',
      model: 'dev-image',
      nextRetryAt: null,
      leaseToken: null,
      leaseExpiresAt: null,
      output: null,
      provider: 'dev',
      providerMetadata: null,
      providerStatus: null,
      retryCount: 0,
      startedAt: timestamp,
      status: 'running',
      submittedAt: null,
      updatedAt: timestamp,
      usageMetric: 'image',
    })

    const completed = reconcileTaskOutputResources({
      ...byokTask,
      status: 'succeeded',
      output: {
        resources: [{
          id: 'task_byok:image:0',
          index: 0,
          kind: 'image',
          mediaObjectId: 'media_byok',
          role: 'generated_image',
          url: 's3://bucket/byok.jpg',
        }],
        variables: {},
      },
    }, [{
      accountId: 'account_test',
      direction: 'output',
      id: 'task_byok:image:0',
      kind: 'image',
      mediaObjectId: 'media_byok',
      outputIndex: 0,
      role: 'generated_image',
      taskId: 'task_byok',
      url: 's3://bucket/byok.jpg',
    }])

    expect(getTaskExecutionBinding(completed)).toEqual({
      source: 'user',
      credentialVersionId: 'ai_credential_version_test',
    })
  })
})
