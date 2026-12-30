import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { documentShotBindings, readsLastFrameOf, type ShotBinding, type ShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'
import {
  parseStoryboardProtocol,
  type StoryboardParseError,
  type StoryboardShot,
  type StoryboardUnreadContinuation,
} from '@mina/contracts/modules/series/storyboard-protocol'
import { shotCompileStaleness, type CompileInputAsset, type ReferenceBindingJudge, type ShotStaleReason } from '@mina/contracts/modules/series/shot-compile-inputs'
import type { TaskStatus } from '@mina/contracts/modules/tasks'
import type { EpisodeExportRequest } from '@mina/contracts/modules/series/episode'
import type { NodeExecutionOutput } from '@mina/contracts/modules/tasks'
import { isOutputStale } from '../../workflow-canvas/media/output-stale'

/**
 * What a shot row can be doing, in the order the UI shows it.
 *
 * `unplanned` and `not_generated` are different stages of nothing: the first
 * has no canvas node at all and needs the storyboard compiled for it, the
 * second has its node and needs it run. Saying both "not generated" left a shot
 * added by hand looking like one waiting for a click that would never come.
 */
export type ShotRowState = 'unbound' | 'unplanned' | 'not_generated' | 'queued' | 'running' | 'succeeded' | 'stale' | 'failed'

export interface ShotRow {
  /** The shot's full text, for reading one shot rather than scanning all. */
  body: string
  /** The canvas video node this row runs, when bound. */
  boundNodeId?: string
  /** The shot's flow group, the run target for "generate this shot". */
  boundGroupId?: string
  durationSeconds?: number
  /** Display ordinal from the document, not identity. */
  index: number
  /** Stable identity; absent when a hand edit dropped the marker. */
  shotId?: string
  state: ShotRowState
  summary: string
  title?: string
  latestTaskId?: string
  /**
   * Video nodes created for this shot that are not its bound video — what a
   * concurrent creation leaves behind. Any of them can be made the shot's video.
   */
  candidateNodeIds?: string[]
  /** Why the bound node no longer matches what it was compiled from (this shot's own inputs only). */
  outdated?: ShotStaleReason[]
  /** The earlier shot this one continues from its last frame, with the storyboard's basis; only while shot continuity is on. */
  continues?: { shotId: string; index?: number; basis?: string; between?: number }
  /** A continuation line the storyboard carries that is read as a cut, and why (docs/design/agent-plaza/39). */
  continuationUnread?: StoryboardUnreadContinuation
  /**
   * Its video opens on the last frame of a version of the continued shot that is no longer the one that
   * shot shows (docs/design/agent-plaza/37 §7). Known once the row's task is loaded.
   */
  continuedFromEarlierVersion?: boolean
  /** Its video was rendered before it continued that shot: it does not open on that shot's last frame (design 38). */
  renderedWithoutContinuation?: boolean
  /** A run holds it until the shot it continues has finished rendering (docs/design/agent-plaza/38). */
  waitingForContinued?: boolean
}

/** The version of `sourceNodeId` a task read its media from. */
export const sourceTaskReadBy = (task: { config: { media?: Record<string, unknown> } } | undefined, sourceNodeId: string): string | undefined => {
  const inputs = Object.values(task?.config.media ?? {}).flatMap(value => Array.isArray(value) ? value : value ? [value] : []) as Array<{ source?: { nodeId?: string; taskId?: string } }>
  return inputs.find(input => input.source?.nodeId === sourceNodeId)?.source?.taskId
}

/**
 * Marks the continuations whose video read another version of the continued shot than the one it shows now:
 * the continued shot's pin, else its latest successful output.
 */
export const markContinuedFromEarlierVersion = (
  rows: readonly ShotRow[],
  input: {
    nodes: readonly WorkflowCanvasNode[]
    outputTaskOf: (nodeId: string) => string | undefined
    taskById: (taskId: string) => { config: { media?: Record<string, unknown> } } | undefined
  },
): ShotRow[] => {
  const byShotId = new Map(rows.flatMap(row => row.shotId ? [[row.shotId, row] as const] : []))
  return rows.map(row => {
    if (!row.continues || row.state !== 'succeeded' || !row.latestTaskId) return row
    const previousNodeId = byShotId.get(row.continues.shotId)?.boundNodeId
    if (!previousNodeId) return row
    const previousNode = input.nodes.find(node => node.id === previousNodeId)
    const shown = (previousNode && 'mediaView' in previousNode.data ? previousNode.data.mediaView?.taskId : undefined) ?? input.outputTaskOf(previousNodeId)
    const task = input.taskById(row.latestTaskId)
    const read = sourceTaskReadBy(task, previousNodeId)
    if (task && !read) return { ...row, renderedWithoutContinuation: true }
    return read && shown && read !== shown ? { ...row, continuedFromEarlierVersion: true } : row
  })
}

/** Marks the continuations a run holds until the shot they continue has finished rendering. */
export const markWaitingContinuations = (
  rows: readonly ShotRow[],
  input: { pendingInRun: (nodeId: string) => boolean; rendering: (nodeId: string) => boolean },
): ShotRow[] => {
  const byShotId = new Map(rows.flatMap(row => row.shotId ? [[row.shotId, row] as const] : []))
  return rows.map(row => {
    const previousNodeId = row.continues ? byShotId.get(row.continues.shotId)?.boundNodeId : undefined
    return row.boundNodeId && previousNodeId && input.pendingInRun(row.boundNodeId) && input.rendering(previousNodeId)
      ? { ...row, waitingForContinued: true } : row
  })
}

export interface ShotNodeRuntime {
  inputDigests?: Record<string, string> | undefined
  latestTaskId?: string | undefined
  status?: TaskStatus | undefined
}

export interface StoryboardJoinInput {
  /** The storyboard document whose nodes are eligible for this join. */
  documentId: string | undefined
  /** Live canvas nodes; empty when the canvas is not mounted yet. */
  nodes: readonly WorkflowCanvasNode[]
  /** Shot → node bindings of the same canvas. */
  shotBindings: ShotBindings
  runtimeByNodeId: Readonly<Record<string, ShotNodeRuntime | undefined>>
  storyboardText: string
  /** The scope's assets, when loaded: judges whether a referenced image changed since compiling. */
  assets?: readonly CompileInputAsset[]
  /** The current style digest, when loaded (undefined digest = no style). */
  style?: string | undefined
  /** The compiler's binding rule over the full assets, when loaded. */
  bindingChanged?: (ref: string, media: string, shotId: string) => ReturnType<ReferenceBindingJudge>
  /** Whether shot continuity is on for this canvas, when loaded (docs/design/agent-plaza/36). */
  continuity?: boolean | undefined
}

export interface StoryboardJoinResult {
  /** Bound nodes whose shot is no longer in the document. */
  orphanNodeIds: string[]
  /** Everything the document got wrong, with the line to fix it on. */
  parseErrors: StoryboardParseError[]
  rows: ShotRow[]
  /** Whether continuation lines are compiled where the shots are (shot continuity is on). */
  continuity: boolean
}

const SUMMARY_MAX_CHARS = 160

const shotSummary = (shot: StoryboardShot): string =>
  shot.body.replace(/\s+/g, ' ').trim().slice(0, SUMMARY_MAX_CHARS)

const rowStateForRuntime = (runtime: ShotNodeRuntime | undefined): ShotRowState => {
  switch (runtime?.status) {
    // Registering media is waiting to generate, as far as a shot row is concerned.
    case 'preparing':
    case 'queued':
      return 'queued'
    case 'running':
      return 'running'
    case 'succeeded':
      return 'succeeded'
    case 'failed':
      return 'failed'
    default:
      return 'not_generated'
  }
}

/**
 * The shot table: storyboard document rows joined to the canvas nodes
 * that produce them, by stable shot id. Nothing is stored — this is a
 * projection over the document (server state) and the canvas (Yjs),
 * which is what keeps the pipeline view and the canvas view from
 * drifting.
 *
 * Rows without an id, or whose id has no node yet, are still rows: the
 * table shows them as unbound/not generated rather than hiding work
 * the user can see in the document.
 */
export const joinStoryboardShots = (input: StoryboardJoinInput): StoryboardJoinResult => {
  const parsed = parseStoryboardProtocol(input.storyboardText)
  // Whatever could be read is shown; the rest is reported beside it.
  const shots = parsed.value
  const parseErrors = parsed.errors

  // Only bindings owned by this document participate. Different
  // storyboard documents may reuse a shot id without sharing a node.
  // A binding is one value per shot, so a row never has two bound videos.
  const bindings: Map<string, ShotBinding> = input.documentId ? documentShotBindings(input.shotBindings, input.documentId) : new Map()
  const nodesById = new Map(input.nodes.map((node) => [node.id, node]))
  const nodeById = (nodeId: string) => nodesById.get(nodeId)
  const candidatesByShotId = new Map<string, string[]>()
  for (const node of input.nodes) {
    const origin = node.data.nodeType === 'video_generation' ? node.data.config.origin : undefined
    if (!origin || origin.documentId !== input.documentId || bindings.get(origin.shotId)?.video === node.id) continue
    candidatesByShotId.set(origin.shotId, [...candidatesByShotId.get(origin.shotId) ?? [], node.id])
  }

  const documentShotIds = new Set(shots.flatMap((shot) => (shot.shotId ? [shot.shotId] : [])))
  // An unreadable header is not evidence that its shot was deleted.
  const orphanNodeIds = parsed.ok && shots.every(shot => shot.shotId) ? [...new Set([
    ...[...bindings].flatMap(([shotId, binding]) => documentShotIds.has(shotId) ? [] : [binding.video, ...(binding.group ? [binding.group] : [])]),
    ...input.nodes.flatMap((node) => {
      const origin = node.data.nodeType === 'video_generation' || node.data.nodeType === 'flow_group' ? node.data.config.origin : undefined
      return origin && origin.documentId === input.documentId && !documentShotIds.has(origin.shotId) ? [node.id] : []
    }),
  ])].filter((id) => nodesById.has(id)) : []

  const rows = shots.map((shot): ShotRow => {
    const binding = shot.shotId ? bindings.get(shot.shotId) : undefined
    // A binding to a deleted node reads as "no node yet".
    const boundNodeId = binding && nodesById.has(binding.video) ? binding.video : undefined
    const boundGroupId = boundNodeId && binding?.group && nodesById.has(binding.group) ? binding.group : undefined
    const runtime = boundNodeId ? input.runtimeByNodeId[boundNodeId] : undefined
    const boundNode = boundNodeId ? nodeById(boundNodeId) : undefined
    const stale = Boolean(boundNode && isOutputStale(boundNode, nodeById, input.runtimeByNodeId))
    const candidateNodeIds = shot.shotId ? candidatesByShotId.get(shot.shotId) : undefined
    const outdated = boundNode?.data.nodeType === 'video_generation'
      ? shotCompileStaleness(boundNode.data.config.planItemRef?.compileInputs, { shot,
          ...(input.assets ? { assets: input.assets } : {}), ...(input.bindingChanged ? { bindingChanged: (ref, media) => input.bindingChanged!(ref, media, shot.shotId ?? '') } : {}),
          ...('style' in input ? { style: input.style } : {}),
          ...(input.continuity !== undefined ? { continuity: input.continuity } : {}),
          ...(boundNode.data.config.planItemRef?.compileInputs?.continues ? { continuationLinked: readsLastFrameOf(boundNode, bindings.get(boundNode.data.config.planItemRef.compileInputs.continues)?.video) } : {}) }) : []
    const continued = input.continuity !== false && shot.continues ? shot.continues : undefined
    const continuedIndex = continued ? shots.find(entry => entry.shotId === continued.shotId)?.index : undefined
    // A continuation of a unit further back: the units between play, then the picture returns to that unit's last frame.
    const between = continued ? shots.indexOf(shot) - shots.findIndex(entry => entry.shotId === continued.shotId) - 1 : 0
    return {
      ...(outdated.length ? { outdated } : {}),
      ...(continued ? { continues: { shotId: continued.shotId, ...(continuedIndex !== undefined ? { index: continuedIndex } : {}), ...(continued.basis ? { basis: continued.basis } : {}), ...(between > 0 ? { between } : {}) } } : {}),
      ...(input.continuity !== false && shot.unreadContinuation ? { continuationUnread: shot.unreadContinuation } : {}),
      ...(boundGroupId ? { boundGroupId } : {}),
      ...(boundNodeId ? { boundNodeId } : {}),
      ...(candidateNodeIds?.length ? { candidateNodeIds } : {}),
      ...(shot.duration?.kind === 'seconds' && shot.duration.seconds !== undefined
        ? { durationSeconds: shot.duration.seconds }
        : {}),
      body: shot.body.trim(),
      index: shot.index,
      ...(runtime?.latestTaskId ? { latestTaskId: runtime.latestTaskId } : {}),
      ...(shot.shotId ? { shotId: shot.shotId } : {}),
      state: !shot.shotId
        ? 'unbound'
        : stale && runtime?.status !== 'running' && runtime?.status !== 'queued'
          ? 'stale'
          : boundNodeId ? rowStateForRuntime(runtime) : 'unplanned',
      summary: shotSummary(shot),
      ...(shot.title ? { title: shot.title } : {}),
    }
  })

  return { orphanNodeIds, parseErrors, rows, continuity: input.continuity !== false }
}

/** Shots with no video node yet: what "set up the missing shots" covers. */
export const unplannedShotIds = (rows: readonly ShotRow[]): string[] =>
  rows.flatMap((row) => row.shotId && !row.boundNodeId ? [row.shotId] : [])

export const storyboardExportItems = (
  rows: readonly ShotRow[],
  outputByTaskId: Readonly<Record<string, NodeExecutionOutput | undefined>>,
): EpisodeExportRequest['items'] => rows.flatMap((row, order) => {
  if (row.state !== 'succeeded' || !row.latestTaskId) return []
  const resource = outputByTaskId[row.latestTaskId]?.resources.find((candidate) =>
    candidate.kind === 'video' && candidate.role === 'generated_video' && candidate.mediaObjectId)
  if (!resource?.mediaObjectId) return []
  const extension = resource.metadata?.outputFormat === 'mov' || /\.mov(?:[?#]|$)/i.test(resource.url) ? 'mov' : 'mp4'
  return [{
    filename: `${String(order + 1).padStart(2, '0')}_shot-${row.index}.${extension}`,
    mediaObjectId: resource.mediaObjectId,
  }]
})
