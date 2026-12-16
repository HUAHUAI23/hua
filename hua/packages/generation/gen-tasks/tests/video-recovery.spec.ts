import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { request, type IncomingMessage, type RequestOptions } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createMockHttpServer, createTestEnvironment, jsonResponse } from '@hua/test-support'
import { expect, it, vi } from 'vitest'
import * as tasks from '../src/index.ts'
import { connectionId, reopen } from './fixture.ts'
import { videoHost } from './video-host.ts'

// Keep MED's URL, checkpoint and validator handling intact while serving the signed URL on loopback.
const httpsRequest = vi.hoisted(() => vi.fn())
vi.mock('node:https', async original => ({ ...await original<typeof import('node:https')>(), request: httpsRequest }))

async function crashWhileRunning(env: Awaited<ReturnType<typeof createTestEnvironment>>, endpoint: string) {
  await promisify(execFile)(process.execPath, [
    '--import', 'tsx/esm', fileURLToPath(new URL('./video-crash-host.ts', import.meta.url)), env.databasePath, env.home, endpoint,
  ], { timeout: 15_000, env: { ...process.env, HUA_HOME: env.home } })
}

it('reconciles offline Ark completion and resumes a broken video transfer within ten seconds', async () => {
  const env = await createTestEnvironment()
  const http = await createMockHttpServer()
  const path = '/contents/generations/tasks'
  const id = 'cgt-offline'
  const video = Buffer.alloc(5 * 1024 ** 2, 23)
  video.write('0000ftypmp42')
  const offset = 16384
  const etag = '"video-1"'
  const calls: string[] = []
  const folder = join(env.home, 'tmp', 'media-imports')
  let completed = false
  http.route('POST', path, (_req, res) => {
    calls.push('submit')
    jsonResponse(res, { id })
  })
  http.route('GET', path + '/' + id, (_req, res) => {
    calls.push('poll')
    jsonResponse(res, completed
      ? { id, status: 'succeeded', content: { video_url: 'https://media.invalid/output.mp4' } }
      : { id, status: 'running' })
  })
  httpsRequest.mockImplementation((url: URL, options: RequestOptions, callback: (response: IncomingMessage) => void) =>
    request(http.baseUrl + url.pathname, { headers: options.headers, signal: options.signal }, callback))
  http.route('GET', '/output.mp4', async (req, res) => {
    const headers = { etag, 'content-type': 'video/mp4' }
    if (!req.headers.range) {
      calls.push('download')
      res.writeHead(200, { ...headers, 'content-length': video.length })
      res.write(video.subarray(0, offset))
      await vi.waitFor(async () => { expect((await readdir(folder)).some(name => name.endsWith('.json'))).toBe(true) })
      res.destroy()
      return
    }
    calls.push([req.headers.range, req.headers['if-range']].join(' '))
    res.writeHead(206, {
      ...headers, 'content-length': video.length - offset, 'content-range': `bytes ${offset}-${video.length - 1}/${video.length}`,
    })
    res.end(video.subarray(offset))
  })
  env.database.close()
  try {
    await crashWhileRunning(env, http.baseUrl)
    expect(calls).toEqual(['submit'])
    completed = true
    const start = performance.now()
    const { db, ctx, store } = videoHost(env.databasePath, env.home, http.baseUrl)
    try {
      const before = db.read(tx => tx.get('SELECT id,status,provider_task_id FROM gen_tasks'))
      expect(before).toMatchObject({ status: 'running', provider_task_id: id })
      const recovered = vi.fn()
      const settled = vi.fn()
      ctx.on('hua/task/recovered', recovered)
      ctx.on('hua/task/settled', settled)
      await ctx.plugin(tasks, { pollBackoffMs: [20] })
      await vi.waitFor(() => { expect(settled).toHaveBeenCalledOnce() }, { timeout: 10_000 })
      expect(performance.now() - start).toBeLessThan(10_000)
      expect(recovered).toHaveBeenCalledWith(before?.id, 'running')
      const [task] = ctx.genTasks.list()
      expect(task).toMatchObject({ id: before?.id, status: 'succeeded', attempt: 1, connectionId, providerTaskId: id })
      expect(settled).toHaveBeenCalledWith(task, 'downloading')
      expect(calls).toEqual(['submit', 'poll', 'download', `bytes=${offset}- ${etag}`])
      const output = task?.resources[0]
      if (!task || !output) throw new Error('Missing video output')
      expect(db.read(tx => tx.all('SELECT task_id,role,media_id,ordinal FROM gen_task_resources'))).toEqual([
        { task_id: before?.id, role: 'output', media_id: output.mediaId, ordinal: 0 },
      ])
      expect(db.read(tx => tx.all("SELECT role,media_id FROM media_runtime_refs WHERE owner_kind='task' AND owner_id=?", [task.id]))).toEqual([
        { role: 'result', media_id: output.mediaId },
      ])
      const sha256 = createHash('sha256').update(video).digest('hex')
      expect(store.get(output.mediaId)).toMatchObject({ mime: 'video/mp4', bytes: video.length, sha256 })
      expect(createHash('sha256').update(await readFile(store.pathFor(output.mediaId))).digest('hex')).toBe(sha256)
      expect(await readdir(folder)).toEqual([])
    } finally {
      await ctx.fiber.dispose()
      db.close()
    }
  } finally {
    await http.cleanup()
    await env.cleanup()
  }
}, 30_000)

