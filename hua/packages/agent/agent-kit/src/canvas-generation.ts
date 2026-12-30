/** Check the user's per-canvas choices before pricing any new assistant submission. */
import { ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { CanvasSnapshot } from '@hua/canvas'
import { durationOptions, allowsDuration } from '@hua/contracts'
import { frameDetails, modelParamsUi, resolveCanvasGeneration, sourceFrameUi, durationHint, withCanvasDefaults, type GenerationService } from '@hua/generation'

class ModelUnavailable extends ToolArgsError {
  override readonly code = 'HUA_GEN_MODEL_NOT_FOUND'
}

/** Guidance applies before policy decides whether to ask for spend approval. */
export function chooseGenerationDefault(kind: 'image' | 'video') {
  return new ToolArgsError([`尚未选择 ${kind} 默认值。用 canvas_get_defaults 给出选项和推荐，请用户选择模型、分辨率和画幅，再用 canvas_set_default 保存。直接生成也须先选一次。`])
}

/** @returns A transient view for pricing plus the differences requested by the user. */
export function assistantGeneration(
  generation: GenerationService, saved: CanvasSnapshot, ids: ReadonlySet<string>, userOverride?: boolean,
) {
  const snapshot = withCanvasDefaults(saved, generation.models, ids)
  const differences: string[] = []
  for (const { id, data } of snapshot.nodes) {
    if (!ids.has(id) || !('mediaView' in data)) continue
    const kind = data.nodeType === 'image_generation' ? 'image' : 'video'
    const choice = saved.generationDefaults?.[kind]
    if (!choice && !data.model) throw chooseGenerationDefault(kind)
    const model = data.model
    if (!model || !generation.models.has(model)) {
      throw new ModelUnavailable([`${kind} 模型 ${model} 不可用，请用户重新启用插件或重新选择模型，勿自动替换。`])
    }
    const ui = modelParamsUi(generation.models.get(model))
    const changed = resolveCanvasGeneration(choice, model, data.params, ui, sourceFrameUi(generation.models, choice, model)).differences
    if (changed.length) {
      if (!userOverride) throw new ToolArgsError([`节点与画布默认值不同（${changed.join('，')}），请先对齐。仅用户明确要求时传 userOverride。`])
      differences.push(`${data.title}：${changed.join('，')}`)
    }
    if (data.nodeType === 'video_generation') {
      const options = durationOptions(ui, data.params, !!data.mediaSlots.referenceImages?.length)
      if (options && !allowsDuration(options, data.params.durationSeconds)) throw new ToolArgsError([durationHint(options)])
    }
  }
  return { snapshot, differences }
}

/** @returns Model and output dimensions from validated parameters, without private inputs. */
export function generationDetails(generation: GenerationService, task: Parameters<GenerationService['estimate']>[0]) {
  const spec = generation.spec(task.model)
  const count = task.params.count ?? task.params.n
  return {
    model: spec.displayName, ...frameDetails(spec.ui, task.params),
    count: typeof count === 'number' && count > 0 ? count : 1,
  }
}
