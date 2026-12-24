import { createHash } from 'node:crypto'
import { ReadableStream } from 'node:stream/web'
import { Context } from '@deepseek-ai/cordis'
import { ModelKeySchema } from '@hua/contracts'
import { Config as MediaConfig, MEDIA_MIGRATIONS } from '@hua/media-store'
import type { ProviderPoll, ProviderStart, ProviderTask } from '@hua/provider-callers'
import { createTestEnvironment } from '@hua/test-support'
import { newGenTaskId, uuidv7 } from '@hua/ids'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'
import { Store } from '../../../media/media-store/src/store.ts'
import * as tasks from '../src/index.ts'
import {
  deriveCloudTaskDisplayPhase,
  FakeCloudTaskRecovery,
  type CloudTaskBinding,
  type TaskCaller,
} from '../src/index.ts'
import { binding as byokConnection, origin, routeResolver, validate } from './fixture.ts'

const sampleProviderTask: ProviderTask = {
  model: ModelKeySchema.parse('image/openai/gpt-image-1'),
  config: { prompt: 'ocean' },
  media: [],
  mode: 'async',
  pricingInput: { images: 1 },
}

const pinnedAccount: CloudTaskBinding = {
  accountId: 'account-1',
  environment: 'https://api.hua.example.test',
}