it('rebuilds the running video input reference before polling and releases it on settlement', async () => {
  const env = await createTestEnvironment()
  const http = await createMockHttpServer()
  const path = '/contents/generations/tasks'
  const id = 'cgt-reference'
  http.route('POST', path, (_req, res) => { jsonResponse(res, { id }) })
  env.database.close()
  try {
    await crashWhileRunning(env, http.baseUrl)
    const { db, ctx } = videoHost(env.databasePath, env.home, http.baseUrl)
    try {
      const row = db.read(tx => tx.get("SELECT id FROM gen_tasks WHERE status='running'"))
      const media = db.read(tx => tx.get('SELECT id FROM media_objects'))
      if (typeof row?.id !== 'string' || typeof media?.id !== 'string') throw new Error('Missing running task or input')
      const mediaId = media.id
      const keys = [row.id, mediaId]
      const ownership = () => db.read(tx => tx.get(`SELECT
        (SELECT count(*) FROM media_runtime_refs WHERE owner_kind='task' AND owner_id=? AND media_id=?) AS refs,
        unreferenced_since IS NULL AS protected FROM media_local_state WHERE media_id=?`, [...keys, mediaId]))
      const running = ownership()
      const restartAt = Date.now()
      // Lose only the runtime index. The persisted draft remains the source for startup repair.
      db.transaction(tx => {
        tx.run("DELETE FROM media_runtime_refs WHERE owner_kind='task' AND owner_id=? AND media_id=?", keys)
        tx.run('UPDATE media_local_state SET unreferenced_since=? WHERE media_id=?', [Date.now() - 8 * 86_400_000, mediaId])
      })
      // Simulate a GC worker that selected the stale candidate before Host recovery.
      const cutoff = Date.now() - 7 * 86_400_000
      const collect = () => {
        const gc = reopen(env.databasePath, env.home)
        try {
          gc.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
          return gc.transaction(tx => {
            const candidate = tx.get(`SELECT media_id FROM media_local_state
              WHERE media_id=? AND unreferenced_since<=?
              AND NOT EXISTS (SELECT 1 FROM media_runtime_refs WHERE media_id=?)
              AND NOT EXISTS (SELECT 1 FROM media_refs WHERE media_id=? AND deleted_at IS NULL)`,
            [mediaId, cutoff, mediaId, mediaId])
            if (!candidate) return false
            tx.writeSyncable('media_objects', { id: mediaId, status: 'trashed' })
            return true
          })
        } finally {
          gc.close()
        }
      }
      let collected: boolean | undefined
      let recovered: ReturnType<typeof ownership> | undefined
      http.route('GET', path + '/' + id, (_req, res) => {
        recovered = ownership()
        collected = collect()
        jsonResponse(res, { id, status: 'failed' })
      })
      const settled = vi.fn()
      ctx.on('hua/task/settled', settled)
      await ctx.plugin(tasks, { pollBackoffMs: [20] })
      await vi.waitFor(() => { expect(settled).toHaveBeenCalledOnce() }, { timeout: 5000 })
      expect(ctx.genTasks.list()[0]).toMatchObject({ status: 'failed', providerTaskId: id })
      expect(collected).toBe(false)
      expect({ running, recovered, settled: ownership() }).toEqual({
        running: { refs: 1, protected: 1 },
        recovered: { refs: 1, protected: 1 },
        settled: { refs: 0, protected: 0 },
      })
      const since = db.read(tx => tx.get("SELECT unreferenced_since FROM media_local_state WHERE media_id=?", [mediaId]))
      expect(since?.unreferenced_since).toBeGreaterThanOrEqual(restartAt)
      const [failed] = ctx.genTasks.list()
      if (!failed) throw new Error('Missing failed task')
      ctx.genTasks.retry(failed.id)
      expect(ownership()).toEqual({ refs: 1, protected: 1 })
      await ctx.genTasks.cancel(failed.id)
      expect(ctx.genTasks.get(failed.id)?.status).toBe('cancelled')
      expect(ownership()).toEqual({ refs: 0, protected: 0 })
      expect(collect()).toBe(false)
      db.transaction(tx => tx.run('UPDATE media_local_state SET unreferenced_since=? WHERE media_id=?', [cutoff, mediaId]))
      expect(collect()).toBe(true)
    } finally {
      await ctx.fiber.dispose()
      db.close()
    }
  } finally {
    await http.cleanup()
    await env.cleanup()
  }
}, 25_000)
