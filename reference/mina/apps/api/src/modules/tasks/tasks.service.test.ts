import { describe, expect, test } from 'bun:test'
import type { Task, TaskConfig } from '@mina/contracts/modules/tasks'
import type { AiCredentialResolver } from '../ai-credentials/credential-resolver'
import { credentialError } from '../ai-credentials/credential-errors'
import { z } from 'zod'

import {
  FakeBillingRepository,
  FakeMediaObjectRepository,
  FakeObjectStorage,
  FakePricingRepository,
  FakeTaskEventLog,
  FakeTaskRepository,
} from '../../test/doubles'
import type { SettleBillingHoldInput, SettleBillingHoldResult } from '../billing/billing.repository'
import { BillingService } from '../billing/billing.service'
import { MediaObjectService } from '../media/media-object.service'
import { RemoteMediaUnreachableError } from '../media/remote-media-fetcher'
import { PricingService } from '../pricing/pricing.service'
import { ModelRegistry } from './models/model-registry'
import { standaloneProviderRouter } from '../../test/doubles/tasks/standalone-provider-router'
import { ArkSeedance25Caller } from './api-formats/volcengine-ark/seedance-25.caller'
import { ArkSeedreamProCaller } from './api-formats/volcengine-ark/seedream-pro.caller'
import { registerTaskModels } from './models/register-models'
import { OutputPostProcessor } from './output/output-post-processor'
import { TaskOutputFinalizer } from './output/task-output-finalizer'
import { DeterministicVideoFrameGenerator, FfmpegVideoFrameGenerator, type VideoFrameGenerator } from './output/video-frame-generator'
import { MediaResolvingTaskProvider } from './providers/media-resolving-task-provider'
import { ProviderMediaUrlResolver } from './providers/provider-media-url-resolver'
import type { TaskProvider } from './providers/provider'
import type { ModelCaller } from './api-formats/model-caller'
import { ProviderRequestNotSentError } from './providers/provider'
import { getTaskExecutionBinding } from './execution-binding'
import { TasksService, type TaskExecutionOptions } from './tasks.service'
import { VolcengineSeedreamProSpec } from './models/volcengine/seedream-pro.spec'
import { VolcengineSeedance25Spec } from './models/volcengine/seedance-25.spec'

const imageConfig = (count = 1): TaskConfig => ({
  kind: 'image_generation',
  provider: 'dev',
  model: 'dev-image',
  prompt: 'image',
  media: {
    inputImages: [],
    referenceImages: [],
    referenceAudios: [],
    referenceVideos: [],
  },
  params: {
    count,
    size: '1024x1024',
  },
})

const videoConfig = (params: Record<string, unknown> = {}): TaskConfig => ({
  kind: 'video_generation',
  provider: 'dev',
  model: 'dev-video',
  prompt: 'video',
  media: {
    inputImages: [],
    referenceImages: [],
    referenceAudios: [],
    referenceVideos: [],
  },
  params: {
    durationSeconds: 2,
    outputLastFrame: false,
    resolution: '720p',
    ...params,
  },
})

const videoOutput = (taskId: string) => ({
  resources: [
    {
      id: `${taskId}:video:0`,
      kind: 'video' as const,
      role: 'generated_video' as const,
      index: 0,
      url: `mina://tasks/${taskId}/outputs/0.mp4`,
    },
  ],
  variables: {
    videoUrls: [`mina://tasks/${taskId}/outputs/0.mp4`],
  },
})

const taskRecord = (patch: Partial<Task> & Pick<Task, 'accountId' | 'config' | 'id'>): Task => {
  const createdAt = patch.createdAt ?? '2026-06-18T00:00:00.000Z'
  return {
    accountId: patch.accountId,
    config: patch.config,
    cost: patch.cost ?? {
      estimatedCost: 1,
      usage: {
        amount: 1,
        metric: patch.config.kind === 'image_generation' ? 'image' : 'duration_second',
      },
    },
    createdAt,
    id: patch.id,
    kind: patch.kind ?? patch.config.kind,
    mode: patch.mode ?? 'sync',
    model: patch.model ?? patch.config.model,
    provider: patch.provider ?? patch.config.provider,
    retryCount: patch.retryCount ?? 0,
    status: patch.status ?? 'queued',
    updatedAt: patch.updatedAt ?? createdAt,
    ...(patch.output ? { output: patch.output } : {}),
  }
}

const createService = (
  taskProvider?: TaskProvider,
  billingService?: BillingService,
  credentialResolver?: AiCredentialResolver,
  createFrameGenerator?: (mediaObjectService: MediaObjectService) => VideoFrameGenerator,
  execution?: TaskExecutionOptions,
) => {
  const taskEventLog = new FakeTaskEventLog()
  const taskRepository = new FakeTaskRepository()
  const modelRegistry = registerTaskModels(new ModelRegistry())
  const mediaObjectService = new MediaObjectService(
    new FakeMediaObjectRepository(),
    new FakeObjectStorage(),
    {
      fetch: async () => {
        throw new Error('fetcher not configured')
      },
    },
  )
  const publishedStatuses: Array<{ status: Task['status']; taskId: string }> = []
  const tasksService = new TasksService(
    taskRepository,
    new PricingService(new FakePricingRepository()),
    taskProvider ?? standaloneProviderRouter(modelRegistry),
    modelRegistry,
    new TaskOutputFinalizer(mediaObjectService),
    new OutputPostProcessor(
      createFrameGenerator?.(mediaObjectService) ?? new DeterministicVideoFrameGenerator(mediaObjectService),
    ),
    taskEventLog,
    billingService,
    undefined,
    credentialResolver,
    {
      publishTaskStatusUpdates: async (tasks) => {
        publishedStatuses.push(...tasks.map((task) => ({ status: task.status, taskId: task.id })))
      },
    },
    execution,
  )

  return { mediaObjectService, publishedStatuses, taskEventLog, taskRepository, tasksService }
}

class CaptureFailingBillingRepository extends FakeBillingRepository {
  failCapture = true
  override async settleHold(input: SettleBillingHoldInput): Promise<SettleBillingHoldResult> {
    if (input.captureTransaction && this.failCapture) {
      throw new Error('capture failed')
    }
    return super.settleHold(input)
  }
}

