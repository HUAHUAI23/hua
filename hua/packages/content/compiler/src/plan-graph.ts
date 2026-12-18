/** Compile one ordered storyboard snapshot into reviewable canvas drafts. */
import { createHash } from 'node:crypto'
import {
  isPlanItemBlocked, PlanNodeKeySchema, type PlanEdge, type PlanGraph, type PlanItem, type PlanItemIdentity,
  type PlanNode, type PlanNodeKey, type ShotId,
} from '@hua/contracts'
import type { ShotCapabilities, ShotSettings } from './capability.ts'
import { keyframeKey, resolveShotReferences, type ReferenceSnapshot, type ShotReferenceInput } from './references.ts'
import { planOrderError, type PlanOrderError } from './shot-order.ts'
import { renderShotPrompts, type RenderedPrompt } from './token-renderer.ts'

type Model = Readonly<Pick<Extract<PlanNode, { nodeType: 'video_generation' }>, 'model' | 'params'>>

/** A parsed draft and the confirmed source fields for the same shot. */
export interface PlanShot extends Omit<ShotReferenceInput, 'precedingShotIds' | 'plan' | 'duration'>, ShotSettings {
  readonly ordinal: number
  readonly title: string
}

/** Host-selected settings and scoped media for a single storyboard document. */
export interface CompilePlanInput {
  readonly documentId: PlanItemIdentity['documentId']
  readonly shots: readonly PlanShot[]
  readonly snapshot: ReferenceSnapshot
  readonly video: Model
  readonly firstFrame?: Model
  readonly capabilities: ShotCapabilities
  readonly style?: { readonly id: string; readonly rev: number }
  readonly locale: 'zh-Hans' | 'en'
  readonly compilerVersion: string
}

/** Structural errors prevent compilation. A successful preview can still contain blocked items. */
export type CompilePlanResult = PlanOrderError | { readonly ok: true; readonly graph: PlanGraph; readonly insertable: boolean }

function compareKeys([a]: [string, unknown], [b]: [string, unknown]): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

type ParamValue = Model['params'][string]

function canonicalParam(value: ParamValue): ParamValue {
  if (Array.isArray(value)) return value.map(canonicalParam)
  if (value !== null && typeof value === 'object') return canonicalParams(value)
  return value
}

function canonicalParams(params: Model['params']): Model['params'] {
  return Object.fromEntries(Object.entries(params).sort(compareKeys).map(([key, value]) => [key, canonicalParam(value)] as const))
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    return Object.fromEntries(Object.entries(item).sort(compareKeys))
  })
}

function videoKey(shotId: ShotId): PlanNodeKey {
  return PlanNodeKeySchema.parse(`${shotId}-video`)
}

function deriveEdges(video: RenderedPrompt, target: PlanNodeKey, hasFrame: boolean): PlanEdge[] {
  const edges: PlanEdge[] = []
  for (const { source, slot, order } of video.mediaSlots) {
    if (source.type === 'shot_output') {
      edges.push({ kind: 'continuation', source: videoKey(source.shotId), target })
    } else if (source.type === 'plan_node_output' && hasFrame) {
      edges.push({ kind: 'media', source: source.nodeKey, target, targetSlot: slot, order })
    }
  }
  return edges
}

function buildItem(
  input: CompilePlanInput, shot: PlanShot, precedingShotIds: ReadonlySet<ShotId>, predecessorFingerprint?: string,
): PlanItem {
  const { documentId, locale, capabilities, compilerVersion, style, firstFrame, video } = input
  const { plan, ...draft } = shot
  const { shotId, body, keyframe, sourceShotBody, duration, sourceDuration, aspect } = draft
  const references = resolveShotReferences({ ...draft, precedingShotIds }, input.snapshot)
  const rendered = renderShotPrompts(references, capabilities, shot, locale)
  const { report } = rendered
  const title = shot.title.trim().slice(0, 200).trimEnd() || shotId
  const target = videoKey(shotId)
  const nodes: PlanNode[] = []
  if (rendered.keyframe) {
    if (firstFrame) {
      nodes.push({
        nodeType: 'image_generation', key: keyframeKey(shotId),
        title: locale === 'zh-Hans' ? `${shotId} 首帧` : `${shotId} first frame`,
        model: firstFrame.model, params: canonicalParams(firstFrame.params),
        prompt: rendered.keyframe.prompt, bindings: [...rendered.keyframe.bindings],
      })
    } else {
      report.issues.push({ code: 'missing_first_frame_model', severity: 'error' })
    }
  }
  const params = {
    ...(aspect && { ratio: aspect }), ...video.params,
    ...(report.durationSeconds !== undefined && { durationSeconds: report.durationSeconds }),
  }
  nodes.push({
    nodeType: 'video_generation', key: target, title, model: video.model, params: canonicalParams(params),
    prompt: rendered.video.prompt, bindings: [...rendered.video.bindings],
  })
  const edges = deriveEdges(rendered.video, target, !!firstFrame)
  // Include bindings even when capacity prevented a slot. Unused manifest entries never enter the digest.
  const basis = {
    compilerVersion, locale, style, body, keyframe, sourceShotBody, plan, duration, sourceDuration, aspect,
    video, firstFrame: keyframe && firstFrame, capabilities, predecessorFingerprint,
    videoBindings: references.video.bindings, frameBindings: references.keyframe?.bindings, report,
  }
  const inputFingerprint = createHash('sha256').update(canonicalJson(basis)).digest('hex')
  return {
    identity: { kind: 'shot', documentId, shotId }, inputFingerprint, nodes, edges,
    ...(nodes.length > 1 && { group: { containerType: 'flow_group', title } }),
    report,
  }
}

/**
 * @param input Parsed shots in document order and a frozen Host snapshot.
 * @returns A structural diagnostic or the complete graph with per-shot reports and insertion eligibility.
 */
export function compilePlanGraph(input: CompilePlanInput): CompilePlanResult {
  const failure = planOrderError(input.shots)
  if (failure) return failure
  const preceding = new Set<ShotId>()
  const fingerprints = new Map<ShotId, string>()
  const items = input.shots.map(shot => {
    const previous = shot.continuesFromShotId && fingerprints.get(shot.continuesFromShotId)
    const item = buildItem(input, shot, preceding, previous)
    preceding.add(shot.shotId)
    fingerprints.set(shot.shotId, item.inputFingerprint)
    return item
  })
  return { ok: true, graph: { items }, insertable: !items.some(isPlanItemBlocked) }
}
