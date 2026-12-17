import { fork } from 'node:child_process'
import { once } from 'node:events'
import { dirname } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { openTestDatabase } from '@hua/db'
import type { GenTaskDependencies } from '@hua/gen-tasks'
import { expect, it, vi } from 'vitest'
import { reopen } from '../../../generation/gen-tasks/tests/fixture.ts'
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
  const [, signal] = await once(child, 'exit')
  expect(signal).toBe('SIGKILL')
  expect(ready).toBe(phase === 'running')
  expect(child.killed).toBe(phase === 'running')
}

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