describe('TasksService event logging', () => {
  test('estimates 50 Seedance 2.5 references and settles MOV editing by fractional output duration', async () => {
    const billingRepository = new FakeBillingRepository({ account: 2_000 })
    const billingService = new BillingService(billingRepository, {
      getStorageOverview: async () => ({ planName: 'Test', quotaBytes: 0, usedBytes: 0 }),
    })
    const spec = new VolcengineSeedance25Spec()
    const caller = new ArkSeedance25Caller({ fallback: {
      createVideoTask: async () => ({ id: 'cgt-edit' }),
      getVideoTask: async () => ({ id: 'cgt-edit', status: 'succeeded', duration: 15.6,
        content: { video_url: 'data:video/quicktime;base64,AAAAIGZ0eXBxdCAgAAACAHF0ICA=' },
        usage: { total_tokens: 246840 },
      }),
    } })
    const { tasksService, taskRepository, mediaObjectService } = createService({
      start: (task) => caller.start(spec.parseTask(task)),
      poll: (task) => caller.poll(spec.parseTask(task)),
    }, billingService)
    const estimate = await tasksService.estimateTaskCost({
      draft: { ...spec.key, prompt: '', params: {} },
      mediaCounts: { inputImages: 0, firstFrame: 0, lastFrame: 0, referenceImages: 30, referenceVideos: 10, referenceAudios: 10 },
    })
    expect(estimate).toMatchObject({ estimatedCost: 1_500, usageAmount: 30, billingMetric: 'duration_second' })
    const created = await tasksService.createTask({
      accountId: 'account',
      config: { ...videoConfig(), ...spec.key, prompt: '将@视频1中的汽车变为蓝色', params: { omniReferenceTaskType: 'edit', outputFormat: 'mov' },
        media: { inputImages: [], referenceImages: [], referenceAudios: [], referenceVideos: [{ kind: 'video', role: 'reference_video', url: 'https://example.com/input.mov', metadata: { durationSeconds: 16 } }] },
      },
    })
    expect(created.cost.estimatedCost).toBe(1_500)
    const submitted = await tasksService.runTask(created.id)
    expect(submitted.externalTaskId).toBe('cgt-edit')
    taskRepository.seedTask({ ...submitted, nextRetryAt: undefined })
    const [completed] = await tasksService.pollAsyncTasks()
    if (!completed) throw new Error('Expected the Seedance 2.5 task to complete during polling.')
    expect(completed.status).toBe('succeeded')
    expect(completed.cost.actualCost).toBe(780)
    expect(completed.cost.actualUsageAmount).toBe(15.6)
    expect(completed.output?.resources.map((resource) => resource.role)).toEqual(['generated_video', 'first_frame', 'last_frame', 'video_cover'])
    const video = completed.output!.resources[0]!
    expect(video.url).toMatch(/^fake:\/\/.*\/original\.mov$/)
    expect(video.metadata).toMatchObject({ outputFormat: 'mov', durationSeconds: 15.6 })
    const stored = await mediaObjectService.getReadyMediaObject('account', video.mediaObjectId!)
    expect(stored.mimeType).toBe('video/quicktime')
    const outputs = (await taskRepository.listResources(created.id)).filter((resource) => resource.direction === 'output')
    expect(outputs).toHaveLength(4)
    expect((await billingRepository.getAccountSnapshot('account'))?.creditBalance).toBe(1_220)
  })

  test('settles Pro automatic layers by actual outputs and persists layer placement', async () => {
    const billingRepository = new FakeBillingRepository({ account: 2_000 })
    const billingService = new BillingService(billingRepository, {
      getStorageOverview: async () => ({ planName: 'Test', quotaBytes: 0, usedBytes: 0 }),
    })
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='
    const boundingBox = { absolute: [0, 0, 100, 100], normalized: [0, 0, 500, 500] }
    const spec = new VolcengineSeedreamProSpec()
    const caller = new ArkSeedreamProCaller({ fallback: {
      generateImages: async <T>() => ({ data: [
        { url: png, z_index: 0 },
        { url: png, z_index: 1, bounding_box: boundingBox, name: 'Subject', output_format: 'png' },
      ] as T }),
    } })
    const { tasksService, taskRepository } = createService({
      start: (task) => caller.start(spec.parseTask(task)),
      poll: async () => ({ status: 'pending' }),
    }, billingService)
    const task = await tasksService.createTask({
      accountId: 'account',
      config: {
        ...imageConfig(), ...spec.key, prompt: '', params: { layerDecomposition: true },
        media: { inputImages: [{ kind: 'image', role: 'reference_image', url: png }], referenceImages: [], referenceAudios: [], referenceVideos: [] },
      },
    })
    expect(task.cost.estimatedCost).toBe(1_700)
    expect(task.config.params.size).toBe('auto')
    const completed = await tasksService.runTask(task.id)
    expect(completed.status).toBe('succeeded')
    expect(completed.cost.actualCost).toBe(200)
    expect(completed.cost.actualUsageAmount).toBe(2)
    expect(completed.output?.resources).toHaveLength(2)
    expect(completed.output?.resources[1]?.mediaObjectId).toMatch(/^media_/)
    expect(completed.output?.resources[1]?.metadata).toMatchObject({ zIndex: 1, boundingBox, name: 'Subject' })
    const outputs = (await taskRepository.listResources(task.id)).filter((resource) => resource.direction === 'output')
    expect(outputs[1]?.metadata).toMatchObject({ zIndex: 1, boundingBox })
    expect((await billingRepository.getAccountSnapshot('account'))?.creditBalance).toBe(1_800)
  })

  test('estimates image generation cost without creating tasks or reserving credits', async () => {
    const billingRepository = new FakeBillingRepository({ account: 10 })
    const billingService = new BillingService(billingRepository, {
      getStorageOverview: async () => ({
        planName: 'Test',
        quotaBytes: 0,
        usedBytes: 0,
      }),
    })
    const { taskRepository, tasksService } = createService(undefined, billingService)

    const estimate = await tasksService.estimateTaskCost({
      draft: {
        kind: 'image_generation',
        provider: 'dev',
        model: 'dev-image',
        prompt: '',
        params: {
          count: 4,
          size: '1024x1024',
        },
      },
      mediaCounts: {
        inputImages: 0,
        firstFrame: 0,
        lastFrame: 0,
        referenceAudios: 0,
        referenceImages: 0,
        referenceVideos: 0,
      },
    })

    expect(estimate).toMatchObject({
      billingMetric: 'image',
      currency: 'credit',
      estimatedCost: 400,
      model: 'dev-image',
      provider: 'dev',
      taskKind: 'image_generation',
      usageAmount: 4,
      unitPrice: 100,
    })
    expect(taskRepository.listAllForTest()).toEqual([])
    expect((await billingRepository.getAccountSnapshot('account'))?.creditBalance).toBe(10)
  })

  test('estimates video generation cost from resolution and duration', async () => {
    const { tasksService } = createService()

    const estimate = await tasksService.estimateTaskCost({
      draft: {
        kind: 'video_generation',
        provider: 'dev',
        model: 'dev-video',
        prompt: 'video',
        params: {
          durationSeconds: 3,
          outputLastFrame: false,
          resolution: '1080p',
        },
      },
      mediaCounts: {
        inputImages: 0,
        firstFrame: 0,
        lastFrame: 0,
        referenceAudios: 0,
        referenceImages: 0,
        referenceVideos: 0,
      },
    })

    expect(estimate).toMatchObject({
      billingMetric: 'duration_second',
      currency: 'credit',
      estimatedCost: 300,
      pricingKey: 'resolution:1080p',
      usageAmount: 3,
      unitPrice: 100,
    })
  })

  test('rejects unbounded estimate media counts at the service boundary', async () => {
    const { tasksService } = createService()

    await expect(tasksService.estimateTaskCost({
      draft: {
        kind: 'image_generation',
        provider: 'dev',
        model: 'dev-image',
        prompt: 'image',
        params: {
          count: 1,
          size: '1024x1024',
        },
      },
      mediaCounts: {
        inputImages: 1_000_000,
        firstFrame: 0,
        lastFrame: 0,
        referenceAudios: 0,
        referenceImages: 0,
        referenceVideos: 0,
      },
    })).rejects.toThrow('Task estimate inputImages supports at most 16 item(s).')
  })

  test('prices image generation by image count', async () => {
    const { tasksService } = createService()
    const task = await tasksService.createTask({
      accountId: 'account',
      config: imageConfig(3),
    })

    expect(task.cost.usage).toEqual({
      amount: 3,
      metric: 'image',
    })
    expect(task.cost.estimatedCost).toBe(300)
  })

  test('scales actual image cost to the number of successful partial outputs', async () => {
    const { taskEventLog, tasksService } = createService({
      cancel: async () => {},
      poll: async () => ({ status: 'pending' }),
      start: async (task) => ({
        actualUsage: { amount: 2, metric: 'image' },
        metadata: {
          failedImageCount: 1,
          partialFailures: [{ attempt: 1, message: 'provider timeout' }],
          requestedImageCount: 3,
          succeededImageCount: 2,
        },
        output: {
          resources: [
            {
              id: `${task.id}:image:0`,
              index: 0,
              kind: 'image',
              role: 'generated_image',
              url: `mina://tasks/${task.id}/outputs/0.png`,
            },
            {
              id: `${task.id}:image:1`,
              index: 1,
              kind: 'image',
              role: 'generated_image',
              url: `mina://tasks/${task.id}/outputs/1.png`,
            },
          ],
          variables: {},
        },
        status: 'succeeded',
      }),
    })
    const task = await tasksService.createTask({
      accountId: 'account',
      config: imageConfig(3),
    })

    const completed = await tasksService.runTask(task.id)

    expect(completed.status).toBe('succeeded')
    expect(completed.cost.actualCost).toBe(200)
    expect(completed.cost.usage).toEqual({ amount: 3, metric: 'image' })
    expect(completed.output?.resources).toHaveLength(2)
    expect(completed.providerMetadata).toMatchObject({
      failedImageCount: 1,
      requestedImageCount: 3,
      succeededImageCount: 2,
    })
    const events = await taskEventLog.listEvents(task.id)
    expect(events.at(-1)?.payload).toMatchObject({
      actualUsageAmount: 2,
      outputResourceCount: 2,
      providerMetadata: {
        failedImageCount: 1,
        requestedImageCount: 3,
        succeededImageCount: 2,
      },
    })
  })

  test('caps billable actual image usage at the reserved estimate', async () => {
    const { tasksService } = createService({
      cancel: async () => {},
      poll: async () => ({ status: 'pending' }),
      start: async (task) => ({
        actualUsage: { amount: 5, metric: 'image' },
        output: {
          resources: [
            {
              id: `${task.id}:image:0`,
              index: 0,
              kind: 'image',
              role: 'generated_image',
              url: `mina://tasks/${task.id}/outputs/0.png`,
            },
          ],
          variables: {},
        },
        status: 'succeeded',
      }),
    })
    const task = await tasksService.createTask({
      accountId: 'account',
      config: imageConfig(3),
    })

    const completed = await tasksService.runTask(task.id)

    expect(completed.status).toBe('succeeded')
    expect(completed.cost.actualCost).toBe(300)
    expect(completed.output?.variables.actualCost).toBe(300)
  })

  test('keeps duration billing for videos when providers report non-billable usage', async () => {
    const { taskRepository, tasksService } = createService({
      cancel: async () => {},
      poll: async (task) => ({
        actualUsage: { amount: 900, metric: 'token' },
        output: videoOutput(task.id),
        status: 'succeeded',
      }),
      start: async (task) => ({
        externalTaskId: `external_${task.id}`,
        providerStatus: 'submitted',
        status: 'submitted',
      }),
    })
    const task = await tasksService.createTask({
      accountId: 'account',
      config: videoConfig({ durationSeconds: 2, resolution: '720p' }),
    })

    const submitted = await tasksService.runTask(task.id)
    taskRepository.seedTask({ ...submitted, nextRetryAt: undefined })
    const [completed] = await tasksService.pollAsyncTasks()

    expect(completed).toBeDefined()
    if (!completed) {
      throw new Error('Expected the video task to complete during polling.')
    }
    expect(completed.status).toBe('succeeded')
    expect(completed.cost.actualCost).toBe(100)
    expect(completed.cost.actualUsageAmount).toBeUndefined()
    expect(completed.cost.usage).toEqual({ amount: 2, metric: 'duration_second' })
  })

  test('settles video billing from provider duration usage when it matches the billing metric', async () => {
    const billingRepository = new FakeBillingRepository({ account: 200 })
    const billingService = new BillingService(billingRepository, {
      getStorageOverview: async () => ({
        planName: 'Test',
        quotaBytes: 1_000,
        usedBytes: 0,
      }),
    })
    const { taskRepository, tasksService } = createService({
      cancel: async () => {},
      poll: async (task) => ({
        actualUsage: { amount: 1, metric: 'duration_second' },
        output: videoOutput(task.id),
        status: 'succeeded',
      }),
      start: async (task) => ({
        externalTaskId: `external_${task.id}`,
        providerStatus: 'submitted',
        status: 'submitted',
      }),
    }, billingService)
    const task = await tasksService.createTask({
      accountId: 'account',
      config: videoConfig({ durationSeconds: 2, resolution: '720p' }),
    })

    const submitted = await tasksService.runTask(task.id)
    taskRepository.seedTask({ ...submitted, nextRetryAt: undefined })
    const [completed] = await tasksService.pollAsyncTasks()

    expect(completed).toBeDefined()
    if (!completed) {
      throw new Error('Expected the video task to complete during polling.')
    }
    expect(completed.status).toBe('succeeded')
    expect(completed.cost.actualCost).toBe(50)
    expect(completed.cost.actualUsageAmount).toBe(1)
    expect((await billingRepository.getAccountSnapshot('account'))?.creditBalance).toBe(150)
    const transactions = await billingRepository.listTransactions({
      accountId: 'account',
      includeInternalSettlements: true,
      limit: 10,
    })
    expect(transactions.items.map((transaction) => transaction.type).toSorted()).toEqual([
      'task_capture',
      'task_hold',
      'task_refund',
    ])
    expect(transactions.items.find((transaction) => transaction.type === 'task_refund')?.amount).toBe(50)
  })

  test.each([false, true])('recovers paid base64 results after billing failure, legacy stage variables: %s', async (legacyVariables) => {
    const dataUrl = 'data:image/png;base64,aW1hZ2U='
    const billingRepository = new CaptureFailingBillingRepository({ account: 100 })
    const billingService = new BillingService(billingRepository, {
      getStorageOverview: async () => ({
        planName: 'Test',
        quotaBytes: 1_000,
        usedBytes: 0,
      }),
    })
    let generations = 0
    const { taskEventLog, taskRepository, tasksService } = createService({
      cancel: async () => {},
      poll: async () => { throw new Error('A saved result must not poll the provider.') },
      start: async (task) => { generations++; return ({
        output: {
          resources: [
            {
              id: `${task.id}:image:0`,
              index: 0,
              kind: 'image',
              role: 'generated_image',
              url: dataUrl,
            },
          ],
          variables: { imageUrls: [dataUrl] },
        },
        status: 'succeeded',
      }) },
    }, billingService)
    const task = await tasksService.createTask({
      accountId: 'account',
      config: imageConfig(),
    })

    const failed = await tasksService.runTask(task.id)

    const persisted = await taskRepository.findById(task.id)
    expect(failed.status).toBe('running')
    expect(failed.error).toMatchObject({
      code: 'TASK_BILLING_FAILED',
      message: 'capture failed',
      messageKey: 'api_error_task_billing_failed',
    })
    expect(persisted?.status).toBe('running')
    expect(persisted?.output).toBeUndefined()
    const outputResources = (await taskRepository.listResources(task.id)).filter((resource) => resource.direction === 'output')
    expect(outputResources).toHaveLength(0)
    expect((await taskEventLog.listEvents(task.id)).map((event) => event.eventType)).toEqual([
      'task.created',
      'task.started',
      'task.completion.retry',
    ])
    const transactions = await billingRepository.listTransactions({ accountId: 'account', limit: 10 })
    expect(transactions.items.map((item) => item.type)).toEqual(['task_hold'])
    const receipt = await taskRepository.findProviderReceipt(task)
    expect(receipt?.result?.status).toBe('succeeded')
    expect(receipt?.processedOutput?.resources).toHaveLength(1)
    const finalized = receipt!.finalizedOutput!, processed = receipt!.processedOutput!
    expect(finalized.variables.imageUrls).toEqual([finalized.resources[0]!.url])
    expect(processed.variables.imageUrls).toEqual([processed.resources[0]!.url])
    expect(JSON.stringify(finalized)).not.toContain('base64,')
    expect(JSON.stringify(processed)).not.toContain('base64,')
    // The raw paid response remains available if a later stage has to recover.
    expect(JSON.stringify(receipt!.result)).toContain(dataUrl)

    const readReceipt = taskRepository.findProviderReceipt.bind(taskRepository)
    if (legacyVariables) {
      // Simulate stage snapshots left by the older binary; resources are already uploaded.
      taskRepository.findProviderReceipt = async (owner) => {
        const saved = await readReceipt(owner)
        if (saved?.finalizedOutput) saved.finalizedOutput.variables.imageUrls = [dataUrl]
        if (saved?.processedOutput) saved.processedOutput.variables.imageUrls = [dataUrl]
        return saved
      }
    }
    billingRepository.failCapture = false
    taskRepository.seedTask({ ...failed, nextRetryAt: undefined })
    const [recovered] = await tasksService.pollAsyncTasks()
    expect(recovered?.status).toBe('succeeded')
    expect(recovered?.output?.resources[0]?.mediaObjectId).toBe(receipt?.processedOutput?.resources[0]?.mediaObjectId)
    expect(recovered?.output?.variables.imageUrls).toEqual([processed.resources[0]!.url])
    expect(JSON.stringify(recovered?.output)).not.toContain('base64,')
    const repaired = await readReceipt(task)
    expect(repaired?.finalizedOutput).toBeUndefined()
    expect(repaired?.processedOutput).toBeUndefined()
    expect(repaired?.result?.status).toBe('succeeded')
    if (repaired?.result?.status !== 'succeeded') throw new Error('Expected a successful compact receipt.')
    expect(repaired.result.output).toEqual(recovered!.output!)
    expect(JSON.stringify(repaired)).not.toContain('base64,')
    expect(generations).toBe(1)
    expect((await billingRepository.listTransactions({ accountId: 'account', limit: 10, type: 'task_capture' })).items
      .filter(item => item.type === 'task_capture')).toHaveLength(1)
  })

  test('retains the paid result and reservation during output finalization recovery', async () => {
    const billingRepository = new FakeBillingRepository({ account: 100 })
    const billingService = new BillingService(billingRepository, {
      getStorageOverview: async () => ({
        planName: 'Test',
        quotaBytes: 1_000,
        usedBytes: 0,
      }),
    })
    const { taskRepository, tasksService } = createService({
      cancel: async () => {},
      poll: async () => ({ status: 'pending' }),
      start: async (task) => ({
        output: {
          resources: [
            {
              id: `${task.id}:image:0`,
              index: 0,
              kind: 'image',
              role: 'generated_image',
              url: 'ftp://unsupported/output.png',
            },
          ],
          variables: {},
        },
        status: 'succeeded',
      }),
    }, billingService)
    const task = await tasksService.createTask({
      accountId: 'account',
      config: imageConfig(),
    })

    const failed = await tasksService.runTask(task.id)

    expect(failed.status).toBe('running')
    expect(failed.error).toMatchObject({
      code: 'TASK_OUTPUT_FINALIZATION_FAILED',
      messageKey: 'api_error_task_output_failed',
    })
    expect((await taskRepository.listResources(task.id)).filter((resource) => resource.direction === 'output')).toHaveLength(0)
    const transactions = await billingRepository.listTransactions({ accountId: 'account', limit: 10 })
    expect(transactions.items.map((item) => item.type).toSorted()).toEqual(['task_hold'])
    expect((await taskRepository.findProviderReceipt(task))?.result?.status).toBe('succeeded')
    expect(failed.nextRetryAt).toBeDefined()
  })

  test('names the unreachable result host on a personal connection and keeps it from platform channels', async () => {
    const provider: TaskProvider = {
      cancel: async () => {},
      poll: async () => ({ status: 'pending' }),
      start: async (task) => ({
        output: { resources: [{ id: `${task.id}:image:0`, index: 0, kind: 'image', role: 'generated_image', url: 'https://proxy.relay.test/out.png' }], variables: {} },
        status: 'succeeded',
      }),
    }
    const personal = {
      async resolveActive() { return { source: 'user' as const, billingMode: 'byok' as const, members: [] } },
    } as unknown as AiCredentialResolver
    for (const [resolver, expected] of [
      [personal, { code: 'TASK_OUTPUT_UNREACHABLE', messageKey: 'api_error_task_output_unreachable', params: { host: 'proxy.relay.test' } }],
      [undefined, { code: 'TASK_OUTPUT_UNREACHABLE', messageKey: 'api_error_provider_platform_unavailable' }],
    ] as const) {
      const billingService = new BillingService(new FakeBillingRepository({ account: 100 }), {
        getStorageOverview: async () => ({ planName: 'Test', quotaBytes: 1_000, usedBytes: 0 }),
      })
      const { mediaObjectService, taskRepository, tasksService } = createService(provider, billingService, resolver)
      mediaObjectService.createFromRemoteUrl = async () => {
        throw new RemoteMediaUnreachableError('proxy.relay.test', Object.assign(new Error('getaddrinfo ENOTFOUND proxy.relay.test'), { code: 'ENOTFOUND' }))
      }
      const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })

      const retrying = await tasksService.runTask(task.id)

      expect(retrying.status).toBe('running')
      expect(retrying.error).toMatchObject(expected)
      expect(retrying.error?.debugMessage).toContain('getaddrinfo ENOTFOUND proxy.relay.test')
      if (!('params' in expected)) expect(JSON.stringify(retrying.error?.params ?? {})).not.toContain('proxy.relay.test')
      expect((await taskRepository.findProviderReceipt(task))?.result?.status).toBe('succeeded')
    }
  })

  test('keeps fetching an unreachable result for the recovery window, past the usual retry count', async () => {
    const provider: TaskProvider = {
      cancel: async () => {},
      poll: async () => ({ status: 'pending' }),
      start: async (task) => ({
        output: { resources: [{ id: `${task.id}:image:0`, index: 0, kind: 'image', role: 'generated_image', url: 'https://proxy.relay.test/out.png' }], variables: {} },
        status: 'succeeded',
      }),
    }
    const tuning = { startOnCreate: false, startConcurrency: 4, pollConcurrency: 4, claimBatchSize: 5, pollIntervalSeconds: 10,
      pollMaxIntervalSeconds: 120, providerErrorMaxRetries: 2, maxRunningSeconds: 21_600 }
    const { mediaObjectService, tasksService, taskRepository } = createService(provider, undefined, undefined, undefined, { tuning: () => tuning })
    let unreachable = true
    mediaObjectService.createFromRemoteUrl = async () => {
      if (unreachable) throw new RemoteMediaUnreachableError('proxy.relay.test', Object.assign(new Error('getaddrinfo ENOTFOUND proxy.relay.test'), { code: 'ENOTFOUND' }))
      throw new Error('storage unavailable')
    }
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    const retrying = await tasksService.runTask(task.id)
    expect(retrying).toMatchObject({ status: 'running', retryCount: 1 })

    // Retry 10 is scheduled 10+20+40+80+6×120 = 870 s after the first: well inside 40 minutes.
    taskRepository.seedTask({ ...retrying, retryCount: 9, nextRetryAt: undefined })
    const [stillRetrying] = await tasksService.pollAsyncTasks()
    expect(stillRetrying).toMatchObject({ status: 'running', retryCount: 10, error: { code: 'TASK_OUTPUT_UNREACHABLE' } })

    // Retry 22 would come 150 + 18×120 = 2310 s in; retry 23, at 2430 s, is past the window.
    taskRepository.seedTask({ ...stillRetrying!, retryCount: 21, nextRetryAt: undefined })
    const [lastTry] = await tasksService.pollAsyncTasks()
    expect(lastTry).toMatchObject({ status: 'running', retryCount: 22 })
    taskRepository.seedTask({ ...lastTry!, nextRetryAt: undefined })
    const [failed] = await tasksService.pollAsyncTasks()
    expect(failed).toMatchObject({ status: 'failed', error: { code: 'TASK_OUTPUT_UNREACHABLE' } })

    // Other local failures keep the usual retry count.
    unreachable = false
    const other = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    const otherRetrying = await tasksService.runTask(other.id)
    taskRepository.seedTask({ ...otherRetrying, retryCount: 2, nextRetryAt: undefined })
    const [otherFailed] = await tasksService.pollAsyncTasks()
    expect(otherFailed).toMatchObject({ status: 'failed', error: { code: 'TASK_OUTPUT_FINALIZATION_FAILED' } })
  })

  test('last frame failure preserves finalized media for local recovery and records diagnostics', async () => {
    const billingRepository = new FakeBillingRepository({ account: 100 })
    const billingService = new BillingService(billingRepository, {
      getStorageOverview: async () => ({ planName: 'Test', quotaBytes: 1_000, usedBytes: 0 }),
    })
    const { taskRepository, taskEventLog, tasksService } = createService({
      cancel: async () => {},
      poll: async () => ({ status: 'pending' }),
      start: async (task) => ({
        status: 'succeeded',
        output: {
          resources: [
            ...videoOutput(task.id).resources,
            {
              id: `${task.id}:first-frame:0`, index: 1, kind: 'image', role: 'first_frame',
              url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
            },
          ],
          variables: {},
        },
      }),
    }, billingService, undefined, (service) => new FfmpegVideoFrameGenerator(service))
    const task = await tasksService.createTask({ accountId: 'account', config: videoConfig() })

    const failed = await tasksService.runTask(task.id)

    expect(failed.status).toBe('running')
    expect(failed.error).toMatchObject({ code: 'TASK_OUTPUT_FINALIZATION_FAILED', messageKey: 'api_error_task_output_failed' })
    expect(failed.error?.debugMessage).toContain('required last_frame from generated video at extract_frame:')
    expect((await taskRepository.findById(task.id))?.status).toBe('running')
    expect((await taskRepository.listResources(task.id)).filter((resource) => resource.direction === 'output')).toHaveLength(0)
    const events = await taskEventLog.listEvents(task.id)
    expect(events.at(-1)).toMatchObject({ eventType: 'task.completion.retry' })
    const transactions = await billingRepository.listTransactions({ accountId: 'account', limit: 10 })
    expect(transactions.items.map((item) => item.type).toSorted()).toEqual(['task_hold'])
    const receipt = await taskRepository.findProviderReceipt(task)
    expect(receipt?.finalizedOutput?.resources[0]?.mediaObjectId).toBeDefined()
    expect(receipt?.processedOutput).toBeUndefined()
  })

  test('records task lifecycle events', async () => {
    const { taskEventLog, tasksService } = createService()
    const task = await tasksService.createTask({
      accountId: 'account',
      config: imageConfig(),
    })

    const completed = await tasksService.runTask(task.id)
    expect(completed.status).toBe('succeeded')

    const events = await taskEventLog.listEvents(task.id)
    expect(events.map((event) => event.eventType)).toEqual([
      'task.created',
      'task.started',
      'task.succeeded',
    ])
    expect(events[0]?.payload).toMatchObject({
      estimatedCost: 100,
      status: 'queued',
    })
    expect(events[2]?.payload).toMatchObject({
      outputResourceCount: 1,
      status: 'succeeded',
    })
  })

  test('fails credential errors immediately without scheduling a provider retry', async () => {
    const { taskEventLog, tasksService } = createService({
      cancel: async () => {},
      poll: async () => ({ status: 'pending' }),
      start: async () => { throw credentialError.invalid() },
    })
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })

    const failed = await tasksService.runTask(task.id)

    expect(failed).toMatchObject({ status: 'failed', retryCount: 0 })
    expect(failed.nextRetryAt).toBeUndefined()
    expect(failed.error).toMatchObject({ code: 'AI_CREDENTIAL_INVALID' })
    expect((await taskEventLog.listEvents(task.id)).map((event) => event.eventType)).toEqual([
      'task.created', 'task.started', 'task.failed',
    ])
  })

  test('fails provider-rejected requests immediately instead of spending the retry budget', async () => {
    const { taskEventLog, tasksService } = createService({
      cancel: async () => {},
      poll: async () => ({ status: 'pending' }),
      start: async () => { throw Object.assign(new Error('Request denied by Key Auth check.'), { statusCode: 401 }) },
    })
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })

    const failed = await tasksService.runTask(task.id)

    expect(failed).toMatchObject({ status: 'failed', retryCount: 0 })
    expect(failed.nextRetryAt).toBeUndefined()
    expect(failed.error).toMatchObject({ code: 'PROVIDER_AUTH_FAILED', message: 'Request denied by Key Auth check.' })
    expect((await taskEventLog.listEvents(task.id)).map((event) => event.eventType)).toEqual([
      'task.created', 'task.started', 'task.failed',
    ])
  })

  test('creates a new task for each create request', async () => {
    const { tasksService } = createService()
    const input = {
      accountId: 'account',
      config: imageConfig(),
    }

    const first = await tasksService.createTask(input)
    const second = await tasksService.createTask(input)

    expect(second.id).not.toBe(first.id)
  })

  test('returns the existing task for duplicate idempotency keys', async () => {
    const { taskEventLog, taskRepository, tasksService } = createService()
    const input = {
      accountId: 'account',
      config: imageConfig(),
      idempotencyKey: 'workflow_run:run_a:node:image',
    }

    const first = await tasksService.createTask(input)
    const second = await tasksService.createTask(input)

    expect(second.id).toBe(first.id)
    expect(second.idempotencyKey).toBe(input.idempotencyKey)
    expect(taskRepository.listAllForTest()).toHaveLength(1)
    expect(await taskEventLog.listEvents(first.id)).toHaveLength(1)
  })

  test('bills a task to the account pool, emits zero cost, and resolves idempotency first', async () => {
    let resolveCalls = 0
    const asked: unknown[] = []
    const credentialResolver = {
      async resolveActive(input: unknown) {
        resolveCalls += 1
        asked.push(input)
        return { source: 'user' as const, billingMode: 'byok' as const, members: [] }
      },
    } as unknown as AiCredentialResolver
    const billingRepository = new FakeBillingRepository({ account: 0 })
    const billingService = new BillingService(billingRepository, {
      getStorageOverview: async () => ({ planName: 'Test', quotaBytes: 0, usedBytes: 0 }),
    })
    const { taskRepository, tasksService } = createService(undefined, billingService, credentialResolver)
    const input = {
      accountId: 'account',
      config: imageConfig(3),
      idempotencyKey: 'immutable-byok-request',
    }

    const first = await tasksService.createTask(input)
    const second = await tasksService.createTask(input)
    const estimate = await tasksService.estimateTaskCost({
      draft: {
        kind: 'image_generation', provider: 'dev', model: 'dev-image', prompt: 'image',
        params: { count: 3, size: '1024x1024' },
      },
      mediaCounts: {
        inputImages: 0, firstFrame: 0, lastFrame: 0,
        referenceAudios: 0, referenceImages: 0, referenceVideos: 0,
      },
    }, 'account')

    expect(second.id).toBe(first.id)
    expect(resolveCalls).toBe(2)
    expect(first.cost).toMatchObject({ billingMode: 'byok', estimatedCost: 0 })
    expect(estimate).toMatchObject({ billingMode: 'byok', estimatedCost: 0, unitPrice: 0 })
    // The connection is chosen at submission; creation only fixes who pays, for this exact model.
    expect(getTaskExecutionBinding(first)).toEqual({ source: 'user' })
    expect(asked[0]).toEqual({ accountId: 'account', capability: 'image', provider: 'dev', model: 'dev-image' })
    expect(taskRepository.listAllForTest()).toHaveLength(1)
    expect((await billingRepository.listTransactions({ accountId: 'account', limit: 10 })).items).toEqual([])
  })

  test('scopes duplicate idempotency keys to the account', async () => {
    const { taskRepository, tasksService } = createService()
    const idempotencyKey = 'workflow_run:run_a:node:image'

    const first = await tasksService.createTask({
      accountId: 'account_a',
      config: imageConfig(),
      idempotencyKey,
    })
    const second = await tasksService.createTask({
      accountId: 'account_b',
      config: imageConfig(),
      idempotencyKey,
    })

    expect(second.id).not.toBe(first.id)
    expect(second.accountId).toBe('account_b')
    expect(taskRepository.listAllForTest()).toHaveLength(2)
  })

  test('lists tasks with stable cursor pagination and structured screening filters', async () => {
    const { taskRepository, tasksService } = createService()
    const createdAt = '2026-06-18T00:00:00.000Z'
    taskRepository.seedTask(taskRecord({ accountId: 'account', config: imageConfig(), createdAt, id: 'task_c' }))
    taskRepository.seedTask(taskRecord({ accountId: 'account', config: imageConfig(), createdAt, id: 'task_b', status: 'failed' }))
    taskRepository.seedTask(taskRecord({ accountId: 'account', config: videoConfig(), createdAt, id: 'task_a' }))

    const firstPage = await tasksService.listTasks('account', { limit: 2 })
    const secondPage = await tasksService.listTasks('account', {
      ...(firstPage.nextCursor ? { cursor: firstPage.nextCursor } : {}),
      limit: 2,
    })
    const filtered = await tasksService.listTasks('account', {
      kind: 'image_generation',
      limit: 10,
      model: 'dev-image',
    })
    const statusModelFiltered = await tasksService.listTasks('account', {
      kind: 'image_generation',
      limit: 10,
      model: 'dev-image',
      provider: 'dev',
      status: 'failed',
    })

    expect(firstPage.items.map((task) => task.id)).toEqual(['task_c', 'task_b'])
    expect(secondPage.items.map((task) => task.id)).toEqual(['task_a'])
    expect(filtered.items.map((task) => task.id)).toEqual(['task_c', 'task_b'])
    expect(statusModelFiltered.items.map((task) => task.id)).toEqual(['task_b'])
  })

  test('rejects malformed list cursors instead of repeating the first page', async () => {
    const { tasksService } = createService()

    await expect(tasksService.listTasks('account', { cursor: 'not-a-cursor', limit: 2 }))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED', status: 400 })
  })

  test('reads administrator limits on every claim and lifecycle decision', async () => {
    const tuning = { startOnCreate: false, startConcurrency: 4, pollConcurrency: 4, claimBatchSize: 1, pollIntervalSeconds: 10,
      pollMaxIntervalSeconds: 120, providerErrorMaxRetries: 8, maxRunningSeconds: 3600 }
    const { tasksService } = createService(undefined, undefined, undefined, undefined, { tuning: () => tuning })
    for (let index = 0; index < 3; index += 1) await tasksService.createTask({ accountId: 'account', config: imageConfig() })

    const firstBatch = await tasksService.startQueuedTasks()
    expect(firstBatch).toHaveLength(1)
    tuning.claimBatchSize = 5
    tuning.maxRunningSeconds = 7200
    const secondBatch = await tasksService.startQueuedTasks()
    expect(secondBatch).toHaveLength(2)
    // The running deadline follows the limit in force when each task started.
    const deadline = (task: { startedAt?: string | undefined; expiresAt?: string | undefined }) => (Date.parse(task.expiresAt!) - Date.parse(task.startedAt!)) / 1000
    expect(Math.round(deadline(firstBatch[0]!))).toBe(3600)
    expect(Math.round(deadline(secondBatch[0]!))).toBe(7200)
  })

  test('starts a created task at once when enabled, without waiting for the scheduler', async () => {
    const { taskRepository, tasksService } = createService(undefined, undefined, undefined, undefined, { startOnCreate: true })
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })

    expect(task.status).toBe('queued')
    for (let attempt = 0; attempt < 200 && (await taskRepository.findById(task.id))?.status !== 'succeeded'; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    expect((await taskRepository.findById(task.id))?.status).toBe('succeeded')
    expect(await tasksService.startQueuedTasks()).toEqual([])
  })

  test('leaves a created task for the scheduler when immediate start is off', async () => {
    const { taskRepository, tasksService } = createService()
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect((await taskRepository.findById(task.id))?.status).toBe('queued')
  })

  test('starts queued tasks from the background worker path', async () => {
    const { taskEventLog, taskRepository, tasksService } = createService()
    const task = await tasksService.createTask({
      accountId: 'account',
      config: imageConfig(),
    })

    const [completed] = await tasksService.startQueuedTasks()

    expect(completed?.id).toBe(task.id)
    expect(completed?.status).toBe('succeeded')
    expect(completed?.output?.resources[0]?.role).toBe('generated_image')
    expect(completed?.output?.resources[0]?.mediaObjectId).toMatch(/^media_/)
    expect(completed?.output?.resources[0]?.url).toContain('/media/')
    const outputResources = (
      await taskRepository.listResources(task.id)
    ).filter((resource) => resource.direction === 'output')
    expect(outputResources[0]?.mediaObjectId).toBe(
      completed?.output?.resources[0]?.mediaObjectId,
    )
    expect(
      (await taskEventLog.listEvents(task.id)).map((event) => event.eventType),
    ).toEqual(['task.created', 'task.started', 'task.succeeded'])
  })

  test('resolves media object URLs only for provider start without persisting signed URLs', async () => {
    const taskEventLog = new FakeTaskEventLog()
    const taskRepository = new FakeTaskRepository()
    const modelRegistry = new ModelRegistry()
    const mediaObjectRepository = new FakeMediaObjectRepository()
    const mediaObjectService = new MediaObjectService(
      mediaObjectRepository,
      new FakeObjectStorage(),
      {
        fetch: async () => {
          throw new Error('fetcher not configured')
        },
      },
    )
    let providerTaskConfig: TaskConfig | undefined
    modelRegistry.register({
      pricingProfile: { billingMetric: 'image', tiers: [] },
      capabilities: {
        media: { inputImages: { max: 16 } },
        output: { images: true },
      },
      key: {
        kind: 'image_generation',
        provider: 'signed-test',
        model: 'signed-image',
      },
      paramsSchema: z.object({}),
      collectInputResources: (config) => config.media.inputImages,
      getPricingInput: (config) => ({
        taskKind: config.kind,
        provider: config.provider,
        model: config.model,
        billingMetric: 'image',
        usageAmount: 1,
      }),
      getTaskMode: () => 'sync',
      parseConfig: (config) => ({
        ...config,
        params: {},
      }),
      parseTask: (providerTask) => ({
        ...providerTask,
        config: {
          ...providerTask.config,
          params: {},
        },
      }),
      prepareConfig: (input) => ({
        kind: 'image_generation',
        media: {
          inputImages: input.media.inputImages,
          referenceImages: [],
          referenceAudios: [],
          referenceVideos: [],
        },
        model: 'signed-image',
        params: {},
        prompt: input.draft.prompt,
        provider: 'signed-test',
      }),
    })
    const signedCaller: ModelCaller = {
      format: 'signed-test',
      key: { kind: 'image_generation', provider: 'signed-test', model: 'signed-image' },
      start: async (providerTask) => {
        providerTaskConfig = providerTask.config
        return { output: { resources: [], variables: {} }, status: 'succeeded' }
      },
    }
    const tasksService = new TasksService(
      taskRepository,
      new PricingService(new FakePricingRepository([
        {
          id: 'price_signed_image',
          taskKind: 'image_generation',
          provider: 'signed-test',
          model: 'signed-image',
          billingMetric: 'image',
          unitPrice: 1,
          currency: 'credit',
          activeFrom: '2026-01-01T00:00:00.000Z',
          priority: 10,
        },
      ])),
      new MediaResolvingTaskProvider(
        standaloneProviderRouter(modelRegistry, [signedCaller]),
        new ProviderMediaUrlResolver(mediaObjectService, 14_400),
      ),
      modelRegistry,
      new TaskOutputFinalizer(mediaObjectService),
      new OutputPostProcessor(new DeterministicVideoFrameGenerator(mediaObjectService)),
      taskEventLog,
    )
    const timestamp = new Date().toISOString()
    await mediaObjectRepository.create({
      id: 'media_input',
      accountId: 'account',
      kind: 'image',
      status: 'ready',
      bucket: 'mina-test-storage',
      storageKey: 'users/account/media/media_input/original.png',
      url: 's3://mina-test-storage/users/account/media/media_input/original.png',
      mimeType: 'image/png',
      byteSize: 1,
      origin: 'user_upload',
      purpose: 'workflow_slot',
      retention: 'project_scoped',
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    const task = await tasksService.createTask({
      accountId: 'account',
      config: {
        ...imageConfig(),
        model: 'signed-image',
        provider: 'signed-test',
        media: {
          inputImages: [
            {
              kind: 'image',
              role: 'reference_image',
              url: 's3://mina-test-storage/users/account/media/media_input/original.png',
              mediaObjectId: 'media_input',
              source: { type: 'media_object', mediaObjectId: 'media_input' },
            },
          ],
          referenceImages: [],
          referenceAudios: [],
          referenceVideos: [],
        },
      },
    })

    expect((await taskRepository.listResources(task.id))[0]?.url).toBe(
      's3://mina-test-storage/users/account/media/media_input/original.png',
    )
    const completed = await tasksService.runTask(task.id)

    expect(providerTaskConfig?.media.inputImages[0]?.url).toBe(
      'fake://mina-test-storage/users/account/media/media_input/original.png',
    )
    expect(completed.config.media.inputImages[0]?.url).toBe(
      's3://mina-test-storage/users/account/media/media_input/original.png',
    )
    expect((await taskRepository.findById(task.id))?.config.media.inputImages[0]?.url).toBe(
      's3://mina-test-storage/users/account/media/media_input/original.png',
    )
  })

  test('validates standalone task media through the model spec before creation', async () => {
    const { tasksService } = createService()

    await expect(
      tasksService.createTask({
        accountId: 'account',
        config: {
          kind: 'video_generation',
          provider: 'google',
          model: 'veo-3.1-generate-preview',
          prompt: 'video',
          media: {
            inputImages: [],
            lastFrame: {
              kind: 'image',
              role: 'last_frame',
              url: 'data:image/png;base64,abc',
            },
            referenceImages: [],
            referenceAudios: [],
            referenceVideos: [],
          },
          params: {},
        },
      }),
    ).rejects.toThrow('lastFrame requires firstFrame')
  })

  test('validates standalone task media capabilities before creation', async () => {
    const { tasksService } = createService()
    const referenceImages = Array.from({ length: 4 }, (_unused, index) => ({
      kind: 'image' as const,
      role: 'reference_image' as const,
      url: `data:image/png;base64,${index}`,
    }))

    await expect(
      tasksService.createTask({
        accountId: 'account',
        config: {
          kind: 'video_generation',
          provider: 'google',
          model: 'veo-3.1-generate-preview',
          prompt: 'video',
          media: {
            inputImages: [],
            referenceAudios: [],
            referenceImages,
            referenceVideos: [],
          },
          params: {},
        },
      }),
    ).rejects.toThrow('supports at most 3')
  })

  test('fails an ambiguous provider transport failure without resubmitting it', async () => {
    let calls = 0
    const failingProvider: TaskProvider = {
      poll: async () => ({
        code: 'PROVIDER_FAILED',
        message: 'Provider failed.',
        status: 'failed',
      }),
      start: async () => {
        calls++
        throw new Error('Provider failed.')
      },
    }
    const { taskEventLog, tasksService, taskRepository } = createService(failingProvider)
    const task = await tasksService.createTask({
      accountId: 'account',
      config: imageConfig(),
    })

    const [failed] = await tasksService.startQueuedTasks()

    expect(failed?.status).toBe('failed')
    expect(failed?.error).toMatchObject({
      code: 'TASK_SUBMISSION_UNCONFIRMED',
      messageKey: 'api_error_task_submission_unconfirmed',
    })
    const events = await taskEventLog.listEvents(task.id)
    expect(events.map((event) => event.eventType)).toEqual([
      'task.created',
      'task.started',
      'task.failed',
    ])
    // The receipt keeps recording that the provider may have started a paid generation.
    expect((await taskRepository.findProviderReceipt(task))?.state).toBe('unknown')
    await tasksService.startQueuedTasks()
    await tasksService.pollAsyncTasks()
    expect(calls).toBe(1)
  })

  test('records a submission that ran out of time as a timeout, with the limit it was given', async () => {
    let calls = 0
    const { taskEventLog, tasksService, taskRepository } = createService({
      poll: async () => { throw new Error('No poll expected') },
      start: async () => {
        calls++
        throw Object.assign(new Error('The user-configured AI provider request failed. (AI_PROVIDER_TIMEOUT)'), {
          providerCode: 'AI_PROVIDER_TIMEOUT', requestTimeoutMs: 180_000,
        })
      },
    })
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })

    const [failed] = await tasksService.startQueuedTasks()

    expect(failed?.error).toMatchObject({
      code: 'PROVIDER_REQUEST_TIMEOUT',
      messageKey: 'api_error_provider_request_timeout',
      params: { timeoutSeconds: 180 },
    })
    expect(failed?.error?.debugMessage).toContain('no response within 180s')
    const failure = (await taskEventLog.listEvents(task.id)).find(event => event.eventType === 'task.failed')
    expect(failure?.payload).toMatchObject({ providerErrorCode: 'AI_PROVIDER_TIMEOUT', requestTimeoutMs: 180_000 })
    // Still unknown whether a paid generation started, so it is never resubmitted.
    expect((await taskRepository.findProviderReceipt(task))?.state).toBe('unknown')
    await tasksService.startQueuedTasks()
    expect(calls).toBe(1)
  })

  test('says how far the answer had got when the deadline expired mid-response', async () => {
    const { taskEventLog, tasksService } = createService({
      poll: async () => { throw new Error('No poll expected') },
      start: async () => {
        throw Object.assign(new Error('The user-configured AI provider request failed. (AI_PROVIDER_TIMEOUT)'), {
          providerCode: 'AI_PROVIDER_TIMEOUT', requestTimeoutMs: 900_000, responseProgress: { headersAfterMs: 12_400, bytesReceived: 2 },
        })
      },
    })
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })

    const [failed] = await tasksService.startQueuedTasks()

    expect(failed?.error).toMatchObject({ code: 'PROVIDER_REQUEST_TIMEOUT', params: { timeoutSeconds: 900 } })
    expect(failed?.error?.debugMessage).toContain('the response began after 12s but was not complete within 900s')
    expect(failed?.error?.debugMessage).toContain('2 bytes received')
    const failure = (await taskEventLog.listEvents(task.id)).find(event => event.eventType === 'task.failed')
    expect(failure?.payload).toMatchObject({ responseHeadersAfterMs: 12_400, responseBytesReceived: 2 })
  })

  test('lets a provider run to its configured timeout instead of the shorter default watchdog', async () => {
    const { tasksService } = createService({
      poll: async () => { throw new Error('No poll expected') },
      start: async (_task, control) => {
        await new Promise(resolve => setTimeout(resolve, 150))
        control?.signal?.throwIfAborted()
        throw Object.assign(new Error('Request timed out.'), { name: 'TimeoutError', requestTimeoutMs: 600_000 })
      },
    }, undefined, undefined, undefined, { executionTimeoutMs: 50, providerRequestTimeoutMs: async () => 600_000 })
    await tasksService.createTask({ accountId: 'account', config: imageConfig() })

    const [failed] = await tasksService.startQueuedTasks()

    // The 50 ms default would have aborted the call; the watchdog now outlasts the provider's 600 s.
    expect(failed?.error).toMatchObject({ code: 'PROVIDER_REQUEST_TIMEOUT', params: { timeoutSeconds: 600 } })
  })

  test('an unpaid account behind a gateway reads as out of balance, not as a bad key', async () => {
    const { tasksService } = createService({
      poll: async () => { throw new Error('No poll expected') },
      start: async () => { throw Object.assign(new Error('Request denied by Key Auth check. Consumer account is in arrears'), { statusCode: 403 }) },
    })
    await tasksService.createTask({ accountId: 'account', config: imageConfig() })

    const [failed] = await tasksService.startQueuedTasks()

    expect(failed?.error).toMatchObject({ code: 'PROVIDER_QUOTA_EXCEEDED', messageKey: 'api_error_provider_platform_unavailable' })
  })

  test.each([
    // On platform credit the account behind these is the platform's: the person is told it is unavailable.
    [429, 'SetLimitExceeded', 'PROVIDER_QUOTA_EXCEEDED', 'api_error_provider_platform_unavailable'],
    [403, 'AccountOverdueError', 'PROVIDER_QUOTA_EXCEEDED', 'api_error_provider_platform_unavailable'],
    [402, 'insufficient_balance', 'PROVIDER_QUOTA_EXCEEDED', 'api_error_provider_platform_unavailable'],
    [404, 'InvalidEndpointOrModel.NotFound', 'PROVIDER_MODEL_UNAVAILABLE', 'api_error_provider_platform_unavailable'],
    [400, 'InputImageSensitiveContentDetected.PrivacyInformation', 'PROVIDER_REAL_PERSON_REJECTED', 'api_error_provider_real_person_rejected'],
    [400, 'OutputImageSensitiveContentDetected.PolicyViolation', 'PROVIDER_OUTPUT_REJECTED', 'api_error_provider_output_rejected'],
    [400, 'InputTextSensitiveContentDetected', 'PROVIDER_INPUT_REJECTED', 'api_error_provider_input_rejected'],
    [429, 'RequestBurstTooFast', 'PROVIDER_RATE_LIMITED', 'api_error_provider_rate_limited'],
    [503, undefined, 'PROVIDER_UNAVAILABLE', 'api_error_provider_unavailable'],
    [504, undefined, 'PROVIDER_TIMEOUT', 'api_error_provider_timeout'],
  ] as const)('fails at once when the provider answers submission with %s %s', async (statusCode, providerCode, code, messageKey) => {
    const message = 'upstream said no'
    let calls = 0
    const { taskEventLog, tasksService, taskRepository } = createService({
      poll: async () => { throw new Error('No poll expected') },
      start: async () => {
        calls++
        throw Object.assign(new Error(message), { statusCode, ...(providerCode ? { code: providerCode } : {}) })
      },
    })
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })

    const [failed] = await tasksService.startQueuedTasks()

    expect(failed).toMatchObject({ status: 'failed', error: { code, messageKey, debugMessage: message } })
    expect((await taskRepository.findProviderReceipt(task))?.result).toMatchObject({ status: 'failed', code })
    const failedEvent = (await taskEventLog.listEvents(task.id)).find((event) => event.eventType === 'task.failed')
    expect(failedEvent?.payload).toMatchObject({
      providerHttpStatus: statusCode,
      ...(providerCode ? { providerErrorCode: providerCode } : {}),
    })
    await tasksService.startQueuedTasks()
    await tasksService.pollAsyncTasks()
    expect(calls).toBe(1)
  })

  test('keeps async tasks running while provider polling is pending', async () => {
    let pollCount = 0
    const asyncProvider: TaskProvider = {
      poll: async (task) => {
        pollCount += 1
        if (pollCount === 1) {
          return {
            nextPollAfterSeconds: 0,
            progress: 0.5,
            providerStatus: 'processing',
            status: 'pending',
          }
        }

        return {
          output: videoOutput(task.id),
          providerStatus: 'completed',
          status: 'succeeded',
        }
      },
      start: async (task) => ({
        externalTaskId: `external_${task.id}`,
        providerStatus: 'submitted',
        status: 'submitted',
      }),
    }
    const { taskEventLog, tasksService } = createService(asyncProvider)
    const task = await tasksService.createTask({
      accountId: 'account',
      config: videoConfig(),
    })

    const [submitted] = await tasksService.startQueuedTasks()
    expect(submitted?.status).toBe('running')
    expect(submitted?.mode).toBe('async')
    expect(submitted?.externalTaskId).toBe(`external_${task.id}`)

    const [pending] = await tasksService.pollAsyncTasks()
    expect(pending?.status).toBe('running')
    expect(pending?.providerStatus).toBe('processing')
    expect(pending?.retryCount).toBe(0)

    const [completed] = await tasksService.pollAsyncTasks()
    expect(completed?.status).toBe('succeeded')
    expect(completed?.output?.resources[0]?.role).toBe('generated_video')
    expect(completed?.output?.resources[0]?.mediaObjectId).toMatch(/^media_/)
    expect(completed?.output?.resources[1]?.role).toBe('first_frame')
    expect(completed?.output?.resources[1]?.mediaObjectId).toMatch(/^media_/)
    expect(completed?.output?.resources[2]?.role).toBe('last_frame')
    expect(completed?.output?.resources[2]?.mediaObjectId).toMatch(/^media_/)
    expect(completed?.output?.resources[3]?.role).toBe('video_cover')
    expect(completed?.output?.resources[3]?.mediaObjectId).toMatch(/^media_/)

    const events = await taskEventLog.listEvents(task.id)
    expect(events.map((event) => event.eventType)).toEqual([
      'task.created',
      'task.started',
      'task.submitted',
      'task.polling',
      'task.poll.pending',
      'task.polling',
      'task.succeeded',
    ])
  })

  test('fails polling on a rejected request rather than retrying an answer that will not change', async () => {
    const { tasksService } = createService({
      poll: async () => { throw Object.assign(new Error('invalid duration'), { statusCode: 400 }) },
      start: async (task) => ({ externalTaskId: `external_${task.id}`, status: 'submitted' }),
    })
    await tasksService.createTask({ accountId: 'account', config: videoConfig() })

    await tasksService.startQueuedTasks()
    const [failed] = await tasksService.pollAsyncTasks()

    expect(failed).toMatchObject({ status: 'failed', retryCount: 0 })
    expect(failed?.error).toMatchObject({ code: 'PROVIDER_FAILED', message: 'invalid duration' })
  })

  test('a failed upstream task ends at once, and only a personal connection shows what its upstream said', async () => {
    const verdict = 'The request failed because the output video may be related to copyright restrictions. Request id: 0217933689080850000ffffac18033c80af9e'
    const failedUpstreamTask: TaskProvider = {
      poll: async () => ({
        code: 'upstream_create_failed', message: verdict, providerStatus: 'failed', status: 'failed',
        upstream: 'mogu',
        upstreamDetail: { code: 'upstream_create_failed', message: verdict, requestId: '0217933689080850000ffffac18033c80af9e' },
      }),
      start: async (task) => ({ externalTaskId: `vidtask_${task.id}`, status: 'submitted' }),
    }
    const byok = {
      async resolveActive() { return { source: 'user' as const, billingMode: 'byok' as const, members: [] } },
    } as unknown as AiCredentialResolver
    const personal = createService(failedUpstreamTask, undefined, byok)
    await personal.tasksService.createTask({ accountId: 'account', config: videoConfig() })
    await personal.tasksService.startQueuedTasks()
    const [failed] = await personal.tasksService.pollAsyncTasks()

    expect(failed).toMatchObject({ status: 'failed', retryCount: 0, error: {
      code: 'upstream_create_failed',
      messageKey: 'api_error_provider_failed',
      params: { provider: '蘑菇云', upstreamCode: 'upstream_create_failed', upstreamMessage: verdict, upstreamRequestId: '0217933689080850000ffffac18033c80af9e' },
    } })
    // The owner's client gets the classified message and the redacted detail, never the raw debug text.
    const visible = await personal.tasksService.getTaskForAccountLocalized('account', failed!.id, 'zh-Hans')
    expect(visible.error).not.toHaveProperty('debugMessage')
    expect(visible.error?.params).toMatchObject({ upstreamMessage: verdict })

    const platform = createService(failedUpstreamTask)
    await platform.tasksService.createTask({ accountId: 'account', config: videoConfig() })
    await platform.tasksService.startQueuedTasks()
    const [platformFailed] = await platform.tasksService.pollAsyncTasks()
    expect(platformFailed).toMatchObject({ status: 'failed', retryCount: 0 })
    expect(platformFailed?.error?.params).not.toHaveProperty('upstreamMessage')
  })

  test('retries transport-level provider polling errors without failing the task immediately', async () => {
    const flakyProvider: TaskProvider = {
      poll: async () => {
        throw new Error('Provider API unavailable.')
      },
      start: async (task) => ({
        externalTaskId: `external_${task.id}`,
        status: 'submitted',
      }),
    }
    const { taskEventLog, tasksService } = createService(flakyProvider)
    const task = await tasksService.createTask({
      accountId: 'account',
      config: videoConfig(),
    })

    await tasksService.startQueuedTasks()
    const [retried] = await tasksService.pollAsyncTasks()

    expect(retried?.status).toBe('running')
    expect(retried?.retryCount).toBe(1)
    expect(retried?.error).toMatchObject({
      code: 'TASK_POLL_RETRY',
      message: 'Provider API unavailable.',
    })

    const events = await taskEventLog.listEvents(task.id)
    expect(events.map((event) => event.eventType)).toContain('task.poll.retry')
  })
})

