import type { ApplyResult, CanvasOp, CanvasOrigin } from '../../packages/canvas/canvas/src/index.ts'
import type { ModelKey } from '../../packages/foundation/contracts/src/index.ts'
import type { CanvasId, NodeId } from '../../packages/foundation/ids/src/index.ts'

/** Default Seedance async video model key used by the M2 three-shot demo. */
export const THREE_SHOT_VIDEO_MODEL_KEY = 'video/volcengine/doubao-seedance-2-0-260128' as ModelKey

/** Minimal CanvasService surface needed to prepare the M2 three-shot video continuation chain. */
export interface ThreeShotVideoChainCanvas {
  apply(canvasId: CanvasId, ops: readonly CanvasOp[], origin: CanvasOrigin): ApplyResult
}

/** Optional configuration when preparing the three video nodes and continuation edges on a canvas. */
export interface PrepareThreeShotVideoChainOptions {
  /** Optional Shot 1 keyframe image node ID wired into Shot 1 video's `firstFrame` media slot. */
  readonly shot1ImageNodeId?: NodeId
  /** Override video model key (defaults to `THREE_SHOT_VIDEO_MODEL_KEY`). */
  readonly model?: ModelKey
}

/** Created video node IDs for the three-shot continuation chain. */
export interface PreparedThreeShotVideoChain {
  readonly shot1VideoId: NodeId
  readonly shot2VideoId: NodeId
  readonly shot3VideoId: NodeId
  readonly nodeIds: readonly [NodeId, NodeId, NodeId]
  readonly seq: number
}

/** Canonical titles and prompts for the three M2 video generation nodes. */
export const THREE_SHOT_VIDEO_NODES = [
  {
    tempId: 'shot1',
    title: '镜头一视频',
    prompt: '雨夜老港口远景，少女林岚提灯踏上木栈桥',
  },
  {
    tempId: 'shot2',
    title: '镜头二视频',
    prompt: '接续镜头一尾帧，林岚停步抬头望向浓雾中的两盏船灯',
  },
  {
    tempId: 'shot3',
    title: '镜头三视频',
    prompt: '接续镜头二尾帧，林岚露出坚定微笑，木船破雾靠岸',
  },
] as const

/**
 * Prepare the three `video_generation` nodes and `continuation` edges on a canvas through `CanvasService.apply`.
 * `canvas_add_nodes` only accepts `text` and `image_generation`, so M2 tests prepare the video chain explicitly
 * before asking the Agent to execute `generate_video` sequentially.
 * @param canvas - Host `CanvasService` instance.
 * @param canvasId - Target canvas ID.
 * @param origin - Canvas write origin (e.g. person or fixture setup).
 * @param options - Optional Shot 1 image node ID for `firstFrame` wiring and model override.
 * @returns The created video node IDs in shot order and final canvas sequence.
 */
export function prepareThreeShotVideoChain(
  canvas: ThreeShotVideoChainCanvas,
  canvasId: CanvasId,
  origin: CanvasOrigin,
  options: PrepareThreeShotVideoChainOptions = {},
): PreparedThreeShotVideoChain {
  const model = options.model ?? THREE_SHOT_VIDEO_MODEL_KEY
  const addOps: CanvasOp[] = THREE_SHOT_VIDEO_NODES.map(spec => ({
    op: 'add_node',
    tempId: spec.tempId,
    node: {
      nodeType: 'video_generation',
      title: spec.title,
      prompt: spec.prompt,
      model,
      params: { durationSeconds: 5, ratio: 'adaptive', returnLastFrame: true },
    },
  }))
  const added = canvas.apply(canvasId, addOps, origin)
  const shot1VideoId = added.created.shot1
  const shot2VideoId = added.created.shot2
  const shot3VideoId = added.created.shot3
  if (!shot1VideoId || !shot2VideoId || !shot3VideoId) {
    throw new Error('Canvas did not return all three video_generation node IDs')
  }

  const connectOps: CanvasOp[] = [
    ...(options.shot1ImageNodeId
      ? [{
          op: 'connect' as const,
          edge: {
            kind: 'media' as const,
            source: options.shot1ImageNodeId,
            target: shot1VideoId,
            targetSlot: 'firstFrame' as const,
          },
        }]
      : []),
    {
      op: 'connect',
      edge: { kind: 'continuation', source: shot1VideoId, target: shot2VideoId },
    },
    {
      op: 'connect',
      edge: { kind: 'continuation', source: shot2VideoId, target: shot3VideoId },
    },
  ]
  const connected = canvas.apply(canvasId, connectOps, origin)
  return {
    shot1VideoId,
    shot2VideoId,
    shot3VideoId,
    nodeIds: [shot1VideoId, shot2VideoId, shot3VideoId],
    seq: connected.seq,
  }
}
