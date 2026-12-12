import { describe, expect, test } from 'bun:test'
import type { AppLogger } from '../lib/logger/logger'
import type { TasksService } from '../modules/tasks/tasks.service'
import type { WorkflowsService } from '../modules/workflows/workflows.service'
import { BackgroundTaskScheduler } from './background-scheduler'

const until = async (ready: () => boolean) => {
  for (let i = 0; i < 100 && !ready(); i++) await Bun.sleep(1)
  expect(ready()).toBe(true)
}

const scenario = (overrides: { start?: () => Promise<unknown>; workflow?: () => Promise<unknown>; knowledge?: () => Promise<void> } = {}) => {
  const counts = { start: 0, poll: 0, expiry: 0, chat: 0, workflow: 0, uploads: 0, storage: 0 }
  let now = 1_000_000
  const scheduler = new BackgroundTaskScheduler({
    cronPattern: '*/5 * * * * *',
    now: () => now,
    ...(overrides.knowledge ? { knowledgeTasks: { reconcile: overrides.knowledge } } : {}),
    tasksService: {
      startQueuedTasks: async () => { counts.start++; return overrides.start?.() ?? [] },
      pollAsyncTasks: async () => { counts.poll++; return [] },
      failExpiredTasks: async () => { counts.expiry++; return [] },
    } as unknown as TasksService,
    workflowsService: {
      reconcileRunningRuns: async () => { counts.workflow++; return overrides.workflow?.() ?? [] },
    } as unknown as WorkflowsService,
    chatService: { reconcileAssistantRuns: async () => { counts.chat++; return 0 } },
    mediaObjectService: { cleanupExpiredUploading: async () => { counts.uploads++ } },
    storageLifecycleService: { sweep: async () => { counts.storage++ } },
    logger: { error: () => {}, info: () => {}, warn: () => {} } as unknown as AppLogger,
  })
  return { scheduler, counts, advance: (ms: number) => { now += ms } }
}

describe('BackgroundTaskScheduler', () => {
  test('knowledge recovery is serialized, preserves other polling and participates in drain', async () => {
    const blocked = Promise.withResolvers<void>(); let scans = 0
    const { scheduler, counts } = scenario({ knowledge: async () => { scans++; await blocked.promise } })
    const first = scheduler.tick(); await until(() => scans === 1)
    try {
      await scheduler.tick(); expect(scans).toBe(1); expect(counts.poll).toBe(2)
      expect(await scheduler.drain(5)).toBe(false)
      await scheduler.tick(); expect(scans).toBe(1)
    } finally { blocked.resolve(); await first }
    expect(await scheduler.drain(100)).toBe(true)
  })
  test('stop also prevents phases queued in the current microtask from claiming work', async () => {
    const { scheduler, counts } = scenario()
    const tick = scheduler.tick()
    scheduler.stop()
    await tick
    expect(Object.values(counts).every(count => count === 0)).toBe(true)
  })

  test('slow submission does not block polling, expiry or recovery; cleanup waits for producers', async () => {
    const blocked = Promise.withResolvers<void>()
    const { scheduler, counts } = scenario({ start: () => blocked.promise })
    const tick = scheduler.tick()
    await until(() => counts.chat === 1)
    try {
      expect(counts.poll).toBe(1)
      expect(counts.expiry).toBe(1)
      expect(counts.workflow).toBe(1)
      expect(counts.storage).toBe(0)
    } finally { blocked.resolve(); await tick }
    expect(counts.storage).toBe(1)
  })

  test('recovery phases cannot overlap and do not block a later polling tick', async () => {
    const blocked = Promise.withResolvers<void>()
    const { scheduler, counts } = scenario({ workflow: () => blocked.promise })
    const first = scheduler.tick()
    await until(() => counts.workflow === 1)
    try {
      await scheduler.tick()
      expect(counts.workflow).toBe(1)
      expect(counts.poll).toBe(2)
      expect(counts.chat).toBe(2)
      expect(counts.storage).toBe(0)
    } finally { blocked.resolve(); await first }
  })

  test('one failing phase does not prevent others from running', async () => {
    const { scheduler, counts } = scenario({ start: async () => { throw new Error('synthetic failure') } })
    await scheduler.tick()
    expect(counts).toEqual({ start: 1, poll: 1, expiry: 1, chat: 1, workflow: 1, uploads: 1, storage: 1 })
  })

  test('storage sweep runs on its own cadence and stopping prevents new work', async () => {
    const { scheduler, counts, advance } = scenario()
    await scheduler.tick()
    await scheduler.tick()
    expect(counts.storage).toBe(1)
    advance(300_000)
    await scheduler.tick()
    expect(counts.storage).toBe(2)
    scheduler.stop()
    await scheduler.tick()
    expect(counts.start).toBe(3)
  })

  test('shutdown drain is bounded and does not start cleanup after stop', async () => {
    const blocked = Promise.withResolvers<void>()
    const { scheduler, counts } = scenario({ start: () => blocked.promise })
    const tick = scheduler.tick()
    await until(() => counts.start === 1)
    try { expect(await scheduler.drain(5)).toBe(false) }
    finally { blocked.resolve(); await tick }
    expect(await scheduler.drain(100)).toBe(true)
    expect(counts.storage).toBe(0)
  })
})