describe('cloud task cancellation, SHA-256 verification and restart recovery contract', () => {
  it('settles poll.status === cancelled as cancelled (not failed) and verifies output sha256 on download', async () => {
    const env = await createTestEnvironment()
    const ctx = new Context()
    try {
      env.database.registerMigrations('media', MEDIA_MIGRATIONS)
      const store = new Store(env.database, env.home, MediaConfig({}))
      env.database.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
      env.database.registerBackupTable({ table: 'media_refs', entityType: 'media_ref' })
      const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } }).png().toBuffer()
      const validSha256 = createHash('sha256').update(bytes).digest('hex')
      vi.spyOn(store, 'importUrl').mockImplementation((_url, options) => {
        return store.importStream(new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } }), options)
      })

      let mode: 'cancel' | 'bad_sha' | 'good_sha' = 'cancel'
      const poll = vi.fn(async (): Promise<ProviderPoll> => {
        if (mode === 'cancel') return { status: 'cancelled', providerTaskId: 'gw-task-1' }
        return {
          status: 'succeeded',
          providerTaskId: 'gw-task-1',
          outputs: [{
            url: 'https://download.hua.example.test/out.png',
            slot: 'cover',
            bytes: bytes.byteLength,
            mimeType: 'image/png',
            sha256: mode === 'bad_sha' ? '0'.repeat(64) : validSha256,
          }],
        }
      })

      ctx.provide('huaDb', env.database)
      ctx.provide('mediaStore', store)
      ctx.provide('jobs', {})
      ctx.provide('connections', {
        select: () => byokConnection,
        list: () => [byokConnection],
        selector: { reportSuccess: () => {}, reportFailure: () => {}, release: () => {} },
      })
      ctx.provide('generationRouteResolver', routeResolver)
      ctx.provide('generation', {
        validate,
        estimate: () => ({ currency: 'CNY', amount: 10, metrics: { images: 1 } }),
        submit: async (): Promise<ProviderStart> => ({ status: 'running', providerTaskId: 'gw-task-1', retryAfterMs: 1 }),
        callers: { resolve: () => ({ poll }) },
      })
      await ctx.plugin(tasks, { pollBackoffMs: [5] })

      const cancelledTask = ctx.genTasks.create({
        draft: { model: ModelKeySchema.parse('image/openai/gpt-image-1'), params: { prompt: 'a' } },
        origin,
        source: 'byok',
        idempotencyKey: 'cancel-via-poll',
      })
      await vi.waitFor(() => { expect(ctx.genTasks.get(cancelledTask.id)?.status).toBe('cancelled') })
      expect(ctx.genTasks.get(cancelledTask.id)?.errorCode).toBe('HUA_TASK_CANCELLED')

      mode = 'bad_sha'
      const badShaTask = ctx.genTasks.create({
        draft: { model: ModelKeySchema.parse('image/openai/gpt-image-1'), params: { prompt: 'b' } },
        origin,
        source: 'byok',
        idempotencyKey: 'bad-sha-download',
      })
      await vi.waitFor(() => { expect(ctx.genTasks.get(badShaTask.id)?.status).toBe('failed') })
      expect(ctx.genTasks.get(badShaTask.id)?.errorCode).toBe('HUA_TASK_DOWNLOAD_FAILED')
      expect(ctx.genTasks.get(badShaTask.id)?.resources).toEqual([])

      mode = 'good_sha'
      const goodShaTask = ctx.genTasks.create({
        draft: { model: ModelKeySchema.parse('image/openai/gpt-image-1'), params: { prompt: 'c' } },
        origin,
        source: 'byok',
        idempotencyKey: 'good-sha-download',
      })
      await vi.waitFor(() => { expect(ctx.genTasks.get(goodShaTask.id)?.status).toBe('succeeded') })
      expect(ctx.genTasks.get(goodShaTask.id)?.resources[0]?.slot).toBe('cover')
    } finally {
      await ctx.fiber.dispose()
      await env.cleanup()
    }
  })

  it('marks unsent crashed submissions unknown on 404 with zero POST submissions and requires confirmUnknown to retry', async () => {
    const start = vi.fn(async (): Promise<ProviderStart> => ({ status: 'running', providerTaskId: uuidv7() }))
    const queryByToken = vi.fn(async (): Promise<ProviderStart | undefined> => undefined)
    const caller: TaskCaller = { format: 'hua-cloud', key: '*', start, queryByToken }
    const recovery = new FakeCloudTaskRecovery(
      caller,
      async (taskId, submissionToken, signal, binding) => ({
        connectionId: byokConnection.id,
        source: 'cloud',
        format: 'hua-cloud',
        taskId,
        submissionToken,
        cloudAccountId: binding.accountId,
        cloudEnvironment: binding.environment,
        signal,
        transport: { request: vi.fn() },
      }),
      () => uuidv7(),
    )
    recovery.setSession({ accountId: pinnedAccount.accountId as never, environment: pinnedAccount.environment }, true)

    const taskId = newGenTaskId()
    const originalToken = uuidv7()
    await recovery.stageSubmission({
      taskId,
      binding: pinnedAccount,
      task: sampleProviderTask,
      submissionToken: originalToken,
      mode: 'crash_before_send',
    })
    expect(start).not.toHaveBeenCalled()

    // Account mismatch or offline pauses without sending queryByToken or start.
    recovery.setSession({ accountId: 'other-account' as never, environment: pinnedAccount.environment }, true)
    expect(await recovery.recover(taskId)).toEqual({ kind: 'paused', reason: 'account_mismatch' })
    expect(queryByToken).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()

    // Matching account queries by key once; 404 transitions to unknown without calling POST start.
    recovery.setSession({ accountId: pinnedAccount.accountId as never, environment: pinnedAccount.environment }, true)
    expect(await recovery.recover(taskId)).toEqual({ kind: 'unknown', errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' })
    expect(queryByToken).toHaveBeenCalledOnce()
    expect(start).not.toHaveBeenCalled()
    expect(recovery.get(taskId)).toMatchObject({
      status: 'unknown',
      submissionToken: originalToken,
      errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN',
    })
    expect(recovery.displayPhase(taskId)).toBe('unknown')

    expect(() => recovery.retryUnknown(taskId)).toThrow(expect.objectContaining({ code: 'HUA_TASK_STATE_CONFLICT' }))
    const retried = recovery.retryUnknown(taskId, { confirmUnknown: true })
    expect(retried.status).toBe('queued')
    expect(retried.submissionToken).not.toBe(originalToken)
  })

  it('recovers lost-202 cloud tasks by original token, resumes saved cancellation or keeps paid delivery when race is lost', async () => {
    const gatewayTasks = new Map<string, { id: string; status: 'running' | 'cancelled' | 'succeeded'; reconciling?: boolean }>()
    let freezes = 0
    const caller: TaskCaller = {
      format: 'hua-cloud',
      key: '*',
      async start(_task, context) {
        const token = context.submissionToken!
        const existing = gatewayTasks.get(token)
        if (existing) return { status: existing.status, providerTaskId: existing.id }
        freezes += 1
        const id = uuidv7()
        gatewayTasks.set(token, { id, status: 'running', reconciling: true })
        return { status: 'running', providerTaskId: id, reconciling: true }
      },
      async queryByToken(_task, context) {
        const found = gatewayTasks.get(context.submissionToken)
        return found
          ? {
              status: found.status,
              providerTaskId: found.id,
              ...(found.reconciling === undefined ? {} : { reconciling: found.reconciling }),
            }
          : undefined
      },
      async poll(_task, context) {
        const found = [...gatewayTasks.values()].find(entry => entry.id === context.providerTaskId)!
        return {
          status: found.status,
          providerTaskId: found.id,
          ...(found.reconciling === undefined ? {} : { reconciling: found.reconciling }),
          ...(found.status === 'succeeded' ? { outputs: [{ url: 'https://download.hua.example.test/1.png' }] } : {}),
        }
      },
      async cancel(_task, context) {
        const found = [...gatewayTasks.values()].find(entry => entry.id === context.providerTaskId)!
        if (found.status === 'succeeded') throw new Error('Delivery already succeeded')
        found.status = 'cancelled'
        found.reconciling = false
      },
    }

    const recovery = new FakeCloudTaskRecovery(
      caller,
      async (taskId, submissionToken, signal, binding) => ({
        connectionId: byokConnection.id,
        source: 'cloud',
        format: 'hua-cloud',
        taskId,
        submissionToken,
        cloudAccountId: binding.accountId,
        cloudEnvironment: binding.environment,
        signal,
        transport: { request: vi.fn() },
      }),
      () => uuidv7(),
    )
    recovery.setSession({ accountId: pinnedAccount.accountId as never, environment: pinnedAccount.environment }, true)

    // Case 1: Lost 202 + cancel requested before restart -> recovers original ID and cancels with 1 total freeze.
    const cancelTaskId = newGenTaskId()
    await recovery.stageSubmission({
      taskId: cancelTaskId,
      binding: pinnedAccount,
      task: sampleProviderTask,
      mode: 'drop_202_after_send',
    })
    expect(recovery.get(cancelTaskId)?.providerTaskId).toBeUndefined()
    await recovery.requestCancel(cancelTaskId)
    expect(deriveCloudTaskDisplayPhase({ status: 'submitting', cancelRequestedAt: 1 })).toBe('cancel_pending')
    expect(deriveCloudTaskDisplayPhase({ status: 'running', reconciling: true })).toBe('reconciling')

    const recoveredCancel = await recovery.recover(cancelTaskId)
    expect(recoveredCancel).toMatchObject({ kind: 'recovered', resumeCancel: true })
    expect(recovery.get(cancelTaskId)).toMatchObject({ status: 'cancelled', errorCode: 'HUA_TASK_CANCELLED' })
    expect(freezes).toBe(1)

    // Case 2: Cancel requested after gateway already delivered -> keeps succeeded output instead of discarding paid work.
    const raceTaskId = newGenTaskId()
    const raceStaged = await recovery.stageSubmission({
      taskId: raceTaskId,
      binding: pinnedAccount,
      task: sampleProviderTask,
      mode: 'normal',
    })
    const remoteEntry = gatewayTasks.get(raceStaged.submissionToken)!
    remoteEntry.status = 'succeeded'
    remoteEntry.reconciling = false
    const afterCancelRace = await recovery.requestCancel(raceTaskId)
    expect(afterCancelRace.status).toBe('succeeded')
    expect(afterCancelRace.outputs).toHaveLength(1)
    expect(freezes).toBe(2)
  })
})
