import { fork } from 'node:child_process'
import { once } from 'node:events'
import { dirname } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { CanvasNode } from '@hua/contracts'
import { Config as DbConfig, type HuaDatabase, openTestDatabase, resolveConfig, restoreDatabase } from '@hua/db'
import type { GenTaskDependencies } from '@hua/gen-tasks'
import { RetryableSubmissionRejection } from '@hua/generation'
import { newNodeId } from '@hua/ids'
import { expect, it, vi } from 'vitest'
import { binding, model, reopen } from '../../../generation/gen-tasks/tests/fixture.ts'
import { FlowStore } from '../src/store.ts'
import { installHost } from './recovery-host.ts'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const result = { status: 'succeeded', outputs: [{ url: `data:image/png;base64,${png}` }] } as const

async function killDuringCancellation(path: string, phase: 'queued' | 'running') {
  const child = fork(new URL('./crash-host.ts', import.meta.url), [path, phase], {
    execArgv: ['--import', 'tsx/esm'], timeout: 15_000, killSignal: 'SIGKILL',
  })
  let ready = false
  child.once('message', message => {
    ready = message === 'cancel-requested'
    child.kill('SIGKILL')
  })
  expect(await once(child, 'exit')).toEqual([null, 'SIGKILL'])
  expect(ready).toBe(phase === 'running')
  expect(child.killed).toBe(phase === 'running')
}

async function backupInterruptedRuns(database: HuaDatabase, submit: GenTaskDependencies['submit']) {
  const original = new Context()
  const origin = { author: 'person', clientId: 'test' } as const
  const groupId = newNodeId()
  const frame = { position: { x: 0, y: 0 } }
  const nodes: CanvasNode[] = [
    { id: groupId, createdBy: 'person', frame, data: { nodeType: 'node_group', title: 'Group' } },
    ...Array.from({ length: 5 }, (_, index): CanvasNode => ({
      id: newNodeId(), createdBy: 'person', frame: { ...frame, parentId: groupId },
      data: {
        nodeType: 'image_generation', title: 'Image', prompt: String(index), model,
        params: {}, mediaSlots: {}, mediaView: { versions: [] },
      },
    })),
  ]
  try {
    await installHost(original, database, {}, submit)
    const canvasId = original.canvas.create({ title: 'Restore' }).id
    original.canvasYjs.transact(canvasId, origin, nodes.map(node => ({ kind: 'write_node', node })))
    const group = original.flows.run(canvasId, { groupId }, origin)
    const queued = original.flows.status(group.id).nodes.find(node => node.status === 'queued')
    if (!queued) throw new Error('Expected a fifth member outside the concurrency limit')
    expect(original.genTasks.list()).toHaveLength(4)
    // A separate run interrupted between reserving a member and creating its task.
    const unbound = new FlowStore(database).start(canvasId, origin, { nodeId: queued.nodeId })
    const backup = database.backup()
    await vi.waitFor(() => { expect(original.flows.status(group.id).status).toBe('cancelled') })
    expect(submit).toHaveBeenCalledTimes(5)
    return { runId: group.id, unbound, backup }
  } finally {
    await original.fiber.dispose()
    database.close()
  }
}

it('keeps queued and unbound members unknown across both restore and restart', async () => {
  const { database, path, cleanup } = openTestDatabase()
  const home = dirname(path)
  vi.stubEnv('HUA_HOME', home)
  const submit = vi.fn<GenTaskDependencies['submit']>().mockResolvedValue({ status: 'cancelled' })
  try {
    const snapshot = await backupInterruptedRuns(database, submit)
    restoreDatabase(resolveConfig(DbConfig({ path }), { HUA_HOME: home }), snapshot.backup)
    submit.mockClear()
    for (let start = 0; start < 2; start++) {
      const db = reopen(path, home)
      const ctx = new Context()
      try {
        await installHost(ctx, db, {}, submit)
        expect(submit).not.toHaveBeenCalled()
        expect(ctx.genTasks.list().map(task => task.status)).toEqual(Array<string>(4).fill('unknown'))
        const group = ctx.flows.status(snapshot.runId)
        expect(group.status).toBe('unknown')
        expect(group.nodes.map(node => node.status)).toEqual(Array<string>(5).fill('unknown'))
        expect(ctx.flows.status(snapshot.unbound)).toMatchObject({ status: 'unknown', nodes: [{ status: 'unknown' }] })
      } finally {
        await ctx.fiber.dispose()
        db.close()
      }
    }
  } finally {
    vi.unstubAllEnvs()
    cleanup()
  }
})

