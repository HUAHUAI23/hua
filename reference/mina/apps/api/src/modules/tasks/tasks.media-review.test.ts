import { describe, expect, test } from 'bun:test'
import type { TaskConfig } from '@mina/contracts/modules/tasks'

import {
  FakeBillingRepository,
  FakeMediaObjectRepository,
  FakeObjectStorage,
  FakePricingRepository,
  FakeTaskEventLog,
  FakeTaskRepository,
} from '../../test/doubles'
import { standaloneProviderRouter } from '../../test/doubles/tasks/standalone-provider-router'
import { BillingService } from '../billing/billing.service'
import { MediaObjectService } from '../media/media-object.service'
import { PricingService } from '../pricing/pricing.service'
import { getTaskExecutionBinding } from './execution-binding'
import { ModelRegistry } from './models/model-registry'
import { registerTaskModels } from './models/register-models'
import { OutputPostProcessor } from './output/output-post-processor'
import { TaskOutputFinalizer } from './output/task-output-finalizer'
import { DeterministicVideoFrameGenerator } from './output/video-frame-generator'
import type { TaskMediaReview, TaskReviewCheck } from './task-media-review.port'
import { TasksService } from './tasks.service'

const videoConfig: TaskConfig = {
  kind: 'video_generation',
  provider: 'dev',
  model: 'dev-video',
  prompt: 'video',
  media: { inputImages: [], referenceImages: [], referenceAudios: [], referenceVideos: [] },
  params: { durationSeconds: 2, outputLastFrame: false, resolution: '720p' },
}

const setup = (plan: string | undefined, credits = 100) => {
  const review = {
    check: { state: 'pending', total: 2, ready: 1 } as TaskReviewCheck,
    attached: [] as string[],
    planned: [] as Array<{ workflowId?: string }>,
  }
  const port: TaskMediaReview = {
    plan: async (_task, _parsed, context) => { review.planned.push(context); return plan },
    attach: async task => { review.attached.push(task.id) },
    check: async () => review.check,
    progress: async () => ({ total: 2, ready: 1 }),
    resolve: async task => task,
    accept: async () => undefined,
  }
  const billingRepository = new FakeBillingRepository({ account: credits })
  const billingService = new BillingService(billingRepository, { getStorageOverview: async () => ({ planName: 'Test', quotaBytes: 0, usedBytes: 0 }) })
  const taskRepository = new FakeTaskRepository()
  const modelRegistry = registerTaskModels(new ModelRegistry())
  const mediaObjectService = new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('unused') } })
  const tasksService = new TasksService(
    taskRepository,
    new PricingService(new FakePricingRepository()),
    standaloneProviderRouter(modelRegistry),
    modelRegistry,
    new TaskOutputFinalizer(mediaObjectService),
    new OutputPostProcessor(new DeterministicVideoFrameGenerator(mediaObjectService)),
    new FakeTaskEventLog(),
    billingService,
    undefined,
    undefined,
    undefined,
    { mediaReview: port },
  )
  return { review, tasksService, taskRepository, billingRepository }
}

