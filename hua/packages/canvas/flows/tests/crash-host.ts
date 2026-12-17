/** Interrupt the Host after a durable cancellation, before dispatch or during remote cancellation. */
import { Context } from '@deepseek-ai/cordis'
import type { CanvasNode } from '@hua/contracts'
import { newNodeId } from '@hua/ids'
import { model, reopen } from '../../../generation/gen-tasks/tests/fixture.ts'
import { installHost } from './recovery-host.ts'

const path = process.argv[2]
const home = process.env.HUA_HOME
if (!path || !home) throw new Error('Missing temporary Host directory or database')
const ctx = new Context()
await installHost(ctx, reopen(path, home), {
  poll: () => new Promise<never>(() => {}),
  cancel() {
    process.send?.('cancel-requested')
    return new Promise<never>(() => {})
  },
}, async (_task, route) => {
  if (!route.taskId) throw new Error('Missing task ID')
  return { status: 'running', providerTaskId: route.taskId }
})

const origin = { author: 'person', clientId: 'test' } as const
const canvasId = ctx.canvas.create({ title: 'Recovery' }).id
const groupId = newNodeId()
const frame = { position: { x: 0, y: 0 } }
const a = newNodeId()
const b = newNodeId()
const nodes: CanvasNode[] = [
  { id: groupId, createdBy: 'person', frame, data: { nodeType: 'flow_group', title: 'Group' } },
  ...[a, b].map((id): CanvasNode => ({
    id, createdBy: 'person', frame: { ...frame, parentId: groupId },
    data: {
      nodeType: 'image_generation', title: 'Image', prompt: id === a ? 'A' : 'B',
      model, params: {}, mediaSlots: {}, mediaView: { versions: [] },
    },
  })),
]
ctx.canvasYjs.transact(canvasId, origin, nodes.map(node => ({ kind: 'write_node', node })))
ctx.canvas.apply(canvasId, [{
  op: 'connect', edge: { kind: 'media', source: a, target: b, targetSlot: 'inputImages' },
}], origin)

if (process.argv[3] === 'queued') {
  const run = ctx.flows.run(canvasId, { groupId }, origin)
  void ctx.flows.cancel(run.id)
  // Kill synchronously before either task dispatch or async cancellation can run.
  process.kill(process.pid, 'SIGKILL')
}

const ready = Promise.withResolvers<undefined>()
ctx.on('hua/task/updated', task => {
  if (task.status === 'running' && ctx.genTasks.list({ statuses: ['running'] }).length === 2) ready.resolve(undefined)
})
ctx.flows.run(canvasId, { groupId }, origin)
const cancelled = ctx.flows.run(canvasId, { groupId }, origin)
await ready.promise
await ctx.flows.cancel(cancelled.id)
