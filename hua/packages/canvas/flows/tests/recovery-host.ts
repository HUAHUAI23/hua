/** SQLite-backed canvas, generation tasks and flows with a controllable provider. */
import type { Context } from '@deepseek-ai/cordis'
import * as canvas from '@hua/canvas-yjs'
import type { HuaDb } from '@hua/db'
import * as tasks from '@hua/gen-tasks'
import { newConnectionId, type ConnectionId } from '@hua/ids'
import * as media from '@hua/media-store'
import { binding, routeResolver, validate } from '../../../generation/gen-tasks/tests/fixture.ts'
import * as flows from '../src/index.ts'

export async function installHost(ctx: Context, database: HuaDb, caller: Pick<tasks.TaskCaller, 'poll' | 'cancel'>,
  submit: tasks.GenTaskDependencies['submit']) {
  ctx.provide('huaDb', database)
  ctx.provide('jobs', {})
  const backup = { ...binding, id: newConnectionId() }
  const select: tasks.GenTaskDependencies['selectConnection'] = request =>
    request.excludedConnectionIds?.includes(binding.id) ? backup : binding
  ctx.provide('connections', {
    resolveSource: () => 'byok',
    select, list: () => [binding, backup],
    selector: { reportSuccess() {}, reportFailure() {}, release() {} },
  })
  ctx.provide('generationRouteResolver', {
    resolve(connection: { id: ConnectionId }, taskId: string, token: string) {
      return { ...routeResolver.resolve(connection, taskId, token), connectionId: connection.id }
    },
  })
  ctx.provide('generation', {
    validate, estimate: () => ({ currency: 'USD', amount: 1, metrics: {} }),
    spec: () => ({ kind: 'image', capabilities: { outputKind: 'image', maxInputImages: 1, supportsReferenceImages: true } }),
    callers: { resolve: () => caller }, submit,
  })
  await ctx.plugin(media)
  await ctx.plugin(canvas)
  await ctx.plugin(tasks, { pollBackoffMs: [20] })
  await ctx.plugin(flows)
}
