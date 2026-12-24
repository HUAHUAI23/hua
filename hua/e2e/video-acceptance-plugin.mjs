/** Acceptance profile only. Let the installed-package check derive a cover and tail frame and compose a short through the installed Host. */
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { newProjectId } from '../packages/foundation/ids/lib/index.js'

export const inject = ['mediaStore', 'mediaDerive', 'ffmpeg', 'compose']

const OWNER = 'package_acceptance'

/** Two identical hard-cut seconds, then a dissolve. Only the first second carries the caption. */
function editList(mediaId, caption) {
  const clip = dissolveMs => ({ mediaId, inMs: 0, outMs: 1000, audio: 'keep', dissolveMs })
  return {
    version: 1, clips: [clip(0), clip(300), clip(0)], tracks: [],
    captions: [{ startMs: 0, endMs: 900, text: caption }],
    output: { size: '1920x1080', fps: 30, format: 'mp4' },
  }
}

async function verify(ctx, projectId, { mediaId, caption }) {
  const { ffmpeg, version } = ctx.ffmpeg.resolve()
  const cover = await ctx.mediaDerive.derive(mediaId, { kind: 'poster' })
  const tail = await ctx.mediaDerive.derive(mediaId, { kind: 'tail_frame' })
  ctx.mediaStore.ref(mediaId, { kind: OWNER, id: projectId, role: 'input' })
  let task = await ctx.compose.create(projectId, editList(mediaId, caption), { author: 'person' }, randomUUID())
  const deadline = Date.now() + 150_000
  while (task.status === 'queued' || task.status === 'running') {
    if (Date.now() > deadline) throw new Error(`Compose did not settle: ${JSON.stringify(task)}`)
    await delay(250)
    task = ctx.compose.get(projectId, task.taskId)
  }
  if (task.status !== 'succeeded') throw new Error(`Compose failed: ${JSON.stringify(task)}`)
  return {
    ffmpeg, version,
    cover: Buffer.from(cover.bytes).toString('base64'), tailFrame: Buffer.from(tail.bytes).toString('base64'),
    durationMs: task.durationMs, outputMediaId: task.outputMediaId,
  }
}

export async function apply(ctx) {
  const { HUA_HOME: home, HUA_MODEL_MODE: mode } = process.env
  if (mode !== 'mock' || !home) throw new Error('Expected an isolated acceptance profile')
  const projectId = newProjectId()
  ctx.effect(() => ctx.mediaStore.registerOwnerKind(OWNER, 'local'), 'acceptance media references')
  ctx.effect(() => ctx.mediaStore.registerOwnerScope(OWNER, () => projectId), 'acceptance media scope')
  const token = randomUUID()
  const server = createServer((request, response) => {
    void (async () => {
      if (request.method !== 'POST' || request.headers.authorization !== `Bearer ${token}`) {
        response.writeHead(403).end()
        return
      }
      let body = ''
      for await (const chunk of request.setEncoding('utf8')) body += chunk
      const result = await verify(ctx, projectId, JSON.parse(body))
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result))
    })().catch(error => {
      // The acceptance log needs the FFmpeg cause that product errors keep out of the interface.
      const details = []
      for (let cause = error; cause instanceof Error; cause = cause.cause) details.push(cause.stack ?? cause.message)
      response.writeHead(500).end(details.join('\nCaused by: '))
    })
  })
  ctx.effect(() => () => { server.closeAllConnections(); server.close() }, 'acceptance control server')
  await new Promise((resolve, reject) => { server.once('error', reject).listen(0, '127.0.0.1', resolve) })
  await writeFile(join(home, 'video-acceptance.json'), JSON.stringify({ port: server.address().port, token }), { mode: 0o600 })
}
