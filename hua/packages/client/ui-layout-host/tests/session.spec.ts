import { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { apply } from '@hua/canvas-yjs'
import { openTestDatabase } from '@hua/db'
import { expect, it, onTestFinished } from 'vitest'
import { CanvasSessionRemoteController } from '../src/index.ts'

it('binds before creation, shares concurrent opens and recovers a failed creation with the same ID', async () => {
  const database = openTestDatabase()
  const context = Object.assign(new Context(), { huaDb: database.database })
  onTestFinished(async () => {
    await context.fiber.dispose()
    database.cleanup()
  })
  apply(context, { snapshotUpdateThreshold: 50, snapshotIdleMs: 30000, maxFrameBytes: 1_048_576, ackTimeoutMs: 30_000 })
  const canvas = context.canvas
  const attempts: SessionId[] = []
  let exists = false
  context.provide('sessionController', {
    resolveAgent: async () => exists ? { agent: {} } : { error: { code: 'session/not-found' } },
    create: async ({ sessionId }: { sessionId: SessionId }) => {
      expect(canvas.list()[0]?.sessionId).toBe(sessionId)
      attempts.push(sessionId)
      if (attempts.length === 1) throw new Error('Creation failed')
      exists = true
      return { sessionId }
    },
  })
  const remote = new CanvasSessionRemoteController(context)
  const { id } = canvas.create({ title: 'Session' })
  const open = () => remote.ensureMainSession({ canvasId: id }, new AbortController().signal)
  expect(canvas.list()[0]?.sessionId).toBeUndefined()
  await expect(open()).rejects.toThrow('Creation failed')
  const bound = canvas.list()[0]?.sessionId
  expect(bound).toBeDefined()
  expect(await Promise.all([open(), open()])).toEqual([{ sessionId: bound }, { sessionId: bound }])
  expect(await open()).toEqual({ sessionId: bound })
  expect(attempts).toEqual([bound, bound])
})
