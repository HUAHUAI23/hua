import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { CanvasError } from '@hua/canvas'
import { CanvasIdSchema, ModelKeySchema, NodeIdSchema } from '@hua/contracts'
import type { GenTask } from '@hua/gen-tasks'
import type {} from '@hua/generation'
import type {} from '@hua/media-store'
import { z } from 'zod'
import type { ImageField, ImageModel, ImageTarget, ImageTask, RunImage } from './types.ts'

/** The Client cannot choose the initiator, connection source or result URLs. */
export class CanvasImages extends TypertRemoteService {
  static inject = ['remoteAccess', 'typert', 'typertGateway', 'canvas', 'generation', 'genTasks', 'mediaStore']

  constructor(ctx: Context) {
    super(ctx, 'canvasImagesRemote', { namespace: 'canvasImages' })
  }

  /** Return model-owned choices and defaults without sending executable schemas. */
  @Remote('models')
  models(): ImageModel[] {
    return this.ctx.generation.models.list('image').map(({ key, displayName, paramsSchema }) => {
      const { properties } = z.toJSONSchema(paramsSchema, { io: 'input' })
      const fields: ImageField[] = []
      for (const name of ['size', 'quality'] as const) {
        const field = properties?.[name]
        if (!field || typeof field !== 'object' || !field.enum || typeof field.default !== 'string') continue
        fields.push({ key: name, options: field.enum.filter((item): item is string => typeof item === 'string'), initial: field.default })
      }
      return { key, displayName, fields }
    })
  }

  /** Submit once per gesture. TSK validates and persists the model draft before dispatch. */
  @Remote('run')
  run(request: RunImage): ImageTask {
    const canvasId = CanvasIdSchema.parse(request.canvasId)
    this.ctx.canvas.get(canvasId)
    const nodeId = NodeIdSchema.parse(request.nodeId)
    const model = ModelKeySchema.parse(request.model)
    if (this.ctx.generation.spec(model).kind !== 'image') throw new CanvasError('Expected image model', 'HUA_CANVAS_OP_INVALID')
    const { prompt, size, quality } = request
    return this.project(this.ctx.genTasks.create({
      draft: { model, params: { prompt, ...(size !== undefined && { size }), ...(quality !== undefined && { quality }) } },
      origin: { kind: 'canvas_node', canvasId, nodeId, initiator: { author: 'person' } },
      source: 'byok',
      idempotencyKey: request.key,
    }))
  }

  /** Refresh a task without exposing provider payloads or unrelated canvas results. */
  @Remote('read')
  read(target: ImageTarget): ImageTask {
    const task = this.ctx.genTasks.get(target.taskId)
    if (!task || task.origin.canvasId !== target.canvasId || task.origin.nodeId !== target.nodeId
      || task.origin.initiator.author !== 'person') throw new CanvasError('Task not found for node', 'HUA_CANVAS_NODE_NOT_FOUND')
    return this.project(task)
  }

  private project(task: GenTask): ImageTask {
    const mediaIds = task.resources.filter(item => item.role === 'output').map(item => item.mediaId)
    if (task.status === 'succeeded' && (!mediaIds.length || mediaIds.some(id => !this.ctx.mediaStore.get(id)?.mime.startsWith('image/')))) {
      throw new CanvasError('Image output unavailable', 'HUA_CANVAS_STORAGE_FAILED')
    }
    return { id: task.id, status: task.status, mediaIds }
  }
}

/** Install the desktop image operations when their Host services are ready. */
export function apply(ctx: Context): void {
  ctx.plugin(CanvasImages)
}
