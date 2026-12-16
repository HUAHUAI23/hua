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
import { connectionId } from './fixture.ts'
import { videoHost } from './video-host.ts'

// Keep MED's URL, checkpoint and validator handling intact while serving the signed URL on loopback.
const httpsRequest = vi.hoisted(() => vi.fn())
vi.mock('node:https', async original => ({ ...await original<typeof import('node:https')>(), request: httpsRequest }))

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
    await promisify(execFile)(process.execPath, [
      '--import', 'tsx/esm', fileURLToPath(new URL('./video-crash-host.ts', import.meta.url)), env.databasePath, env.home, http.baseUrl,
    ], { timeout: 15_000, env: { ...process.env, HUA_HOME: env.home } })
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
      if (!output) throw new Error('Missing video output')
      expect(db.read(tx => tx.all('SELECT task_id,role,media_id,ordinal FROM gen_task_resources'))).toEqual([
        { task_id: before?.id, role: 'output', media_id: output.mediaId, ordinal: 0 },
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