describe('TasksService live status delivery', () => {
  const waitUntilAborted = (signal: AbortSignal): Promise<never> => new Promise((_resolve, reject) => {
    if (signal.aborted) reject(signal.reason)
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })

  test('a known preflight rejection is terminal rather than an unknown paid submission', async () => {
    const { taskRepository, tasksService } = createService({
      start: async () => { throw new ProviderRequestNotSentError('PROVIDER_REQUEST_TOO_LARGE') },
      poll: async () => { throw new Error('No poll expected') },
    })
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    const result = await tasksService.runTask(task.id)
    expect(result).toMatchObject({ status: 'failed', error: { code: 'PROVIDER_REQUEST_TOO_LARGE' } })
    expect((await taskRepository.findProviderReceipt(task))?.result?.status).toBe('failed')
  })

  test('committed cancellation aborts provider I/O and frees its execution slot', async () => {
    const entered = Promise.withResolvers<AbortSignal>()
    const { tasksService, taskRepository } = createService({
      start: async (_task, control) => { entered.resolve(control!.signal!); return waitUntilAborted(control!.signal!) },
      poll: async () => ({ status: 'pending' }),
    }, undefined, undefined, undefined, { startConcurrency: 1 })
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    const started = tasksService.runTask(task.id)
    const signal = await entered.promise
    await tasksService.cancelTask('account', task.id)
    expect(signal.aborted).toBe(true)
    expect((await started).status).toBe('cancelled')
    expect(tasksService.getExecutionState().start).toBe(0)
    expect((await taskRepository.findProviderReceipt(task))?.state).toBe('unknown')
  })

  test.each(['lost', 'database-error'] as const)('lease renewal %s aborts the request and does not resubmit', async outcome => {
    let starts = 0
    const { taskRepository, tasksService } = createService({
      start: async (_task, control) => { starts++; return waitUntilAborted(control!.signal!) },
      poll: async () => { throw new Error('A provider id is unknown; no remote query is allowed.') },
    }, undefined, undefined, undefined, { leaseSeconds: 1, executionTimeoutMs: 3_000 })
    taskRepository.renewLease = async () => { if (outcome === 'database-error') throw new Error('synthetic lease outage'); return false }
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    expect((await tasksService.runTask(task.id)).status).toBe('running')
    const [checked] = await tasksService.pollAsyncTasks()
    expect(checked?.error?.code).toBe('TASK_SUBMISSION_UNKNOWN')
    expect(starts).toBe(1)
    expect(tasksService.getExecutionState().start).toBe(0)
  })

  test('an adapter ignoring abort remains counted until its late receipt is saved', async () => {
    const entered = Promise.withResolvers<AbortSignal>(), response = Promise.withResolvers<void>()
    let starts = 0
    const { taskRepository, tasksService } = createService({
      start: async (_task, control) => { starts++; entered.resolve(control!.signal!); await response.promise; return { status: 'submitted', externalTaskId: 'late-id' } },
      poll: async () => ({ status: 'pending' }),
    }, undefined, undefined, undefined, { executionTimeoutMs: 20, startConcurrency: 1 })
    const first = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    const second = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    const work = tasksService.runTask(first.id)
    const signal = await entered.promise
    try {
      await Bun.sleep(40)
      expect(signal.aborted).toBe(true)
      expect(tasksService.getExecutionState().start).toBe(1)
      expect((await tasksService.runTask(second.id)).status).toBe('queued')
      expect(starts).toBe(1)
    } finally { response.resolve(); await work }
    expect(tasksService.getExecutionState().start).toBe(0)
    expect((await taskRepository.findProviderReceipt(first))?.result).toMatchObject({ externalTaskId: 'late-id' })
  })

  test('remote cancellation has a bounded wait and cannot accumulate uncooperative calls', async () => {
    const blocked = Promise.withResolvers<void>()
    let cancels = 0
    const { tasksService } = createService({
      start: async () => ({ status: 'submitted', externalTaskId: 'synthetic-remote' }),
      poll: async () => ({ status: 'pending' }),
      cancel: async () => { cancels++; await blocked.promise },
    }, undefined, undefined, undefined, { cancellationTimeoutMs: 20, pollConcurrency: 1 })
    try {
      for (let i = 0; i < 2; i++) {
        const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
        await tasksService.runTask(task.id)
        await tasksService.cancelTask('account', task.id)
        expect((await tasksService.getTask(task.id)).status).toBe('cancelled')
      }
      expect(cancels).toBe(1)
      expect(tasksService.getExecutionState().cancelling).toBe(1)
    } finally { blocked.resolve(); await Bun.sleep(1) }
    expect(tasksService.getExecutionState().cancelling).toBe(0)
  })

  test('stopping aborts active calls and leaves queued tasks for the next process', async () => {
    const entered = Promise.withResolvers<void>()
    const { tasksService } = createService({
      start: async (_task, control) => { entered.resolve(); return waitUntilAborted(control!.signal!) },
      poll: async () => ({ status: 'pending' }),
    })
    const first = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    const queued = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    const active = tasksService.runTask(first.id)
    await entered.promise
    tasksService.stop()
    await active
    expect(await tasksService.startQueuedTasks()).toEqual([])
    expect(await tasksService.pollAsyncTasks()).toEqual([])
    expect((await tasksService.runTask(queued.id)).status).toBe('queued')
    expect(tasksService.getExecutionState()).toMatchObject({ accepting: false, start: 0, poll: 0 })
  })

  test('graceful stop finishes an accepted provider call without starting the queued task', async () => {
    const entered = Promise.withResolvers<void>(), response = Promise.withResolvers<void>()
    let signal: AbortSignal | undefined, calls = 0
    const { tasksService } = createService({
      start: async (_task, control) => { calls++; signal = control?.signal; entered.resolve(); await response.promise
        return { status: 'succeeded', output: { resources: [], variables: {} } } },
      poll: async () => ({ status: 'pending' }),
    })
    const first = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    const queued = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    const active = tasksService.runTask(first.id)
    await entered.promise
    tasksService.stopAccepting()
    let drained = false
    const drain = tasksService.drain().then(() => { drained = true })
    expect(await tasksService.startQueuedTasks()).toEqual([])
    expect((await tasksService.runTask(queued.id)).status).toBe('queued')
    expect(signal?.aborted).toBe(false)
    expect(drained).toBe(false)
    response.resolve()
    expect((await active).status).toBe('succeeded')
    await drain
    expect(calls).toBe(1)
  })

  test('intent persistence must succeed before a paid generation is started', async () => {
    let calls = 0
    const { taskRepository, tasksService } = createService({
      start: async () => { calls++; return { status: 'submitted', externalTaskId: 'must-not-run' } },
      poll: async () => ({ status: 'pending' }),
    })
    taskRepository.beginProviderSubmission = async () => { throw new Error('synthetic database outage before submission') }
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    await expect(tasksService.runTask(task.id)).rejects.toThrow('synthetic database outage')
    expect(calls).toBe(0)
  })

  test.each(['submitted', 'succeeded'] as const)('keeps a late %s start receipt after cancellation', async status => {
    const entered = Promise.withResolvers<void>()
    const response = Promise.withResolvers<void>()
    const { taskRepository, tasksService } = createService({
      start: async () => {
        entered.resolve(); await response.promise
        return status === 'submitted' ? { status, externalTaskId: 'late-operation' }
          : { status, output: { resources: [], variables: {} } }
      },
      poll: async () => ({ status: 'pending' }),
    })
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    const starting = tasksService.runTask(task.id)
    await entered.promise
    try { await tasksService.cancelTask('account', task.id) }
    finally { response.resolve() }
    expect((await starting).status).toBe('cancelled')
    expect((await taskRepository.findProviderReceipt(task))?.result?.status).toBe(status)
    expect((await taskRepository.findById(task.id))?.status).toBe('cancelled')
    expect(await taskRepository.listResources(task.id)).toEqual([])
  })

  test('failed event logging cannot strand a completed task or cause another provider call', async () => {
    let calls = 0
    const { taskEventLog, tasksService } = createService({
      start: async () => { calls++; return { status: 'succeeded', output: { resources: [], variables: {} } } },
      poll: async () => { throw new Error('not expected') },
    })
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    taskEventLog.record = async () => { throw new Error('synthetic audit outage') }
    expect((await tasksService.runTask(task.id)).status).toBe('succeeded')
    expect(await tasksService.pollAsyncTasks()).toEqual([])
    expect(calls).toBe(1)
  })

  test('direct starts and overlapping scheduler batches share the same bounded slots', async () => {
    const blocked = Promise.withResolvers<void>()
    let starts = 0
    const { tasksService, taskRepository } = createService({
      start: async task => { starts++; await blocked.promise; return { status: 'submitted', externalTaskId: `fake-${task.id}` } },
      poll: async () => ({ status: 'pending' }),
    }, undefined, undefined, undefined, { startConcurrency: 2 })
    for (let i = 0; i < 8; i++) taskRepository.seedTask(taskRecord({ accountId: 'account', config: imageConfig(), id: `bounded-${i}` }))
    const first = tasksService.startQueuedTasks()
    try {
      for (let i = 0; i < 100 && starts < 2; i++) await Bun.sleep(1)
      expect(starts).toBe(2)
      await tasksService.startQueuedTasks()
      await tasksService.runTask('bounded-7')
      expect(starts).toBe(2)
      expect((await taskRepository.findById('bounded-7'))?.status).toBe('queued')
    } finally { blocked.resolve(); await first }
    await tasksService.startQueuedTasks()
    expect(starts).toBe(4)
  })

  test('a slow provider operation keeps its lease alive and releases it after settlement', async () => {
    const { tasksService, taskRepository } = createService({
      start: async () => { await Bun.sleep(1400); return { status: 'submitted', externalTaskId: 'fake-slow' } },
      poll: async () => ({ status: 'pending' }),
    }, undefined, undefined, undefined, { leaseSeconds: 1 })
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    const settled = await tasksService.runTask(task.id)
    expect(settled.externalTaskId).toBe('fake-slow')
    const stored = await taskRepository.findById(task.id)
    expect(getTaskExecutionBinding(stored!).lease).toBeUndefined()
  })

  test('concurrent direct starts submit a queued task only once', async () => {
    let starts = 0
    const { tasksService } = createService({
      start: async () => { starts++; return { status: 'submitted', externalTaskId: 'fake-external' } },
      poll: async () => ({ status: 'pending' }),
    })
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    await Promise.all(Array.from({ length: 10 }, () => tasksService.runTask(task.id)))
    expect(starts).toBe(1)
  })

  test.each(['pending', 'failed', 'transport-error'] as const)('cancellation survives late %s polling results', async outcome => {
    const entered = Promise.withResolvers<void>()
    const blocked = Promise.withResolvers<void>()
    const { tasksService, taskRepository, publishedStatuses } = createService({
      start: async () => ({ status: 'submitted', externalTaskId: 'fake-external' }),
      poll: async () => {
        entered.resolve(); await blocked.promise
        if (outcome === 'transport-error') throw new Error('synthetic transport failure')
        return outcome === 'pending' ? { status: 'pending' } : { status: 'failed', code: 'SYNTHETIC', message: 'synthetic' }
      },
      cancel: async () => { throw new Error('synthetic remote cancellation failure') },
    })
    const task = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    const running = await tasksService.runTask(task.id)
    taskRepository.seedTask({ ...running, nextRetryAt: undefined })
    const polling = tasksService.pollAsyncTasks()
    await entered.promise
    try { await tasksService.cancelTask('account', task.id) }
    finally { blocked.resolve(); await polling }
    expect((await taskRepository.findById(task.id))?.status).toBe('cancelled')
    const cancellation = publishedStatuses.findIndex(event => event.status === 'cancelled')
    expect(cancellation).toBeGreaterThanOrEqual(0)
    expect(publishedStatuses.slice(cancellation).every(event => event.status === 'cancelled')).toBe(true)
  })

  test('announces each task as it settles rather than once the whole batch is done', async () => {
    const blocked = Promise.withResolvers<void>()
    const provider: TaskProvider = {
      poll: async () => ({ code: 'UNUSED', message: 'sync tasks never poll', status: 'failed' }),
      start: async (task) => {
        if (task.id === 'task_first') await blocked.promise
        return {
          output: {
            resources: [
              {
                id: `${task.id}:image:0`,
                index: 0,
                kind: 'image' as const,
                role: 'generated_image' as const,
                url: `mina://tasks/${task.id}/outputs/0.png`,
              },
            ],
            variables: {},
          },
          status: 'succeeded' as const,
        }
      },
    }
    const { publishedStatuses, taskRepository, tasksService } = createService(provider)
    taskRepository.seedTask(taskRecord({
      accountId: 'account',
      config: imageConfig(),
      createdAt: '2026-06-18T00:00:00.000Z',
      id: 'task_first',
    }))
    taskRepository.seedTask(taskRecord({
      accountId: 'account',
      config: imageConfig(),
      createdAt: '2026-06-18T00:00:01.000Z',
      id: 'task_second',
    }))

    const work = tasksService.startQueuedTasks()
    try {
      for (let i = 0; i < 100 && !publishedStatuses.length; i++) await Bun.sleep(1)
      expect(publishedStatuses).toEqual([{ status: 'succeeded', taskId: 'task_second' }])
    } finally { blocked.resolve(); await work }
    expect(publishedStatuses).toEqual([
      { status: 'succeeded', taskId: 'task_second' },
      { status: 'succeeded', taskId: 'task_first' },
    ])
  })

  test('cancelling a task announces its terminal status', async () => {
    const { publishedStatuses, taskRepository, tasksService } = createService()
    taskRepository.seedTask(taskRecord({ accountId: 'account', config: imageConfig(), id: 'task_cancel' }))

    await tasksService.cancelTask('account', 'task_cancel')

    expect(publishedStatuses).toEqual([{ status: 'cancelled', taskId: 'task_cancel' }])
    expect((await taskRepository.findById('task_cancel'))?.status).toBe('cancelled')
  })

  test('running tasks past their expiry are failed and refunded even though no claim query reaches them', async () => {
    const billingRepository = new FakeBillingRepository({ account: 100 })
    const billingService = new BillingService(billingRepository, {
      getStorageOverview: async () => ({
        planName: 'Test',
        quotaBytes: 0,
        usedBytes: 0,
      }),
    })
    const { publishedStatuses, taskRepository, tasksService } = createService(undefined, billingService)
    const created = await tasksService.createTask({ accountId: 'account', config: imageConfig() })
    // A sync task whose process died mid provider call: still `running`, never submitted, so the
    // async polling claim (which needs a provider task id) can never see it again.
    taskRepository.seedTask({
      ...created,
      expiresAt: '2026-06-18T00:00:00.000Z',
      startedAt: '2026-06-17T00:00:00.000Z',
      status: 'running',
      updatedAt: '2026-06-17T00:00:00.000Z',
    })

    const [expired] = await tasksService.failExpiredTasks()

    expect(expired?.status).toBe('failed')
    expect(expired?.error).toMatchObject({ code: 'TASK_EXPIRED' })
    expect(publishedStatuses).toEqual([{ status: 'failed', taskId: created.id }])
    const transactions = await billingRepository.listTransactions({ accountId: 'account', limit: 10 })
    expect(transactions.items.map((item) => item.type).toSorted()).toEqual(['task_hold', 'task_refund'])
  })

  test('a task still inside its expiry window is left alone', async () => {
    const { taskRepository, tasksService } = createService()
    taskRepository.seedTask(taskRecord({
      accountId: 'account',
      config: imageConfig(),
      id: 'task_live',
      status: 'running',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }))

    expect(await tasksService.failExpiredTasks()).toEqual([])
    expect((await taskRepository.findById('task_live'))?.status).toBe('running')
  })
})