it('resumes A → B after a Host kill, while the cancelled invocation never submits B', async () => {
  const fixture = openTestDatabase()
  fixture.database.close()
  const home = dirname(fixture.path)
  vi.stubEnv('HUA_HOME', home)
  try {
    await killDuringCancellation(fixture.path, 'running')
    const db = reopen(fixture.path, home)
    const ctx = new Context()
    try {
      const store = new FlowStore(db)
      const runs = store.active()
      expect(runs).toHaveLength(2)
      const run = runs.find(view => !store.cancellationRequested(view.id))
      const stopped = runs.find(view => store.cancellationRequested(view.id))
      const [a, b] = run?.nodes ?? []
      const cancelled = stopped?.nodes[0]
      if (!run || !stopped || !a?.genTaskId || !b || !cancelled?.genTaskId) throw new Error('Missing interrupted runs')
      expect(run.nodes.map(node => node.status)).toEqual(['running', 'queued'])
      expect(stopped.nodes.map(node => node.status)).toEqual(['running', 'cancelled'])

      const recovered = vi.fn()
      ctx.on('hua/task/recovered', recovered)
      const submit = vi.fn<GenTaskDependencies['submit']>().mockResolvedValue(result)
      const cancel = vi.fn(async () => {})
      const resume = Promise.withResolvers<typeof result>()
      await installHost(ctx, db, {
        async poll(_task, route) {
          if (!route.providerTaskId) throw new Error('Missing remote ID')
          return { ...await resume.promise, providerTaskId: route.providerTaskId }
        },
        cancel,
      }, submit)
      expect(recovered).toHaveBeenCalledWith(a.genTaskId, 'running')
      expect(recovered).toHaveBeenCalledWith(cancelled.genTaskId, 'running')
      await vi.waitFor(() => { expect(ctx.flows.status(stopped.id).status).toBe('cancelled') })
      expect(cancel).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ taskId: cancelled.genTaskId }))
      expect(submit).not.toHaveBeenCalled()
      resume.resolve(result)
      await vi.waitFor(() => { expect(ctx.flows.status(run.id).status).toBe('succeeded') }, { timeout: 5_000 })
      expect(submit).toHaveBeenCalledOnce()
      const output = ctx.flows.effectiveOutput(run.canvasId, a.nodeId)?.[0]
      expect(output).toBeDefined()
      const tasks = ctx.genTasks.list()
      expect(tasks).toHaveLength(3)
      expect(tasks.find(task => task.id === a.genTaskId)).toMatchObject({
        status: 'succeeded', attempt: 1, idempotencyKey: `${run.id}:${a.nodeId}`,
      })
      expect(tasks.find(task => task.origin.nodeId === b.nodeId)).toMatchObject({
        status: 'succeeded', attempt: 1, idempotencyKey: `${run.id}:${b.nodeId}`,
        draft: { media: [{ mediaObjectId: output }] },
      })
      expect(ctx.flows.status(stopped.id).nodes.map(node => node.status)).toEqual(['cancelled', 'cancelled'])
    } finally {
      await ctx.fiber.dispose()
      db.close()
    }
  } finally {
    vi.unstubAllEnvs()
    fixture.cleanup()
  }
}, 30_000)

