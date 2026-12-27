import { ReadableStream } from 'node:stream/web'
import sharp from 'sharp'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { Config as DbConfig, resolveConfig, restoreDatabase } from '@hua/db'
import { createTestEnvironment, createMockHttpServer, jsonResponse } from '@hua/test-support'
import { Config as MediaConfig, MEDIA_MIGRATIONS } from '@hua/media-store'
import type { ProviderStart } from '@hua/provider-callers'
import { Store } from '../../../media/media-store/src/store.ts'
import * as tasks from '../src/index.ts'
import { binding, connectionId, reopen, routeResolver, validate } from './fixture.ts'

it.each(['restart', 'restore'])('handles four interrupted tasks on Host %s without duplicate submissions', async mode => {
  const env = await createTestEnvironment()
  const http = await createMockHttpServer()
  const ctx = new Context()
  const calls: string[] = []
  const receipts = new Map<string, ProviderStart>()
  const url = 'https://fake.invalid/saved.png'
  const result = { status: 'succeeded', outputs: [{ url }] } as const
  for (const key of ['running', 'downloading', 'submitting']) {
    http.route('POST', '/' + key, async (request, response) => {
      calls.push(key)
      let token = ''
      for await (const chunk of request) token += String(chunk)
      const receipt: ProviderStart = key === 'running' ? { status: 'running', providerTaskId: 'remote' } : result
      receipts.set(token, receipt)
      jsonResponse(response, receipt)
    })
  }
  env.database.close()
  try {
    await promisify(execFile)(process.execPath, [
      '--import', 'tsx/esm', fileURLToPath(new URL('./crash-host.ts', import.meta.url)), env.databasePath, env.home, http.baseUrl,
    ], { timeout: 15_000 })
    if (mode === 'restore') {
      const source = reopen(env.databasePath, env.home)
      let backup: string
      try {
        backup = source.backupBeforeUpdate('1.0.0')
      } finally {
        source.close()
      }
      restoreDatabase(resolveConfig(DbConfig({ path: env.databasePath }), { HUA_HOME: env.home }), backup)
    }
    const db = reopen(env.databasePath, env.home)
    try {
      db.registerMigrations('media', MEDIA_MIGRATIONS)
      const before = db.read(tx => tx.all('SELECT id,status,idempotency_key,submission_token FROM gen_tasks'))
      expect(before).toHaveLength(4)
      for (const task of before) expect(task.status).toBe(task.idempotency_key)
      expect(calls).toEqual(['running', 'downloading', 'submitting'])
      const store = new Store(db, env.home, MediaConfig({}))
      db.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
      db.registerBackupTable({ table: 'media_refs', entityType: 'media_ref' })
      const bytes = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer()
      const download = vi.spyOn(store, 'importUrl').mockImplementation((_url, options) => {
        return store.importStream(new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } }), options)
      })
      const recovered = vi.fn()
      const select = vi.fn(() => binding)
      const submit = vi.fn(() => result)
      const queryByToken = vi.fn<NonNullable<tasks.TaskCaller['queryByToken']>>()
        .mockImplementation((_task, route) => Promise.resolve(receipts.get(route.submissionToken)))
      const poll = vi.fn(() => ({ ...result, providerTaskId: 'remote' }))
      ctx.on('hua/task/recovered', recovered)
      ctx.provide('huaDb', db)
      ctx.provide('mediaStore', store)
      ctx.provide('jobs', {})
      ctx.provide('connections', {
        select, list: () => [binding],
        selector: { reportSuccess: () => {}, reportFailure: () => {}, release: () => {} },
      })
      ctx.provide('generationRouteResolver', routeResolver)
      ctx.provide('generation', { validate, submit, callers: { resolve: () => ({ queryByToken, poll }) } })
      await ctx.plugin(tasks)
      if (mode === 'restore') {
        await new Promise(resolve => setImmediate(resolve))
        expect(ctx.genTasks.list({ statuses: ['unknown'] })).toHaveLength(4)
        expect(recovered).not.toHaveBeenCalled()
        expect(select).not.toHaveBeenCalled()
        expect(submit).not.toHaveBeenCalled()
        expect(queryByToken).not.toHaveBeenCalled()
        expect(poll).not.toHaveBeenCalled()
        expect(download).not.toHaveBeenCalled()
        return
      }
      await vi.waitFor(() => { expect(ctx.genTasks.list({ statuses: ['succeeded'] })).toHaveLength(4) })
      expect(recovered).toHaveBeenCalledTimes(4)
      for (const task of before) expect(recovered).toHaveBeenCalledWith(task.id, task.status)
      expect(select).toHaveBeenCalledOnce()
      expect(submit).toHaveBeenCalledOnce()
      expect(queryByToken).toHaveBeenCalledOnce()
      expect(poll).toHaveBeenCalledOnce()
      for (const [status, call] of [['submitting', queryByToken], ['running', poll]] as const) {
        const row = before.find(task => task.status === status)!
        expect(call).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
          connectionId, taskId: row.id, source: 'byok', submissionToken: row.submission_token,
          ...(status === 'running' && { providerTaskId: 'remote' }),
        }))
      }
      expect(download.mock.calls.map(([address]) => address)).toEqual([url, url, url, url])
      for (const task of ctx.genTasks.list()) {
        expect(task).toMatchObject({ connectionId, source: 'byok', attempt: 1 })
        expect(task.resources).toHaveLength(1)
      }
      expect(db.read(tx => tx.all('SELECT task_id FROM gen_task_attempts'))).toHaveLength(4)
      expect(db.read(tx => tx.all('SELECT id FROM gen_tasks WHERE provider_result_json IS NOT NULL'))).toEqual([])
    } finally {
      await ctx.fiber.dispose()
      db.close()
    }
  } finally {
    await http.cleanup()
    await env.cleanup()
  }
}, 20_000)