describe('real-person tasks wait for their media to be registered', () => {
  test('a task needing review is created preparing, keeps its hold, and is never started until it is queued', async () => {
    const subject = setup('volcengine:space-1')
    const created = await subject.tasksService.createTask({ accountId: 'account', config: videoConfig, workflowId: 'canvas_1' })
    expect(created.status).toBe('preparing')
    expect(getTaskExecutionBinding(created).reviewSpace).toBe('volcengine:space-1')
    expect(subject.review.planned).toEqual([{ workflowId: 'canvas_1' }])
    expect(subject.review.attached).toEqual([created.id])
    expect(created.cost.billingHoldId).toBeDefined()

    expect(await subject.tasksService.startQueuedTasks()).toEqual([])
    expect((await subject.tasksService.advancePreparingTasks())[0]?.status).toBe('preparing')
    expect(await subject.tasksService.getTaskForAccountLocalized('account', created.id, 'zh-Hans')).toMatchObject({ status: 'preparing', review: { total: 2, ready: 1 } })

    subject.review.check = { state: 'ready' }
    const stored = subject.taskRepository.listAllForTest().find(task => task.id === created.id)!
    subject.taskRepository.seedTask({ ...stored, nextRetryAt: undefined })
    const [queued] = await subject.tasksService.advancePreparingTasks()
    expect(queued?.status).toBe('queued')
    expect(getTaskExecutionBinding(queued!).reviewSpace).toBe('volcengine:space-1')
    const [started] = await subject.tasksService.startQueuedTasks()
    expect(started?.status).not.toBe('preparing')
  })

  test('a settled registration wakes only its own tasks during the backoff and honors cancellation', async () => {
    const subject = setup('volcengine:space-1', 1_000)
    const create = () => subject.tasksService.createTask({ accountId: 'account', config: videoConfig, workflowId: 'canvas_1' })
    const [a, b, c] = await Promise.all([create(), create(), create()] as const)
    await subject.tasksService.advancePreparingTasks()
    await subject.tasksService.cancelTask('account', c.id)
    subject.review.check = { state: 'ready' }
    await Promise.all([
      subject.tasksService.advancePreparingTasks([a.id, a.id]),
      subject.tasksService.advancePreparingTasks([a.id, c.id]),
    ])
    expect((await subject.tasksService.getTask(a.id)).status).toBe('queued')
    expect((await subject.tasksService.getTask(b.id)).status).toBe('preparing')
    expect((await subject.tasksService.getTask(c.id)).status).toBe('cancelled')
    expect(await subject.tasksService.advancePreparingTasks([a.id, c.id])).toEqual([])
    subject.review.check = { state: 'failed', code: 'MEDIA_REVIEW_REJECTED', message: 'rejected' }
    await subject.tasksService.advancePreparingTasks([b.id])
    expect((await subject.tasksService.getTask(b.id)).status).toBe('failed')
    expect((await subject.billingRepository.findHoldById(b.cost.billingHoldId!))?.status).toBe('released')
  })

  test('a scheduled recovery scan still finds a missed registration during a targeted update', async () => {
    const subject = setup('volcengine:space-1', 1_000)
    const create = () => subject.tasksService.createTask({ accountId: 'account', config: videoConfig, workflowId: 'canvas_1' })
    const [a, b] = await Promise.all([create(), create()] as const)
    subject.review.check = { state: 'ready' }
    const [advanced] = await Promise.all([
      subject.tasksService.advancePreparingTasks([a.id]),
      subject.tasksService.advancePreparingTasks(),
    ])
    expect(advanced.map(task => task.id).sort()).toEqual([a.id, b.id].sort())
    expect((await subject.tasksService.getTask(b.id)).status).toBe('queued')
  })

  test('a task whose media were refused fails with the reason and returns its hold', async () => {
    const subject = setup('volcengine:space-1')
    const created = await subject.tasksService.createTask({ accountId: 'account', config: videoConfig, workflowId: 'canvas_1' })
    subject.review.check = { state: 'failed', code: 'MEDIA_REVIEW_REJECTED', message: '2 refused', params: { count: 2 } }
    const [failed] = await subject.tasksService.advancePreparingTasks()
    expect(failed).toMatchObject({ status: 'failed', error: { code: 'MEDIA_REVIEW_REJECTED', messageKey: 'api_error_media_review_rejected', params: { count: 2 } } })
    expect((await subject.billingRepository.findHoldById(created.cost.billingHoldId!))?.status).toBe('released')
  })

  test('a preparing task can be cancelled', async () => {
    const subject = setup('volcengine:space-1')
    const created = await subject.tasksService.createTask({ accountId: 'account', config: videoConfig, workflowId: 'canvas_1' })
    await subject.tasksService.cancelTask('account', created.id)
    expect((await subject.tasksService.getTask(created.id)).status).toBe('cancelled')
  })

  test('a task that needs no review is created queued as before', async () => {
    const subject = setup(undefined)
    const created = await subject.tasksService.createTask({ accountId: 'account', config: videoConfig, workflowId: 'canvas_1' })
    expect(created.status).toBe('queued')
    expect(subject.review.attached).toEqual([])
  })
})
