/** Exit after the provider ID is durable, without running Host or SQLite cleanup. */
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as tasks from '../src/index.ts'
import { origin } from './fixture.ts'
import { model, videoHost } from './video-host.ts'

const [, , path, home, endpoint] = process.argv
if (!path || !home || !endpoint) throw new Error('Expected SQLite path, home and mock endpoint')
const { ctx, store } = videoHost(path, home, endpoint)
const file = join(home, 'input.mp4')
const bytes = Buffer.alloc(5 * 1024 ** 2, 17)
bytes.write('0000ftypmp42')
await writeFile(file, bytes)
const input = await store.importFile(file, { purpose: 'upload' })
process.exitCode = 1
ctx.on('hua/task/updated', task => {
  if (task.status === 'running') process.exit(0)
})
await ctx.plugin(tasks, { pollBackoffMs: [20] })
ctx.genTasks.create({
  origin, source: 'byok', idempotencyKey: 'seedance',
  draft: {
    model, params: { prompt: '海浪拍打礁石', durationSeconds: 5 },
    media: [{ kind: 'video', role: 'reference', mediaObjectId: input.id, metadata: { durationSeconds: 5 } }],
  },
})
