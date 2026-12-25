/** Child Host exits with one task at each crash point and no plugin or SQLite teardown. */
import { Context } from '@deepseek-ai/cordis'
import { MEDIA_MIGRATIONS, Config as MediaConfig } from '@hua/media-store'
import { Store } from '../../../media/media-store/src/store.ts'
import * as tasks from '../src/index.ts'
import { binding, model, origin, reopen, routeResolver, validate } from './fixture.ts'

const [, , path, home, endpoint] = process.argv
if (!path || !home || !endpoint) throw new Error('Expected SQLite path, home and mock endpoint')
const database = reopen(path, home)
database.registerMigrations('media', MEDIA_MIGRATIONS)
const store = new Store(database, home, MediaConfig({}))
const ctx = new Context()
ctx.provide('huaDb', database)
ctx.provide('mediaStore', store)
ctx.provide('connections', {
  select: () => binding,
  selector: { reportSuccess: () => {}, reportFailure: () => {}, release: () => {} },
})
ctx.provide('jobs', {})
ctx.provide('generationRouteResolver', routeResolver)
const enqueue = (idempotencyKey: string) => ctx.genTasks.create({ draft: { model }, origin, source: 'byok', idempotencyKey })
ctx.provide('generation', {
  validate, estimate: () => ({ currency: 'USD', amount: 1, metrics: {} }),
  callers: { resolve: () => ({ poll: () => new Promise<never>(() => {}) }) },
  async submit(_task: unknown, route: { taskId: tasks.GenTask['id']; submissionToken: string }) {
    const task = ctx.genTasks.get(route.taskId)
    if (!task) throw new Error('Missing task')
    const response = await fetch(endpoint + '/' + task.idempotencyKey, { method: 'POST', body: route.submissionToken })
    const receipt: unknown = await response.json()
    if (task.idempotencyKey === 'submitting') {
      enqueue('queued')
      process.exit(0)
    }
    return receipt
  },
})
ctx.on('hua/task/updated', task => {
  if (task.status === 'running') enqueue('downloading')
})
store.importUrl = () => {
  enqueue('submitting')
  return new Promise<never>(() => {})
}
process.exitCode = 1
await ctx.plugin(tasks, { pollBackoffMs: [20] })
enqueue('running')
