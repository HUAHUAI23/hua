/** Single image and video node execution on the Host. */
import type { Context } from '@deepseek-ai/cordis'
import type { CanvasOrigin } from '@hua/canvas'
import type {} from '@hua/canvas-yjs'
import { TaskOriginSchema } from '@hua/contracts'
import type { GenTask } from '@hua/gen-tasks'
import type { GenerationTaskDraft } from '@hua/generation'
import type { CanvasId, NodeId } from '@hua/ids'
import { FlowError, type FlowRunId, type FlowRunView, type Flows } from './contract.ts'
import { effectiveOutput, resolveNodeMediaInputs } from './media.ts'
import { SingleNodeStore } from './store.ts'

function taskOrigin(canvasId: CanvasId, nodeId: NodeId, origin: CanvasOrigin) {
  // TSK accepts only identifiable people and Agent calls as billing initiators.
  if (origin.author === 'plan') throw new FlowError('HUA_FLOW_TARGET_INVALID')
  return TaskOriginSchema.parse({
    kind: 'canvas_node', canvasId, nodeId,
    initiator: origin.author === 'person' ? { author: 'person' } : origin,
  })
}

function appendOutput(ctx: Context, run: FlowRunView, task: GenTask): void {
  const node = ctx.canvas.read(run.canvasId).nodes.find(item => item.id === task.origin.nodeId)
  if (!node || !('mediaView' in node.data)) throw new FlowError('HUA_FLOW_TARGET_INVALID')
  const { mediaView } = node.data
  // A restart can replay settlement after the canvas commit but before the run commit.
  if (mediaView.versions.some(version => version.taskId === task.id)) return
  const mediaIds = task.resources.filter(item => item.role === 'output').toSorted((a, b) => a.ordinal - b.ordinal)
    .map(item => item.mediaId)
  if (!mediaIds.length) throw new FlowError('HUA_FLOW_NO_OUTPUT')
  const versions = [...mediaView.versions, { taskId: task.id, mediaIds }]
  ctx.canvasYjs.transact(run.canvasId, { author: 'plan', planRunId: run.id }, [{
    kind: 'write_node', node: { ...node, data: { ...node.data, mediaView: { ...mediaView, versions } } },
  }])
}

function install(ctx: Context): void {
  const store = new SingleNodeStore(ctx.huaDb)
  function publish(id: FlowRunId): void {
    ctx.emit('hua/canvas/run-state', store.status(id))
  }

  function finish(...args: Parameters<SingleNodeStore['finish']>): void {
    if (store.finish(...args)) publish(args[0])
  }

  function settle(run: FlowRunView, task: GenTask): void {
    if (!('nodeId' in run.target) || run.canvasId !== task.origin.canvasId || run.target.nodeId !== task.origin.nodeId ||
        task.idempotencyKey !== `${run.id}:${run.target.nodeId}`) return
    switch (task.status) {
      case 'queued':
      case 'submitting':
      case 'running':
      case 'downloading':
        return
      case 'succeeded':
        try {
          appendOutput(ctx, run, task)
        } catch (error) {
          finish(run.id, 'failed', error instanceof FlowError ? error.code : 'HUA_FLOW_STORAGE_FAILED')
          return
        }
        finish(run.id, 'succeeded')
        break
      case 'failed':
        finish(run.id, 'failed', 'HUA_FLOW_TASK_FAILED')
        break
      case 'cancelled':
      case 'unknown':
        finish(run.id, task.status)
        break
    }
  }

  const flows: Flows = {
    run(canvasId, target, origin) {
      if (!('nodeId' in target)) throw new FlowError('HUA_FLOW_TARGET_INVALID')
      const { nodeId } = target
      const snapshot = ctx.canvas.read(canvasId)
      const data = snapshot.nodes.find(node => node.id === nodeId)?.data
      if (!data || !('mediaView' in data) || !data.model) throw new FlowError('HUA_FLOW_TARGET_INVALID')
      const draft: GenerationTaskDraft = {
        model: data.model, params: { ...data.params, prompt: data.prompt },
        media: resolveNodeMediaInputs(ctx, snapshot, nodeId),
      }
      const owner = taskOrigin(canvasId, nodeId, origin)
      const id = store.start(canvasId, nodeId, origin)
      let task: GenTask
      try {
        task = ctx.genTasks.create({ draft, origin: owner, source: 'byok', idempotencyKey: `${id}:${nodeId}` })
      } catch (cause) {
        finish(id, 'failed', 'HUA_FLOW_TASK_FAILED')
        throw new FlowError('HUA_FLOW_TASK_FAILED', { cause })
      }
      store.bind(id, task.id)
      publish(id)
      // Synchronous task listeners can settle before create returns.
      const current = ctx.genTasks.get(task.id) ?? task
      const view = store.status(id)
      if (view.status === 'running') settle(view, current)
      return store.status(id)
    },

    async cancel(id) {
      const run = store.status(id)
      if (run.status !== 'running') return
      const taskId = run.nodes[0]?.genTaskId
      if (!taskId) throw new FlowError('HUA_FLOW_STORAGE_FAILED')
      await ctx.genTasks.cancel(taskId)
    },

    status: id => store.status(id),
    nodeState: (canvas, node) => store.latest(canvas, node),
    effectiveOutput(canvasId, nodeId) {
      const data = ctx.canvas.read(canvasId).nodes.find(node => node.id === nodeId)?.data
      return effectiveOutput(data && 'mediaView' in data ? data.mediaView : undefined)
    },
  }
  ctx.provide('flows', flows)
  ctx.on('hua/task/settled', task => {
    for (const run of store.active(task.id)) settle(run, task)
  })

  for (const run of store.active()) {
    if (!('nodeId' in run.target)) continue
    const { nodeId } = run.target
    const taskId = run.nodes[0]?.genTaskId
    // Recover an interrupted create/bind without ever submitting a second generation.
    const task = taskId ? ctx.genTasks.get(taskId) : ctx.genTasks.list({
      origin: taskOrigin(run.canvasId, nodeId, run.origin),
    }).find(item => item.idempotencyKey === `${run.id}:${nodeId}`)
    if (!task) {
      finish(run.id, 'unknown', 'HUA_FLOW_TASK_FAILED')
      continue
    }
    if (!taskId) store.bind(run.id, task.id)
    settle(run, task)
  }
}

/** Wait for all Host providers while allowing a database-only migration context. */
export const singleNodeProvider = {
  name: 'hua-flows-single-node',
  inject: ['huaDb', 'canvas', 'canvasYjs', 'generation', 'genTasks'],
  apply: install,
}
