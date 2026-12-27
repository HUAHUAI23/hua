import { createHash } from 'node:crypto'
import { ModelKeySchema } from '@hua/contracts'
import type { CloudBillingChangedEvent } from '@hua/entitlement'
import { FakeCloudTaskRecovery, type CloudTaskBinding } from '@hua/gen-tasks'
import { newGenTaskId, uuidv7 } from '@hua/ids'
import type { ProviderTask } from '@hua/provider-callers'
import { describe, expect, it, vi } from 'vitest'
import { CloudGatewayMediaCaller, createFakeCloudMediaSetup } from '../src/index.ts'

const apiEnvironment = 'https://api.hua.example.test'
const imageModel = ModelKeySchema.parse('image/openai/gpt-image-1')
const videoModel = ModelKeySchema.parse('video/google/veo-2')

const imageTask: ProviderTask = {
  model: imageModel,
  config: { prompt: 'misty bamboo forest' },
  media: [],
  mode: 'async',
  pricingInput: { images: 1 },
}

describe('@hua/generation-cloud caller, FakeCloudMediaGateway and crash recovery contract', () => {
  it('closes the original on an expired ticket and ignores IDs injected into model parameters', async () => {
    const setup = createFakeCloudMediaSetup({ now: () => 1_000 })
    const binding = setup.account.bind({ userId: 'user', accountId: 'account', environment: apiEnvironment })
    const connection = setup.connections.select({ kind: 'image', model: imageModel, source: 'cloud' })
    const route = await setup.routeResolver.resolve(connection, newGenTaskId(), uuidv7(), new AbortController().signal, binding)
    const cancel = vi.fn()
    const upload = vi.spyOn(setup.gateway.uploadTransport, 'request')
    const caller = new CloudGatewayMediaCaller({
      now: () => 61_000,
      prepareInput: async () => ({
        slot: '0', mime: 'image/png', bytes: '1', sha256: 'a'.repeat(64), body: new ReadableStream({ cancel }),
      }),
    })
    await expect(caller.start({
      ...imageTask, config: { ...imageTask.config, __cloudInputIds: [uuidv7()] },
      media: [{ kind: 'image', mediaObjectId: uuidv7() }],
    }, route)).rejects.toThrow('upload expired')
    expect(cancel).toHaveBeenCalledOnce()
    expect(upload).not.toHaveBeenCalled()
    expect(setup.gateway.freezes).toHaveLength(0)
  })

  it('uploads inputs without freezing credits, enforces idempotent submit / KEY_CONFLICT and handles 202 cancel vs delivery race', async () => {
    const inputBytes = new TextEncoder().encode('fake-png-reference-bytes')
    const inputSha256 = createHash('sha256').update(inputBytes).digest('hex')
    const billingEvents: CloudBillingChangedEvent[] = []
    const preparedSlots: { token: string; ids: readonly string[] }[] = []

    const setup = createFakeCloudMediaSetup({
      cancelPollIntervalMs: 5,
      onBillingChanged: event => { billingEvents.push(event) },
      onInputsPrepared: (token, ids) => { preparedSlots.push({ token, ids }) },
      prepareInput: async (_media, index) => ({
        slot: `ref_${index}`,
        mime: 'image/png',
        bytes: String(inputBytes.byteLength),
        sha256: inputSha256,
        body: inputBytes,
      }),
    })

    const binding = setup.account.bind({ userId: 'user-1', accountId: 'account-1', environment: apiEnvironment })
    const pinned: CloudTaskBinding = { accountId: String(binding.accountId), environment: binding.environment }
    const connection = setup.connections.select({ kind: 'video', model: videoModel, source: 'cloud' })
    const signal = new AbortController().signal

    const videoTaskWithInput: ProviderTask = {
      model: videoModel,
      config: { prompt: 'camera pans slowly' },
      media: [{ mediaObjectId: uuidv7(), kind: 'image', role: 'first_frame' }],
      mode: 'async',
      pricingInput: { durationSeconds: 5 },
    }

    const token1 = uuidv7()
    const taskId1 = newGenTaskId()
    const route1 = await setup.routeResolver.resolve(connection, taskId1, token1, signal, pinned)

    const started = await setup.caller.start(videoTaskWithInput, {
      ...route1,
      submissionToken: token1,
    })
    expect(started.status).toBe('running')
    expect(started.providerTaskId).toBeTruthy()
    expect(preparedSlots).toHaveLength(1)
    expect(preparedSlots[0]?.ids).toHaveLength(1)
    expect(setup.gateway.freezes).toHaveLength(1)

    // Same key + same pre-persisted input IDs replays the original task without a second credit freeze.
    const replay = { ...route1, submissionToken: token1, cloudInputs: { inputIds: preparedSlots[0]!.ids } }
    const replayed = await setup.caller.start(videoTaskWithInput, replay)
    expect(replayed.providerTaskId).toBe(started.providerTaskId)
    expect(setup.gateway.freezes).toHaveLength(1)

    expect(setup.gateway.providerSubmissions).toEqual([started.providerTaskId])

    // Same key + different parameters rejects with 409 HUA_GW_KEY_CONFLICT.
    await expect(setup.caller.start({
      ...videoTaskWithInput,
      config: { ...videoTaskWithInput.config, prompt: 'different prompt' },
    }, replay)).rejects.toMatchObject({ statusCode: 409, providerCode: 'HUA_GW_KEY_CONFLICT' })

    const wrongKey = uuidv7()
    const unrelated = await route1.transport.request(`${setup.gatewayBaseUrl}/v1/media/tasks/by-key/${token1}`)
    await expect(setup.caller.queryByToken(videoTaskWithInput, {
      ...route1, submissionToken: wrongKey, transport: { request: async () => unrelated },
    })).rejects.toMatchObject({ providerCode: 'HUA_GW_OUTCOME_UNKNOWN' })

    const beforeMismatch = billingEvents.length
    for (const method of ['poll', 'cancel'] as const) {
      const other = await route1.transport.request(`${setup.gatewayBaseUrl}/v1/media/tasks/by-key/${token1}`)
      await expect(setup.caller[method](videoTaskWithInput, {
        ...route1, providerTaskId: uuidv7(), transport: { request: async () => other },
      })).rejects.toMatchObject({ providerCode: 'HUA_GW_OUTCOME_UNKNOWN' })
    }
    expect(billingEvents).toHaveLength(beforeMismatch)

    for (const phase of ['held', 'submitting', 'running', 'transferring', 'reconciling'] as const) {
      setup.gateway.setInFlightStatus(started.providerTaskId!, phase)
      const response = await route1.transport.request(`${setup.gatewayBaseUrl}/v1/media/tasks/${started.providerTaskId}`)
      response.headers.set('Retry-After', '7')
      expect(await setup.caller.poll(videoTaskWithInput, {
        ...route1, providerTaskId: started.providerTaskId!, transport: { request: async () => response },
      })).toEqual({
        status: 'running', providerTaskId: started.providerTaskId, reconciling: phase === 'reconciling', retryAfterMs: 7000,
      })
    }

    // A failed confirmation GET after 202 must not restart the cancellation POST.
    const methods: string[] = []
    await setup.caller.cancel(videoTaskWithInput, {
      ...route1,
      providerTaskId: started.providerTaskId!,
      transport: {
        async request(input, init) {
          methods.push(init?.method ?? 'GET')
          if (methods.length === 2) {
            expect(setup.gateway.isCancelRequested(started.providerTaskId!)).toBe(true)
            setup.gateway.settleCancelled(started.providerTaskId!)
            return new Response(null, { status: 503 })
          }
          return route1.transport.request(input, init)
        },
      },
    })
    expect(methods).toEqual(['POST', 'GET', 'GET'])

    const cancelledPoll = await setup.caller.poll(videoTaskWithInput, {
      ...route1,
      providerTaskId: started.providerTaskId!,
    })
    expect(cancelledPoll.status).toBe('cancelled')

    // Delivery winning the 202 cancel race rejects cancel() so TSK retains and imports the paid output.
    const token2 = uuidv7()
    const route2 = await setup.routeResolver.resolve(
      setup.connections.select({ kind: 'image', model: imageModel, source: 'cloud' }),
      newGenTaskId(),
      token2,
      signal,
      pinned,
    )
    const started2 = await setup.caller.start(imageTask, { ...route2, submissionToken: token2 })
    const raceCancel = setup.caller.cancel(imageTask, { ...route2, providerTaskId: started2.providerTaskId! })
    await new Promise(resolve => { setTimeout(resolve, 10) })
    setup.gateway.settleSucceeded(started2.providerTaskId!, { bytes: 2048, sha256: 'b'.repeat(64) })
    await expect(raceCancel).rejects.toMatchObject({ statusCode: 409 })
    const delivered = await setup.caller.poll(imageTask, { ...route2, providerTaskId: started2.providerTaskId! })
    expect(delivered).toMatchObject({
      status: 'succeeded',
      outputs: [{ bytes: 2048, mimeType: 'image/png', sha256: 'b'.repeat(64) }],
    })
    expect(billingEvents.length).toBeGreaterThan(0)
  })

  it('verifies unsent-404 -> unknown (0 freezes) and lost-202 -> queryByToken recovery (1 freeze) end-to-end through restricted routes', async () => {
    const setup = createFakeCloudMediaSetup({ cancelPollIntervalMs: 5 })
    setup.gateway.autoConfirmCancel = true
    const bindingA = setup.account.bind({ userId: 'user-a', accountId: 'account-a', environment: apiEnvironment })
    const pinnedA: CloudTaskBinding = { accountId: String(bindingA.accountId), environment: bindingA.environment }
    const connection = setup.connections.select({ kind: 'image', model: imageModel, source: 'cloud' })

    const recovery = new FakeCloudTaskRecovery(
      setup.caller,
      (taskId, submissionToken, signal, pinned) => setup.routeResolver.resolve(connection, taskId, submissionToken, signal, pinned),
      () => uuidv7(),
    )
    recovery.setSession({ accountId: bindingA.accountId, environment: bindingA.environment }, true)

    // Scenario A (CLD-CLIENT §10 请求未送达): token persisted, crash before POST -> 404 -> unknown, 0 freezes.
    const unsentTaskId = newGenTaskId()
    await recovery.stageSubmission({
      taskId: unsentTaskId,
      binding: pinnedA,
      task: imageTask,
      mode: 'crash_before_send',
    })
    expect(await recovery.recover(unsentTaskId)).toEqual({
      kind: 'unknown',
      errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN',
    })
    expect(recovery.get(unsentTaskId)?.status).toBe('unknown')
    expect(setup.gateway.freezes).toHaveLength(0)

    // Scenario B (CLD-CLIENT §10 已受理但丢失 202): gateway accepted & froze once, 202 lost -> queryByToken recovers original ID.
    const lost202TaskId = newGenTaskId()
    const staged = await recovery.stageSubmission({
      taskId: lost202TaskId,
      binding: pinnedA,
      task: imageTask,
      mode: 'drop_202_after_send',
    })
    expect(setup.gateway.freezes).toHaveLength(1)
    const gatewayTaskId = setup.gateway.freezes[0]!.taskId

    // Another account querying the same client_task_id gets 404; task recovery pauses on account mismatch with 0 requests.
    const bindingB = setup.account.bind({ userId: 'user-b', accountId: 'account-b', environment: apiEnvironment })
    recovery.setSession({ accountId: bindingB.accountId, environment: bindingB.environment }, true)
    expect(await recovery.recover(lost202TaskId)).toEqual({ kind: 'paused', reason: 'account_mismatch' })

    const routeB = await setup.routeResolver.resolve(
      connection,
      newGenTaskId(),
      staged.submissionToken,
      new AbortController().signal,
      { accountId: String(bindingB.accountId), environment: bindingB.environment },
    )
    expect(await setup.caller.queryByToken(imageTask, {
      ...routeB,
      submissionToken: staged.submissionToken,
    })).toBeUndefined()

    // Signing back into original account-a recovers the original gateway ID and delivers with still 1 total freeze.
    const reboundA = setup.account.bind({ userId: 'user-a', accountId: 'account-a', environment: apiEnvironment })
    recovery.setSession({ accountId: reboundA.accountId, environment: reboundA.environment }, true)
    const recovered = await recovery.recover(lost202TaskId)
    expect(recovered).toMatchObject({ kind: 'recovered', providerTaskId: gatewayTaskId })

    setup.gateway.settleSucceeded(gatewayTaskId, { bytes: 512, sha256: 'c'.repeat(64) })
    const polled = await recovery.pollOnce(lost202TaskId)
    expect(polled.status).toBe('succeeded')
    expect(recovery.get(lost202TaskId)?.status).toBe('succeeded')
    expect(setup.gateway.freezes).toHaveLength(1)

    // Scenario C: Lost 202 with saved cancel intent recovers original ID and cancels with 1 freeze.
    const cancelLost202Id = newGenTaskId()
    await recovery.stageSubmission({
      taskId: cancelLost202Id,
      binding: pinnedA,
      task: imageTask,
      mode: 'drop_202_after_send',
    })
    await recovery.requestCancel(cancelLost202Id)
    await recovery.recover(cancelLost202Id)
    expect(recovery.get(cancelLost202Id)).toMatchObject({
      status: 'cancelled',
      errorCode: 'HUA_TASK_CANCELLED',
    })
    expect(setup.gateway.freezes).toHaveLength(2)
  })
})