it('never submits a queued task killed immediately after committing flow cancellation', async () => {
  const fixture = openTestDatabase()
  fixture.database.close()
  const home = dirname(fixture.path)
  vi.stubEnv('HUA_HOME', home)
  try {
    await killDuringCancellation(fixture.path, 'queued')
    const db = reopen(fixture.path, home)
    const ctx = new Context()
    try {
      const store = new FlowStore(db)
      const [run] = store.active()
      const taskId = run?.nodes[0]?.genTaskId
      if (!run || !taskId) throw new Error('Missing interrupted task')
      expect(store.cancellationRequested(run.id)).toBe(true)
      const recovered = vi.fn()
      ctx.on('hua/task/recovered', recovered)
      const submit = vi.fn<GenTaskDependencies['submit']>().mockResolvedValue({ status: 'running', providerTaskId: 'remote' })
      const cancel = vi.fn(async () => {})
      await installHost(ctx, db, { cancel }, submit)
      expect(recovered).toHaveBeenCalledWith(taskId, 'queued')
      await vi.waitFor(() => { expect(ctx.flows.status(run.id).status).toBe('cancelled') })
      expect(submit).not.toHaveBeenCalled()
      expect(cancel).not.toHaveBeenCalled()
      expect(ctx.genTasks.get(taskId)).toMatchObject({ status: 'cancelled', attempt: 0 })
      expect(ctx.flows.status(run.id).nodes.map(node => node.status)).toEqual(['cancelled', 'cancelled'])
    } finally {
      await ctx.fiber.dispose()
      db.close()
    }
  } finally {
    vi.unstubAllEnvs()
    fixture.cleanup()
  }
}, 30_000)

it.each(['rejected', 'accepted', 'unknown'] as const)(
  'reconciles a %s submission after cancellation without sending to the backup connection',
  async outcome => {
    const fixture = openTestDatabase()
    vi.stubEnv('HUA_HOME', dirname(fixture.path))
    const ctx = new Context()
    try {
      const receipt = Promise.withResolvers<Awaited<ReturnType<GenTaskDependencies['submit']>>>()
      const accepted = { status: 'running', providerTaskId: 'remote' } as const
      const submit = vi.fn<GenTaskDependencies['submit']>()
        .mockImplementationOnce(() => receipt.promise)
        .mockResolvedValue(accepted)
      const cancel = vi.fn(async () => {})
      await installHost(ctx, fixture.database, { cancel, poll: async () => accepted }, submit)
      const origin = { author: 'person', clientId: 'test' } as const
      const canvasId = ctx.canvas.create({ title: 'Cancellation' }).id
      const nodeId = newNodeId()
      ctx.canvasYjs.transact(canvasId, origin, [{
        kind: 'write_node', node: {
          id: nodeId, createdBy: 'person', frame: { position: { x: 0, y: 0 } },
          data: {
            nodeType: 'image_generation', title: 'Image', prompt: 'A', model,
            params: {}, mediaSlots: {}, mediaView: { versions: [] },
          },
        },
      }])
      const run = ctx.flows.run(canvasId, { nodeId }, origin)
      await vi.waitFor(() => { expect(submit).toHaveBeenCalledOnce() })
      await ctx.flows.cancel(run.id)
      expect(ctx.genTasks.list()[0]?.status).toBe('submitting')
      expect(cancel).not.toHaveBeenCalled()
      if (outcome === 'rejected') receipt.reject(new RetryableSubmissionRejection('rejected before acceptance'))
      else if (outcome === 'unknown') receipt.reject(new Error('connection lost'))
      else receipt.resolve(accepted)
      const status = outcome === 'unknown' ? 'unknown' : 'cancelled'
      await vi.waitFor(() => { expect(ctx.flows.status(run.id).status).toBe(status) })
      expect(submit.mock.calls.map(([, route]) => route.connectionId)).toEqual([binding.id])
      expect(ctx.genTasks.list()).toMatchObject([{ status, attempt: 1, connectionId: binding.id }])
      expect(cancel).toHaveBeenCalledTimes(outcome === 'accepted' ? 1 : 0)
    } finally {
      await ctx.fiber.dispose()
      vi.unstubAllEnvs()
      fixture.cleanup()
    }
  },
)
