import type { EditingService } from '../../modules/production-editing/editing.service'
import { guardProductionAdmission } from './production-admission'
import { productionDeliveryGuard, type SelectedTake } from './production-delivery'
import { imagePlanFacts } from './production-plan-facts'
import { imageReceipts, legacyAssetDependencies, pictureIdentity, primarySelection, remainingImagePlan, shotVisualResolver, visualOverview } from './production-visuals'
import { createProductionEditing } from './production-editing'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { appLogger } from '../../lib/logger/logger'
import type { AgentCostEstimate } from '@mina/contracts/modules/agent-kernel'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { documentShotBindings, readsLastFrameOf } from '@mina/contracts/modules/canvas/shot-bindings'
import type { ChatMessage, RunIntent } from '@mina/contracts/modules/chat'
import type { DocumentTarget } from '@mina/contracts/modules/series/story-document'
import { normalizeStoryboardText, parseStoryboardProtocol } from '@mina/contracts/modules/series/storyboard-protocol'
import { storyboardNodeInputDigest } from '@mina/contracts/modules/series/storyboard-video-sync'
import { NO_IMAGE_MEDIA, shotCompileStaleness, shotPromptEdited, styleDigest } from '@mina/contracts/modules/series/shot-compile-inputs'
import { realPersonRejectionCode } from '@mina/i18n'
import { assetAnchorRenderKey, assetImageOutdatedReasons, assetReferenceRequirements, assetReferenceRevision, assetStateBinding, assetStyleRevision, type StoryAsset } from '@mina/contracts/modules/story-assets'
import { extractReferences } from '@mina/contracts/modules/agent/reference'
import type { TaskConfig, TaskDraftConfig } from '@mina/contracts/modules/tasks'
import type { MinaLocale } from '@mina/i18n'

import type { MinaDbClient } from '../../db/client'
import { agentSessions, agentToolCalls, mediaObjects, projects, storyAssetImageSyncJobs, taskProviderReceipts, tasks } from '../../db/schema'
import type { ProductionPorts, ProductionWorkspace, ReferenceFact, ShotFact, ShotTail, WorkspaceOverview } from '../../modules/agent-capabilities/video-studio/ports'
import { REFERENCE_FOCUS, referenceFilmedSeconds, referenceFollowDigest, referenceShotsOf, referenceSpeechState, renderReferenceBrief } from '@mina/contracts/modules/reference-video'
import type { ReferenceRecord } from '../../modules/reference-video/reference.repository'
import type { ReferenceVideoService } from '../../modules/reference-video/reference-video.service'
import { digest } from '../../lib/content-digest'
import { ExecutionRefusal, type PreparedTarget } from '../../modules/agent-kernel/public/execution'
import { ToolRejectedError, type JobTargetStatus, type SessionRef } from '../../modules/agent-kernel/public/capability'
import { HttpError } from '../../lib/http/http-error'
import { upstreamDetailFromParams } from '../../lib/ai/upstream-failure'
import { continuationFirstFrameOnly, createVideoCapabilityProbe } from '../../modules/agent/compiler/capability'
import type { CompilerModelRegistry } from '../../modules/agent/compiler/compiler-types'
import type { AgentPlansService } from '../../modules/agent/services/agent-plans.service'
import type { GenerationProfileService } from '../../modules/agent/services/generation-profile.service'
import type { StyleProfileService } from '../../modules/agent/services/style-profile.service'
import type { ChatAssistantRun, ChatRepository } from '../../modules/chat/chat.repository'
import type { ChatService } from '../../modules/chat/chat.service'
import type { MediaCompositionsService } from '../../modules/media-compose/media-compositions.service'
import type { ProjectsService } from '../../modules/projects/projects.service'
import { prepareImageTargets, type ImageProjection } from './production-images'
import { projectAssetPlanItems } from '../../modules/series/asset-plan-canvas-sync'
import { restyleAssetPlanItems } from '../../modules/agent/compiler/restyle-asset-plan'
import { styleFields } from '../../modules/agent/repositories/style-revision'
import type { StoryAssetImageSyncStore } from '../../modules/story-assets/story-asset-image-sync.store'
import type { PlanItem } from '@mina/contracts/modules/agent/plan-graph'
import type { EpisodesService } from '../../modules/series/episodes.service'
import type { StoryDocumentsService } from '../../modules/series/story-documents.service'
import type { StoryAssetsService } from '../../modules/story-assets/story-assets.service'
import type { EpisodeAssetsService } from '../../modules/series/episode-assets.service'
import type { TasksService } from '../../modules/tasks/tasks.service'
import { applyServerCanvasChange } from '../../modules/workflows/collaboration/server-canvas-write'
import type { WorkflowYjsRoomService } from '../../modules/workflows/collaboration/workflow-yjs-room.service'
import type { WorkflowDefinitionRepository } from '../../modules/workflows/repositories/workflow-definition.repository'
import type { WorkflowsService } from '../../modules/workflows/workflows.service'


/** The junction facts of a shown video, from the last frame taken from it (docs/design/agent-plaza/37 §2). */
export const shotTailOf = (resources: readonly { id: string; kind: string; role?: string | undefined; metadata?: Record<string, unknown> | undefined }[], videoId: string): ShotTail | undefined => {
  const frame = resources.find(item => item.kind === 'image' && item.role === 'last_frame' && item.metadata?.sourceLastFrameVideoResourceId === videoId)
    ?? (resources.filter(item => item.kind === 'video').length === 1 ? resources.find(item => item.kind === 'image' && item.role === 'last_frame') : undefined)
  const meta = frame?.metadata
  if (!meta || typeof meta.tailFramesFromEnd !== 'number') return undefined
  const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined
  const offsetSeconds = number(meta.tailOffsetSeconds) ?? 0
  const durationSeconds = number(meta.videoDurationSeconds)
  const frameRate = number(meta.videoFrameRate)
  return { offsetSeconds,
    ...(Array.isArray(meta.tailSkipped) && meta.tailSkipped.length ? { skipped: meta.tailSkipped.map(String) } : {}),
    ...(typeof meta.tailEndsFlat === 'string' ? { endsFlat: meta.tailEndsFlat } : {}),
    ...(durationSeconds ? { durationSeconds } : {}), ...(frameRate ? { frameRate } : {}) }
}

export interface ProductionAdapterDeps {
  isolatedWatch?: (accountId: string) => boolean
  db: MinaDbClient
  editing?: EditingService
  publishEdit?: (scope: { accountId: string; episodeId: string }, version: number) => Promise<void>
  ensurePreviews?: (accountId: string, userId: string, workflowId: string, ids: string[]) => Promise<void>
  chat: Pick<ChatService, 'createThread' | 'createMessage' | 'getMessage' | 'cancelAssistantMessage'>
  chatRepository: Pick<ChatRepository, 'findAssistantRun' | 'findMessageByClientId' | 'listThreads'>
  projects: Pick<ProjectsService, 'createProject' | 'deleteProject'>
  episodes: Pick<EpisodesService, 'createEpisode' | 'updateEpisode' | 'findEpisodeByWorkflow'>
  generationProfiles: Pick<GenerationProfileService, 'resolve' | 'setVideoFrame' | 'upsertLayer' | 'setRealPersonMode' | 'realPersonMode' | 'realPersonAvailable' | 'shotContinuity' | 'setShotContinuity'>
  modelRegistry: CompilerModelRegistry
  documents: Pick<StoryDocumentsService, 'findCurrentDocument' | 'getVersion' | 'listHistory'>
  assets: Pick<StoryAssetsService, 'listAssets' | 'createAsset' | 'bindImage'>
  /** Episode membership: what the agent makes in its workspace is used by the workspace's one episode. */
  episodeAssets?: Pick<EpisodeAssetsService, 'addManualLink'> & Partial<Pick<EpisodeAssetsService, 'listLinksForEpisode'>>
  styles: Pick<StyleProfileService, 'find'> & Partial<Pick<StyleProfileService, 'history'>>
  plans: Pick<AgentPlansService, 'getPlan' | 'findLatestPlan'>
  workflows: Pick<WorkflowsService, 'prepareRestrictedRuns' | 'runCostReceipt' | 'createRun' | 'getRun' | 'getRunAccessFacts' | 'cancelRun' | 'listNodeRuntime' | 'listPendingRunNodeIds' | 'findRunsByIdempotencyPrefix' | 'findRunByIdempotencyKey'>
  workflowDefinitions: Pick<WorkflowDefinitionRepository, 'findById'>
  canvasRooms: Pick<WorkflowYjsRoomService, 'snapshotForWorkflow' | 'ensureEmptyWorkflow'>
  tasks: Pick<TasksService, 'getTask' | 'estimateTaskCost'>
  compositions: Pick<MediaCompositionsService, 'create' | 'get' | 'prepare' | 'list' | 'status' | 'cancel' | 'findByRequestId'>
  /** How rendered reference images were attached to their asset states. */
  imageBindings?: Pick<StoryAssetImageSyncStore, 'outcomesForRuns'> & Partial<Pick<StoryAssetImageSyncStore, 'jobState' | 'planReceipts'>>
  /** Whether a connection can run this generation model for the account: undefined when it can, otherwise the refusal code. */
  generationAccess?: (accountId: string, capability: 'image' | 'video', provider: string, model: string) => Promise<string | undefined>
  /** Reference videos of the episode (docs/design/agent-plaza/11). */
  references?: ReferenceVideoService
  /** Rendered images that wait for the person, and adopting one (docs/design/agent-plaza/12). */
  imageCandidates?: { candidates(accountId: string, variantIds: readonly string[]): Promise<Array<{ id: string; variantId: string; mediaObjectId: string; createdAt: string }>>; adopt(accountId: string, candidateId: string, commit?: import('../../db/client').CommitWrite): Promise<boolean>
    keptChoices?(accountId: string, variantIds: readonly string[]): Promise<string[]> }
  /** A media object's measured duration, for a video the person attached. */
  mediaDuration?: (accountId: string, mediaObjectId: string) => Promise<number | undefined>
}

/** The reference as the agent reads it: summary facts, never the breakdown text. */
export const referenceFactOf = (record: ReferenceRecord): ReferenceFact => {
  const breakdown = record.breakdown
  const uses = new Map(record.castMapping.map(use => [use.castId, use]))
  const unread = breakdown?.shots.filter(shot => shot.method === 'none').length
  return {
    id: record.id, name: record.sourceName, status: record.status, version: record.version,
    ...(record.method ? { method: record.method } : {}), ...(record.model ? { model: record.model } : {}),
    ...(breakdown ? { durationSeconds: breakdown.overview.durationSeconds, shotCount: breakdown.overview.shotCount, ...(breakdown.overview.aspect ? { aspect: breakdown.overview.aspect } : {}) }
      : record.probe ? { durationSeconds: record.probe.durationSeconds } : {}),
    ...(unread ? { unread } : {}),
    focus: record.focus,
    cast: (breakdown?.cast ?? []).map(cast => ({ id: cast.id, name: cast.name, type: cast.type, use: uses.get(cast.id)?.use ?? 'keep', ...(uses.get(cast.id)?.asset ? { asset: uses.get(cast.id)!.asset } : {}),
      ...(cast.states.length > 1 ? { states: cast.states.map(state => state.label) } : {}) })),
    allowMediaReference: record.allowMediaReference,
    // The remake makes picture only: the graphics' share of the length and whether the words were heard are facts it plans by.
    ...(breakdown ? { filmedSeconds: referenceFilmedSeconds(breakdown), speech: referenceSpeechState(breakdown, record.probe) } : {}),
    ...(breakdown?.limitations.length ? { limitations: breakdown.limitations } : {}),
    ...(record.progress ? { progress: record.progress } : {}), ...(record.error ? { error: record.error } : {}),
  }
}

const zh = (locale: MinaLocale): boolean => locale === 'zh-Hans'
/** Provider faults that pass: the same request a moment later usually succeeds. */
const TRANSIENT_RUN_FAILURES = new Set(['AI_PROVIDER_NETWORK', 'AI_PROVIDER_TIMEOUT', 'AI_PROVIDER_UNAVAILABLE', 'AI_OUTPUT_INTERRUPTED'])
const RETRY_SUFFIX = ':retry'

type FailedRun = Pick<ChatAssistantRun, 'errorCode' | 'errorParams'>
/**
 * Whether a failed run is worth sending once more unchanged. A dropped connection or an upstream
 * that was briefly away is; a model that stayed silent until our own wait ran out is not: the
 * same request meets the same silence, and the wait has already cost minutes.
 */
const passingFailure = (run: FailedRun): boolean => Boolean(run.errorCode && TRANSIENT_RUN_FAILURES.has(run.errorCode))
  && !(run.errorCode === 'AI_PROVIDER_TIMEOUT' && run.errorParams?.failureSource === 'local_timeout')

/** What went wrong in a run's model call, in facts the agent can act on. */
const runFailureFacts = (run: FailedRun, retried: boolean): string | undefined => {
  if (!run.errorCode) return undefined
  const params = run.errorParams ?? {}
  const minutes = typeof params.elapsedMs === 'number' ? Math.max(1, Math.round(params.elapsedMs / 60_000)) : undefined
  const silence = run.errorCode === 'AI_PROVIDER_TIMEOUT' && params.failureSource === 'local_timeout'
    ? params.phase === 'total' ? `the model was still answering when the call's total time ran out${minutes ? ` (${minutes} min)` : ''}`
      : `the model sent no answer${params.phase === 'idle' ? ' for too long after it had begun' : ''}${minutes ? ` and was given up after ${minutes} min` : ''}`
    : undefined
  // What the upstream itself answered, already redacted where the failure was classified: whose
  // service failed is a fact the agent passes on, so the person knows where the fix lies.
  const upstream = upstreamDetailFromParams(params)
  const status = upstream?.httpStatus ?? (typeof params.httpStatus === 'number' ? params.httpStatus : undefined)
  const code = upstream?.code ?? (typeof params.providerCode === 'string' ? params.providerCode : undefined)
  const answered = status !== undefined || code || upstream?.message
    ? `; the ${params.credentialSource === 'user' ? 'person\'s own connection' : 'AI service'} answered${status !== undefined ? ` HTTP ${status}` : ''}${code ? ` (${code})` : ''}${upstream?.message ? `: ${upstream.message}` : ''}${upstream?.requestId ? ` [request id ${upstream.requestId}]` : ''}`
    : ''
  // A run cut short by the service itself (a restart or an evicted instance), not by the model or the request.
  const interrupted = run.errorCode === 'CHAT_RUN_INTERRUPTED'
    ? ': the service running it stopped (a restart) before a complete answer was saved; whether the model was reached is unknown, nothing was kept, and starting it again runs it from the beginning'
    : run.errorCode === 'AI_RESPONSE_PERSIST_FAILED' ? ': the service stopped after the answer arrived and before it was saved' : ''
  return `${run.errorCode}${interrupted}${silence ? `: ${silence}` : ''}${answered}${retried ? '; it was sent twice and failed both times' : ''}`
}

/** Refusals that mean no connection or account entitlement can run this generation right now. */
const accessRefusal = (error: unknown): error is HttpError => error instanceof HttpError
  && (/^AI_(CREDENTIAL|CREDENTIALS|SYSTEM_CREDENTIALS)_/.test(error.code) || error.status === 402 || error.status === 403)

const refusalText = (error: HttpError, model?: string): string => /^AI_(CREDENTIAL|CREDENTIALS|SYSTEM_CREDENTIALS)_/.test(error.code)
  ? `No AI connection can run ${model ? `the model ${model}` : 'this generation'} (${error.code}). The person adds a connection that serves it, or picks another model in the canvas generation settings.`
  : `The platform refused this generation (${error.code}): ${error.fallbackMessage}`

/**
 * Starts runs one after another. A platform refusal (a 4xx from creating a run) means that run was
 * not created (checked by its request identity), so the target is reported as refused and the next one is tried. When nothing started
 * at all it is a rejection the model can act on, not an unknown outcome. Any other failure may have
 * left a run behind, so it is left to reconciliation.
 */
const startRuns = async <T extends string>(targets: readonly T[], start: (target: T) => Promise<string>, existing: (target: T) => Promise<string | undefined>): Promise<{ runIds: string[]; refused: Array<{ target: T; reason: string }> }> => {
  const runIds: string[] = []
  const refused: Array<{ target: T; reason: string }> = []
  for (const target of targets) {
    try { runIds.push(await start(target)) } catch (error) {
      if (!(error instanceof HttpError && error.status >= 400 && error.status < 500)) throw error
      // A refusal raised after the run was recorded still leaves a run to follow.
      const run = await existing(target)
      if (run) runIds.push(run)
      else refused.push({ target, reason: refusalText(error) })
    }
  }
  if (!runIds.length && refused.length) throw new ToolRejectedError(refused.every(entry => entry.reason === refused[0]!.reason)
    ? refused[0]!.reason : refused.map(entry => `${entry.target}: ${entry.reason}`).join('\n'))
  return { runIds, refused }
}
const finalCutOwner = (workspace: ProductionWorkspace): string => `episode:${workspace.episodeId}`

const scopeOf = (workspace: ProductionWorkspace) => ({ type: 'project' as const, id: workspace.projectId })

/** How each capability chain is started: the same request a studio button sends. */
const CHAINS: Record<Parameters<ProductionPorts['chains']['invoke']>[2]['chain'], { chainKey: ChainKey; thread: 'episode' | 'style' | 'production_watch'; docType?: DocumentTarget['docType']; fallback: [string, string] }> = {
  screenplay: { chainKey: 'writing.screenplay', thread: 'episode', docType: 'episode_script', fallback: ['Write the script.', '撰写文案。'] },
  style: { chainKey: 'style.bind', thread: 'style', fallback: ['Set the visual style for this video.', '为这条视频设定画面风格。'] },
  assets_extract: { chainKey: 'assets.extract', thread: 'episode', docType: 'episode_script', fallback: ['Extract the assets of this episode and plan their reference images.', '抽取本集资产并规划参考图。'] },
  assets_revise: { chainKey: 'assets.curation', thread: 'episode', fallback: ['Revise the assets.', '修订资产。'] },
  storyboard: { chainKey: 'writing.storyboard', thread: 'episode', docType: 'storyboard', fallback: ['Write the storyboard from the script.', '依据文案撰写分镜。'] },
  shots_compile: { chainKey: 'production.storyboard_to_video', thread: 'episode', docType: 'storyboard', fallback: ['Compile the storyboard into video nodes.', '把当前分镜表编译成视频节点。'] },
  shot_revise: { chainKey: 'production.storyboard_to_video', thread: 'episode', docType: 'storyboard', fallback: ['Revise the video prompt of these shots.', '修订这些镜头的视频提示词。'] },
  watch: { chainKey: 'production.watch', thread: 'production_watch', fallback: ['Watch materials', '查看素材'] },
  review: { chainKey: 'production.review', thread: 'episode', fallback: ['Look at the rendered shots.', '查看已生成的镜头。'] },
}

/** The agent reads every result from the workspace, never the advisory review report: it skips the review call. */
/**
 * A writing call's message: the person's words first and unchanged, then what the agent adds,
 * marked as an addition that gives way to those words wherever the two differ.
 */
const callText = (locale: MinaLocale, input: { request: string; instruction?: string | undefined }): string => {
  const request = input.request.trim()
  const instruction = input.instruction?.trim()
  if (!instruction) return request
  const label = zh(locale)
    ? request ? '补充说明（调用方补充；与上面用户原话不一致时，按用户原话）' : '补充说明'
    : request ? 'Additional direction (added by the caller; where it differs from the person\'s words above, follow the person)' : 'Additional direction'
  return [request, `${label}:\n${instruction}`].filter(Boolean).join('\n\n')
}

/** A message part holds 20 000 characters; a longer call text is split across parts, never cut (docs/design/agent-plaza/30 §A). */
const textParts = (text: string) => Array.from({ length: Math.max(1, Math.ceil(text.length / 20_000)) }, (_, index) => ({ type: 'text' as const, text: text.slice(index * 20_000, (index + 1) * 20_000) }))

/** The document actor as the agent reads it. */
const authorName = (actor: string | undefined): 'person' | 'agent' | 'system' => actor === 'human' ? 'person' : actor === 'ai' ? 'agent' : 'system'
const authorOf = (actor: string | undefined): { by?: 'person' | 'agent' | 'system' } => actor ? { by: authorName(actor) } : {}

const runIntentOf = (chain: keyof typeof CHAINS, intent: Parameters<ProductionPorts['chains']['invoke']>[2]['intent'], detail?: 'quality' | 'economy'): RunIntent => {
  const skipReview = true
  if (intent.kind === 'edit_image') return { mode: 'edit_asset_image', target: intent.target,
    sources: intent.sources.map(source => ({ kind: source.kind, role: source.role, ...(source.ref ? { ref: source.ref } : {}), ...(source.note ? { note: source.note } : {}) })),
    replace: intent.replace, ...(intent.resultPolicy ? { resultPolicy: intent.resultPolicy } : {}) }
  if (intent.kind === 'extract_episode') return { mode: 'extract_episode_assets', skipReview }
  if (intent.kind === 'compile_episode') return { mode: 'compile_episode_videos', skipReview }
  if (intent.kind === 'fill_gaps') return { mode: 'fill_gaps', targetIds: intent.targetIds, ...(intent.retryPlanId ? { retryPlanId: intent.retryPlanId } : {}), skipReview }
  if (intent.kind === 'watch') return { mode: 'watch_media', items: intent.items, ...(detail ? { detail } : {}), skipReview }
  if (intent.kind === 'review') return { mode: 'review_shots', shots: intent.shots, ...(intent.editing ? { editing: intent.editing } : {}), ...(detail ? { detail } : {}), skipReview }
  // The agent compiles shots as its own step once the storyboard is accepted: writing it never rewrites video nodes.
  const documentOnly = chain === 'storyboard' ? { documentOnly: true } : {}
  if (intent.kind === 'revise') return { mode: 'revise',
    ...(chain === 'assets_revise' && intent.assetEdits ? { assetEdits: intent.assetEdits } : {}),
    ...(chain === 'assets_revise' && intent.priorImagePlanId ? { priorImagePlanId: intent.priorImagePlanId } : {}), ...(intent.targetIds?.length ? { targetIds: intent.targetIds } : {}),
    ...(intent.baseVersion ? { baseVersion: intent.baseVersion } : {}), skipReview, ...documentOnly }
  return chain === 'storyboard' ? { mode: 'write_episode_storyboard', skipReview, documentOnly: true, ...(intent.kind === 'generate' && intent.redivide ? { redivide: true } : {}),
    ...(intent.kind === 'generate' && intent.baseVersion ? { baseVersion: intent.baseVersion } : {}) } : { mode: 'generate', skipReview }
}

const targetStatus = (status: string | undefined): JobTargetStatus =>
  status === 'succeeded' ? 'succeeded' : status === 'failed' ? 'failed' : status === 'cancelled' ? 'cancelled' : 'pending'

const mediaCounts = (node: WorkflowCanvasNode) => {
  const counts = { inputImages: 0, firstFrame: 0, lastFrame: 0, referenceAudios: 0, referenceImages: 0, referenceVideos: 0 }
  const slots = 'mediaSlots' in node.data ? node.data.mediaSlots ?? {} : {}
  for (const [slot, items] of Object.entries(slots)) if (slot in counts) counts[slot as keyof typeof counts] = items?.length ?? 0
  return counts
}

const textOf = (message: ChatMessage): string => message.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n').trim()

/**
 * The video-studio pack's ports over the platform's public services (docs/design/agent-plaza/08
 * §3). Everything an agent does here is an operation the studio already offers a person: a
 * chain message in the episode's conversation, a run of a canvas node, a composition.
 */
export const createProductionPorts = (deps: ProductionAdapterDeps): ProductionPorts => {
  const canvasOf = async (accountId: string, workflowId: string) => {
    const workflow = await deps.workflowDefinitions.findById(workflowId)
    if (!workflow || workflow.accountId !== accountId) return undefined
    await deps.canvasRooms.ensureEmptyWorkflow(workflow)
    return { workflow, snapshot: await deps.canvasRooms.snapshotForWorkflow(workflow) }
  }
  // Run ids come from the session's own job records; the account is checked all the same, since the run service itself does not.
  const existingRun = async (session: SessionRef, workspace: ProductionWorkspace, idempotencyKey: string): Promise<string | undefined> =>
    (await deps.workflows.findRunByIdempotencyKey(session.accountId, workspace.workflowId, idempotencyKey))?.id
  const ownsRun = async (accountId: string, runId: string): Promise<boolean> =>
    (await deps.workflows.getRunAccessFacts(runId).catch(() => undefined))?.accountId === accountId
  const estimateNodes = async (accountId: string, nodes: readonly WorkflowCanvasNode[], unit: string): Promise<AgentCostEstimate> => {
    let credits = 0, priced = false
    for (const node of nodes) {
      if (node.data.nodeType !== 'image_generation' && node.data.nodeType !== 'video_generation') continue
      const task = node.data.config.task
      if (!task) continue
      // A model the account pays its own provider for has no platform price: the count still tells the person what will be made.
      // A missing price only hides the amount; a missing connection means the work cannot run at all, and says so before anyone approves it.
      const estimate = await deps.tasks.estimateTaskCost({ draft: task as TaskDraftConfig, mediaCounts: mediaCounts(node) }, accountId).catch((error: unknown) => {
        if (accessRefusal(error)) throw new Error(refusalText(error, task.model))
        return undefined
      })
      if (estimate) { credits += estimate.estimatedCost; priced = true }
    }
    return { ...(priced ? { credits: Math.round(credits * 100) / 100 } : {}), units: [{ label: unit, count: nodes.length }] }
  }
  /** Check each picture independently. A stale supplement cannot invalidate its state's primary. */
  const currentStylePlan = (items: readonly PlanItem[], assets: readonly StoryAsset[],
    style: Awaited<ReturnType<StyleProfileService['find']>>) => {
    const owner = new Map(assets.flatMap(asset => asset.variants.map(variant => [variant.id, { asset, variant }] as const)))
    const styleRevision = assetStyleRevision(style?.image)
    const outdated = new Set<string>(), unrestyled = new Set<string>(), restyled = new Set<string>()
    const restyledKeys = new Set<string>()
    const current: PlanItem[] = []
    for (const item of items) {
      if (item.status !== 'planned' || !item.nodes.length || item.identity?.kind !== 'asset_variant') continue
      const found = owner.get(item.identity.variantId)
      if (!found) { outdated.add(item.identity.variantId); continue }
      const { asset, variant } = found
      const key = item.identity.renderKey ?? assetAnchorRenderKey(asset.assetType)
      const ref = key === assetAnchorRenderKey(asset.assetType) ? variant.refKey : `${variant.refKey}#${key}`
      const result = restyleAssetPlanItems([item], style?.image)
      if (result.unrestyledVariantIds.length) { unrestyled.add(ref); continue }
      const updated = result.items[0]!
      if (updated.nodes.some(node => {
        const profile = node.nodeType === 'image_generation' ? node.assetBinding?.profile : undefined
        return profile?.sourceRevision && profile.sourceRevision !== assetReferenceRevision(asset, variant, profile.renderKey ?? key)
      })) { outdated.add(ref); continue }
      if (result.restyledVariantIds.length) { restyled.add(variant.id); restyledKeys.add(item.key) }
      current.push(updated)
    }
    return {
      styleVersion: style?.version ?? 0, styleRevision, owner,
      versions: [...owner.values()].map(({ asset, variant }) => ({
        assetId: asset.id, assetVersion: asset.updatedAt, id: variant.id, version: variant.updatedAt, ref: variant.refKey, label: variant.isDefault ? asset.name : `${asset.name} · ${variant.title}`,
        ...(variant.productionContext?.references?.length ? { views: assetReferenceRequirements(asset, variant)
          .filter(view => view.renderKey !== assetAnchorRenderKey(asset.assetType)).map(({ renderKey, title }) => ({ renderKey, title })) } : {}),
        images: asset.images.filter(image => image.variantId === variant.id).map(image => [image.id, image.updatedAt] as const).sort(),
      })),
      items: current, restyledKeys, restyledVariantIds: [...restyled],
      unrestyledRefs: [...unrestyled], outdatedRefs: [...outdated],
    }
  }
  /** Only a fresh request with no plan id may resolve the latest plan. */
  const imagePlanOf = async (session: SessionRef, workspace: ProductionWorkspace, planId: string | undefined) => {
    const plan = planId
      ? await deps.plans.getPlan(session.accountId, planId).catch(() => undefined)
      : await deps.plans.findLatestPlan({ accountId: session.accountId, chainKey: 'assets.extract', imagePurpose: 'batch', workflowId: workspace.workflowId })
    if (!plan?.planGraph || plan.status === 'failed' || !plan.planGraph.items.some(item => item.status === 'planned' && item.nodes.length) || (planId && planId !== plan.id) || plan.accountId !== session.accountId || plan.workflowId !== workspace.workflowId
      || (plan.projectId && plan.projectId !== workspace.projectId) || plan.chainKey !== 'assets.extract') {
      throw new ExecutionRefusal('plan_changed', 'This image plan is unavailable in the current workspace. Request a new image plan.')
    }
    const edit = plan.planGraph.imagePurpose === 'edit'
    if (edit && !planId) throw new ExecutionRefusal('plan_changed', 'An image edit requires its own explicit image plan id.')
    return { plan, edit }
  }
  /** Price, approval and placement use the same choices, sources and receipts. */
  const selectImageWork = async (session: SessionRef, workspace: ProductionWorkspace,
    input: { only?: readonly string[] | undefined; regenerate?: readonly string[] | undefined }, planId?: string) => {
    const { plan, edit } = await imagePlanOf(session, workspace, planId)
    const [assets, style, saved, canvas, latest, pending] = await Promise.all([
      deps.assets.listAssets(session.accountId, scopeOf(workspace), {}),
      deps.styles.find(session.accountId, scopeOf(workspace)),
      deps.imageBindings?.planReceipts?.(session.accountId, plan.id),
      canvasOf(session.accountId, workspace.workflowId),
      deps.workflows.listNodeRuntime(workspace.workflowId, session.accountId),
      deps.workflows.listPendingRunNodeIds(workspace.workflowId, session.accountId),
    ])
    if (!canvas) throw new ExecutionRefusal('plan_changed', 'The canvas is unavailable.')
    const runtime = [...latest, ...pending.map(nodeId => ({ nodeId, status: 'queued' }))]
    const receipts = imageReceipts(plan.id, saved, canvas.snapshot.nodes, new Map(latest.map(row => [row.nodeId, row])), new Set(pending))
    const current = currentStylePlan(plan.planGraph!.items, assets.items, style)
    const variants = new Map([...current.owner.values()].map(({ variant }) => [variant.refKey, variant.id]))
    const regenerate = (input.regenerate ?? []).map(ref => {
      const id = variants.get(ref)
      if (!id) throw new ExecutionRefusal('plan_changed', 'The state named for regeneration no longer exists.')
      return id
    })
    const work = remainingImagePlan(session, current.items, current.owner, current.styleRevision,
      { only: input.only, regenerate, edit, receipts })
    const refresh = new Set(work.refreshItemKeys)
    const redrawn = new Set(work.items.flatMap(item => refresh.has(item.key) && item.identity?.kind === 'asset_variant' ? [item.identity.variantId] : []))
    if (regenerate.some(id => !redrawn.has(id))) throw new ExecutionRefusal('plan_changed', 'The selection has no available primary plan for that state.')
    for (const item of work.items) if (current.restyledKeys.has(item.key)) refresh.add(item.key)
    return { plan, canvas, runtime, regenerate, styled: { ...current, ...work, refreshItemKeys: [...refresh] } }
  }
  const prepareCanvasRuns = async (session: SessionRef, workspace: ProductionWorkspace,
    inputs: Array<{ selectedNodeId: string; targetNodeIds?: string[] }>, projection?: ImageProjection): Promise<PreparedTarget[]> => {
    const mode = await deps.generationProfiles.realPersonMode(session.accountId, workspace.workflowId)
    const prepared = await deps.workflows.prepareRestrictedRuns(session.accountId, workspace.workflowId, inputs, mode,
      projection?.project).catch((error: unknown) => {
      if (error instanceof ExecutionRefusal) throw error
      if (error instanceof HttpError && error.code.startsWith('WORKFLOW_')) throw new ExecutionRefusal('plan_changed', error.fallbackMessage)
      throw new ExecutionRefusal('price_unavailable', 'One or more required generation prices could not be verified.')
    })
    // A legacy shot graph can still include an implicit asset generator. Do not
    // let a video approval become an image approval, even for a free provider.
    if (!projection && prepared.some(item => item.rendersAssetImage)) throw new ExecutionRefusal('plan_changed',
      zh(session.locale) ? '旧镜头节点包含额外的资产生图操作，请重新编译相关镜头。' : 'Recompile legacy shots containing implicit asset image generation.')
    return prepared.map(item => ({
      terms: { key: item.key, label: item.key, automatic: false, dependsOn: [], semanticHash: item.constraints.semanticHash,
        selection: { workflowId: workspace.workflowId, realPersonMode: mode },
        charges: Object.entries(item.constraints.nodes).map(([node, price]) => ({
          key: node, pricing: price.billingMode === 'byok' ? 'byok' : price.credits > 0 ? 'platform' : 'free',
          credits: price.credits, usageHash: price.usageHash,
          units: [{ label: `${price.model} · ${price.metric}`.slice(0, 120), count: Math.ceil(price.usage) }],
        })) },
      accept: async (tx, key) => {
        try {
          await guardProductionAdmission(tx, session.accountId, workspace, mode)
          const run = await item.insert(tx, key)
          if (projection) await projection.place(tx, item.key)
          return { kind: 'workflow_run', refId: run.id, publish: async () => {
            if (projection) await canvasOf(session.accountId, workspace.workflowId)
            await run.publish()
          } }
        } catch (error) {
          if (error instanceof HttpError && error.status === 409) throw new ExecutionRefusal('plan_changed', error.fallbackMessage)
          throw error
        }
      },
    }))
  }
  /** Historical retries remain readable and cancellable. Probes never publish messages. */
  const retryRunOf = async (session: SessionRef, run: ChatAssistantRun): Promise<ChatAssistantRun | undefined> => {
    if (run.status !== 'failed' || !passingFailure(run)) return undefined
    const original = await deps.chat.getMessage(session.accountId, run.threadId, run.userMessageId).catch(() => undefined)
    const clientId = original?.clientMessageId
    if (!clientId || clientId.endsWith(RETRY_SUFFIX)) return undefined
    const retry = await deps.chatRepository.findMessageByClientId(run.threadId, `${clientId}${RETRY_SUFFIX}`)
    return retry ? await deps.chatRepository.findAssistantRun({ accountId: session.accountId, userMessageId: retry.id }) : undefined
  }
  /** Whether a run is itself the retry of another. */
  const isRetry = async (session: SessionRef, run: ChatAssistantRun): Promise<boolean> => {
    const message = await deps.chat.getMessage(session.accountId, run.threadId, run.userMessageId).catch(() => undefined)
    return Boolean(message?.clientMessageId?.endsWith(RETRY_SUFFIX))
  }
  /** Follow a previously accepted successor, if one exists. */
  const currentChainRun = async (session: SessionRef, runId: string) => {
    const run = await deps.chatRepository.findAssistantRun({ accountId: session.accountId, runId })
    if (!run) return run
    return await retryRunOf(session, run) ?? run
  }
  /**
   * The models this canvas renders with: the video model with the clip lengths it offers (a model
   * the registry does not know has no stated range) and its frame, the image model, and for each
   * whether any connection can run it.
   */
  const generationFacts = async (accountId: string, workflowId: string): Promise<Pick<WorkspaceOverview, 'video' | 'image' | 'realPerson' | 'continuity'>> => {
    const [profile, on, available, continuity] = await Promise.all([
      deps.generationProfiles.resolve(accountId, { workflowId }).catch(() => undefined),
      deps.generationProfiles.realPersonMode(accountId, workflowId).catch(() => false),
      deps.generationProfiles.realPersonAvailable(accountId).catch(() => false),
      deps.generationProfiles.shotContinuity(accountId, workflowId).catch(() => true),
    ])
    const realPerson = { on, available }
    if (!profile) return { realPerson, continuity }
    const [videoUnavailable, imageUnavailable] = await Promise.all([
      deps.generationAccess?.(accountId, 'video', profile.videoDefaults.providerName, profile.videoDefaults.model).catch(() => undefined),
      deps.generationAccess?.(accountId, 'image', profile.imageDefaults.providerName, profile.imageDefaults.model).catch(() => undefined),
    ])
    const base = { model: profile.videoDefaults.model, defaultSeconds: profile.videoDefaults.defaultDurationSeconds,
      ...(profile.videoDefaults.aspectRatio ? { aspect: profile.videoDefaults.aspectRatio } : {}), ...(videoUnavailable ? { unavailable: videoUnavailable } : {}) }
    const image = { model: profile.imageDefaults.model, ...(imageUnavailable ? { unavailable: imageUnavailable } : {}) }
    try {
      const probe = createVideoCapabilityProbe(deps.modelRegistry, profile)
      const range = probe.durationRange()
      // Whether clips of a reference video can be bound to a shot at all with this model.
      const withClips = { ...base, referenceVideos: probe.maxVideos > 0, takesImages: probe.maxImages > 0, ...(continuationFirstFrameOnly(probe) ? { firstFrameOnly: true } : {}) }
      return { video: range ? { ...withClips, minSeconds: range.min, maxSeconds: range.max } : withClips, image, realPerson, continuity }
    } catch { return { video: base, image, realPerson, continuity } }
  }
  /** What the agent should know about the storyboard beyond its shots; facts, never a gate. */
  /** Composition headers in a storyboard shot (【构图N｜…】 / [Comp N | …]); a shot without one is one composition. */
  const compositionCount = (body: string): number => Math.max(1, (body.match(/^\s*(?:【\s*构图\s*\d+|\[\s*Comp\s*\d+)/gim) ?? []).length)
  const storyboardFacts = (
    imageless: string[],
    storyboard: { id: string; version: number; updatedAt: string; content: string },
    parsed: ReturnType<typeof parseStoryboardProtocol> | undefined,
    assets: ReadonlyArray<{ name: string; updatedAt: string }>,
  ): NonNullable<WorkspaceOverview['storyboard']> => {
    const changedAfter = assets.filter(asset => asset.updatedAt > storyboard.updatedAt).map(asset => asset.name)
    // How finely it is divided: a shot is one generation, so many single-composition shots means
    // a cut was turned into a generation (docs/design/agent-plaza/15). A fact, never a gate.
    const single = (parsed?.value ?? []).filter(shot => compositionCount(shot.body) <= 1).length
    return { id: storyboard.id, version: storyboard.version, updatedAt: storyboard.updatedAt,
      ...(single ? { singleComposition: single } : {}),
      ...(changedAfter.length ? { assetsChangedAfter: changedAfter.slice(0, 20) } : {}),
      ...(imageless.length ? { imagelessRefs: imageless.slice(0, 20) } : {}),
      ...(parsed?.errors.length ? { problems: parsed.errors.length } : {}) }
  }
  const observations = new WeakMap<WorkspaceOverview, Parameters<typeof productionDeliveryGuard>[0]>()
  const overview = async (session: SessionRef, workspace: ProductionWorkspace): Promise<WorkspaceOverview> => {
    const scope = scopeOf(workspace)
    const [script, storyboard, style, assetList, canvas, runtime, compositions, episode, generation, links, reference, pendingRunNodes, latestPlan] = await Promise.all([
      deps.documents.findCurrentDocument(session.accountId, scope, 'episode_script', workspace.episodeId),
      deps.documents.findCurrentDocument(session.accountId, scope, 'storyboard', workspace.episodeId),
      deps.styles.find(session.accountId, scope),
      deps.assets.listAssets(session.accountId, scope, {}),
      canvasOf(session.accountId, workspace.workflowId),
      deps.workflows.listNodeRuntime(workspace.workflowId, session.accountId).catch(() => []),
      deps.compositions.list(session.accountId, finalCutOwner(workspace), 1),
      deps.episodes.findEpisodeByWorkflow(session.accountId, workspace.workflowId).catch(() => undefined),
      generationFacts(session.accountId, workspace.workflowId),
      deps.episodeAssets?.listLinksForEpisode?.(session.accountId, workspace.episodeId),
      deps.references?.current(session.accountId, workspace.episodeId).catch(() => undefined),
      deps.workflows.listPendingRunNodeIds(workspace.workflowId, session.accountId).catch(() => [] as string[]),
      deps.plans.findLatestPlan({ accountId: session.accountId, chainKey: 'assets.extract', imagePurpose: 'batch', workflowId: workspace.workflowId, includeItems: false }),
    ])
    const imagePlan = latestPlan?.planGraph?.imagePurpose === 'batch' && latestPlan.accountId === session.accountId && latestPlan.chainKey === 'assets.extract'
      && latestPlan.workflowId === workspace.workflowId && (!latestPlan.projectId || latestPlan.projectId === workspace.projectId)
      ? imagePlanFacts(latestPlan.id, latestPlan.planGraph.items, assetList.items) : undefined
    const pendingInRun = new Set(pendingRunNodes)
    const variantIds = assetList.items.flatMap(asset => asset.variants.map(variant => variant.id))
    const [pending, kept] = await Promise.all([
      deps.imageCandidates?.candidates(session.accountId, variantIds).catch(() => []) ?? [],
      deps.imageCandidates?.keptChoices?.(session.accountId, variantIds).catch(() => []) ?? [],
    ])
    const waiting = new Map<string, string[]>()
    for (const candidate of pending) {
      const ids = waiting.get(candidate.variantId) ?? []
      ids.push(candidate.mediaObjectId)
      waiting.set(candidate.variantId, ids)
    }
    const chosen = new Set(kept)
    const taskIds = [...new Set([...runtime.flatMap(entry => entry.latestTaskId ? [entry.latestTaskId] : []), ...(canvas?.snapshot.nodes ?? []).flatMap(node => 'mediaView' in node.data && node.data.mediaView?.taskId ? [node.data.mediaView.taskId] : [])])]
    const taskRows = taskIds.length ? await deps.db.select({
      id: tasks.id, status: tasks.status,
      // In a single-table SELECT the builder strips column qualifiers. Name
      // the outer table explicitly so id/account_id never bind to the inner row.
      syncing: sql<boolean>`case when ${tasks.kind} = 'image_generation' and ${tasks.status} = 'succeeded' then
        exists (select 1 from ${storyAssetImageSyncJobs} where ${storyAssetImageSyncJobs.taskId} = ${tasks}.id
          and ${storyAssetImageSyncJobs.accountId} = ${tasks}.account_id
          and ${storyAssetImageSyncJobs.status} in ('pending', 'waiting', 'ready', 'retry')) else false end`,
      submitted: sql<boolean>`${tasks.externalTaskId} is not null`,
      // The active receipt need not expose any provider response, id or address to the workspace.
      receipt: sql<string | null>`case when ${tasks.status} = 'running' then
        (select coalesce(${taskProviderReceipts.result}->>'status', ${taskProviderReceipts.state}) from ${taskProviderReceipts}
          where ${taskProviderReceipts.taskId} = ${tasks}.id) end`,
      output: tasks.output, error: tasks.errorMessage, code: tasks.errorCode, messageKey: tasks.errorMessageKey, media: sql<TaskConfig['media'] | null>`${tasks.config}->'media'` }).from(tasks).where(and(eq(tasks.accountId, session.accountId), inArray(tasks.id, taskIds))) : []
    const taskMap = new Map(taskRows.map(row => [row.id, row]))
    const runtimeByNode = new Map(runtime.map(entry => [entry.nodeId, entry]))
    // What an unpinned node's output reads as: its latest task, or the latest that succeeded when that one did not (design 37 §1).
    const shownOutputTask = (entry: typeof runtime[number] | undefined) => entry?.status === 'succeeded' ? entry.latestTaskId : entry?.latestSucceededTaskId ?? entry?.latestTaskId
    const nodes = new Map((canvas?.snapshot.nodes ?? []).map(node => [node.id, node]))
    const bindings = storyboard && canvas ? documentShotBindings(canvas.snapshot.shotBindings, storyboard.id) : new Map()
    const selected: SelectedTake[] = []
    const shots: ShotFact[] = []
    // A continuing shot's prompt as its take on show was rendered from, read after the list (40 §1.4).
    const renderedPrompts = new Map<ShotFact, string>()
    const continuityOn = generation.continuity !== false
    const parsedStoryboard = storyboard ? parseStoryboardProtocol(normalizeStoryboardText(storyboard.content)) : undefined
    const currentStyle = styleDigest(style)
    // One binding rule for the compiler, the staleness and these facts (docs/design/agent-plaza/35).
    const assetStyle = assetStyleRevision(style?.image)
    const receipts = imagePlan && latestPlan ? imageReceipts(latestPlan.id,
      await deps.imageBindings?.planReceipts?.(session.accountId, latestPlan.id), canvas?.snapshot.nodes ?? [], runtimeByNode, pendingInRun) : undefined
    const visualViews = visualOverview(imagePlan ? latestPlan?.planGraph?.items ?? [] : [],
      canvas?.snapshot.nodes ?? [], runtimeByNode, pendingInRun, assetStyle, new Set(taskRows.filter(task => task.syncing).map(task => task.id)), receipts)
    if (imagePlan && latestPlan?.planGraph) {
      const current = currentStylePlan(latestPlan.planGraph.items, assetList.items, style)
      try {
        const work = remainingImagePlan(session, current.items, current.owner, assetStyle,
          { regenerate: [], edit: false, receipts })
        if (work.recovery.length) {
          imagePlan.issues.push(...work.recovery)
          imagePlan.canRetry = false
        }
        // Only dependencies can exclude otherwise selected work. Keep the usual case read-only and cheap.
        const hasDependencies = work.items.some(item => item.nodes.some(node => node.mediaSlots.some(slot =>
          slot.source.type === 'plan_node_output' || slot.source.type === 'canvas_node_output')))
        const skipped = hasDependencies ? projectAssetPlanItems(
          structuredClone({ nodes: canvas?.snapshot.nodes ?? [], edges: canvas?.snapshot.edges ?? [] }),
          { planId: latestPlan.id, items: work.items, episodeId: workspace.episodeId, sectionTitle: 'Assets' }).skippedItemKeys.length : 0
        imagePlan.remaining = work.items.length - skipped
      } catch (error) {
        imagePlan.remaining = 0
        // A stale plan still has useful diagnostics. Final admission rechecks its entire selection.
        if (!(error instanceof ExecutionRefusal)) throw error
      }
    }
    const resolveVisual = shotVisualResolver(assetList.items, assetStyle, new Map(links?.map(link => [link.storyAssetId, link.usages ?? []])))
    const imageless = new Set<string>()
    const legacy = legacyAssetDependencies(canvas?.snapshot.nodes ?? [])
    const imageOf = new Map(assetList.items.flatMap(asset => asset.images.map(image => [image.mediaObjectId, { asset, image }] as const)))
    // Which style version an image was made under, read from the style history only when some image predates the current one.
    const styleVersionOf = new Map<string, number>()
    if (deps.styles.history && assetList.items.some(asset => asset.images.some(image => image.profile?.styleRevision && image.profile.styleRevision !== assetStyle))) {
      for (const revision of await deps.styles.history(session.accountId, scope).catch(() => [])) styleVersionOf.set(assetStyleRevision(revision.after.image), revision.version)
    }
    const boundFact = (entry: { ref: string; media: string }): NonNullable<ShotFact['bound']>[number] => {
      if (entry.media === NO_IMAGE_MEDIA) return { ref: entry.ref, media: 'none' }
      const found = imageOf.get(entry.media)
      const variant = found?.asset.variants.find(item => item.id === found.image.variantId)
      const outdated = found && variant ? assetImageOutdatedReasons(found.asset, variant, found.image, { styleRevision: assetStyle }) : []
      return { ref: entry.ref, media: entry.media, ...(found ? { image: found.image.refKey } : { missing: true }), ...(outdated.length ? { outdated } : {}) }
    }
    const storyboardShots = parsedStoryboard?.value ?? []
    // A continuation of a unit further back: the units between play, then the picture returns to that unit's last frame.
    const unitsBetween = (shot: typeof storyboardShots[number]): { between?: number } => {
      const between = storyboardShots.indexOf(shot) - storyboardShots.findIndex(entry => entry.shotId === shot.continues?.shotId) - 1
      return between > 0 ? { between } : {}
    }
    for (const shot of storyboardShots) {
      if (!shot.shotId) continue
      const named = extractReferences(shot.body).filter(reference => reference.kind !== 'voice' && reference.kind !== 'upload')
      const shotId = shot.shotId
      const resolve = (ref: string) => resolveVisual(shotId, ref)
      const namedRefs = named.map(reference => {
        const selected = resolve(reference.refKey)
        if (selected?.media === NO_IMAGE_MEDIA) imageless.add(selected.ref)
        return selected?.ref ?? reference.refKey
      })
      const base = { id: shot.shotId, index: shot.index, title: shot.title ?? '', ...(shot.duration?.kind === 'seconds' ? { seconds: shot.duration.seconds } : {}),
        ...(named.length ? { refs: [...new Set(named.map(reference => reference.refKey))], visualRefs: [...new Set(namedRefs)] } : { unreferenced: true }),
        ...(continuityOn && shot.continues ? { continues: { shot: shot.continues.shotId, ...(shot.continues.basis ? { basis: shot.continues.basis } : {}), ...unitsBetween(shot) } } : {}),
        ...(continuityOn && shot.unreadContinuation ? { continuationUnread: shot.unreadContinuation } : {}) }
      const binding = bindings.get(shot.shotId)
      const video = binding ? nodes.get(binding.video) : undefined
      if (!binding || !video || video.data.nodeType !== 'video_generation') { shots.push({ ...base, status: 'not_compiled' }); continue }
      const state = runtimeByNode.get(video.id)
      const target = binding.group && nodes.has(binding.group) ? binding.group : video.id
      // A node a run has yet to start (a continuation waiting for the shot it continues) is rendering.
      const status: ShotFact['status'] = pendingInRun.has(video.id) ? 'running' : !state?.status ? 'ready'
        : state.status === 'succeeded' ? 'succeeded' : state.status === 'failed' || state.status === 'cancelled' ? 'failed' : 'running'
      // A reference being analysed again is not judged until its new breakdown stands.
      const compiledContinues = video.data.config.planItemRef?.compileInputs?.continues
      const staleReasons = shotCompileStaleness(video.data.config.planItemRef?.compileInputs, { shot, assets: assetList.items, style: currentStyle,
        bindingChanged: (ref, media) => {
          const selected = resolve(ref)
          return !selected ? 'unknown' : selected.media === media ? 'same' : 'changed'
        }, continuity: continuityOn,
        ...(compiledContinues ? { continuationLinked: readsLastFrameOf(video, bindings.get(compiledContinues)?.video) } : {}),
        ...(reference?.status === 'analyzing' ? {} : { referenceVideo: referenceFollowDigest(reference, referenceShotsOf(shot.body)) }) })
      if (legacy.has(video.id) && !staleReasons.includes('reference_changed')) staleReasons.push('reference_changed')
      const view = video.data.mediaView
      const task = taskMap.get(view?.taskId ?? state?.latestTaskId ?? '')
      // A continuation renders from the continued shot's video as it was then; that video may since have another version on show.
      const continued = continuityOn && shot.continues ? shot.continues : undefined
      const previousVideo = continued ? nodes.get(bindings.get(continued.shotId)?.video ?? '') : undefined
      const previousShown = previousVideo && previousVideo.data.nodeType === 'video_generation'
        ? previousVideo.data.mediaView?.taskId ?? shownOutputTask(runtimeByNode.get(previousVideo.id)) : undefined
      const readFrom = previousVideo ? Object.values(task?.media ?? {}).flatMap(items => Array.isArray(items) ? items : [])
        .find(input => input.source && 'nodeId' in input.source && input.source.nodeId === previousVideo.id) : undefined
      const readTask = readFrom?.source && 'taskId' in readFrom.source ? readFrom.source.taskId : undefined
      const continuedFromEarlierVersion = Boolean(readTask && previousShown && readTask !== previousShown)
      // Its video was rendered before it continued that shot: it does not open on that shot's last frame at all.
      const renderedWithoutContinuation = Boolean(previousVideo && task && !readFrom)
      const previousState = previousVideo ? runtimeByNode.get(previousVideo.id) : undefined
      const waitingFor = continued && pendingInRun.has(video.id) && previousVideo?.data.nodeType === 'video_generation' && !previousVideo.data.mediaView?.taskId
        && (pendingInRun.has(previousVideo.id) || (previousState?.status && previousState.status !== 'succeeded' && previousState.status !== 'failed' && previousState.status !== 'cancelled'))
        ? continued.shotId : undefined
      const resources = task?.output?.resources ?? []
      const resource = view?.outputResourceId ? resources.find(r => r.id === view.outputResourceId) : view?.outputIndex !== undefined ? resources[view.outputIndex] : resources.find(r => r.kind === 'video')
      // A continuation whose opening frame (the continued shot's last frame) failed registration is fixed at that shot or by a cut.
      const facts = { error: task?.error, rejection: task?.code === 'MEDIA_REVIEW_TAIL_REJECTED' ? 'continued_tail' as const
        : task?.messageKey === 'api_error_provider_real_person_rejected' || (task?.code && realPersonRejectionCode(task.code)) ? 'real_person' as const : undefined, videoMediaObjectId: resource?.kind === 'video' ? resource.mediaObjectId : undefined }
      const promptEdited = shotPromptEdited(video.data.config.planItemRef?.compileInputs, video.data.config.task?.prompt)
      // The video on show was rendered from other inputs than the node holds now (an earlier prompt or references).
      const shownTask = view?.taskId ?? state?.latestTaskId
      if (shownTask && facts.videoMediaObjectId) selected.push({ shot: shot.shotId, node: video.id, task: shownTask, pinned: Boolean(view?.taskId), media: facts.videoMediaObjectId })
      const renderedDigest = shownTask ? state?.inputDigests?.[shownTask] : undefined
      const earlierInputs = Boolean(renderedDigest && renderedDigest !== storyboardNodeInputDigest(video))
      const recordedRefs = video.data.config.planItemRef?.compileInputs?.refs ?? []
      const visualRefs = [...new Set([...namedRefs, ...recordedRefs.map(item => resolve(item.ref)?.ref ?? item.ref)])]
      const tail = resource?.kind === 'video' ? shotTailOf(resources, resource.id) : undefined
      const active = state?.latestTaskId ? taskMap.get(state.latestTaskId) : undefined
      const phase = status !== 'running' || waitingFor ? undefined
        : active?.status === 'preparing' ? 'preparing'
        : active?.status !== 'running' ? 'queued'
        : active.receipt === 'succeeded' ? 'receiving'
        : active.receipt === 'unknown' ? 'reconciling'
        : active.submitted || active.receipt === 'submitted' ? 'submitted' : 'submitting'
      const waitingForIndex = waitingFor && storyboardShots.find(item => item.shotId === waitingFor)?.index
      shots.push({ ...base, target, node: video.id, status, ...(phase ? { phase } : {}), ...(waitingForIndex ? { waitingForIndex } : {}), inputDigest: storyboardNodeInputDigest(video),
        ...(recordedRefs.length ? { bound: recordedRefs.map(boundFact), visualRefs } : {}),
        ...(status === 'succeeded' && earlierInputs ? { renderedFromEarlierInputs: true } : {}),
        ...(staleReasons.length ? { stale: true, staleReasons } : {}),
        ...(promptEdited ? { promptEdited: true } : {}),
        ...(status === 'succeeded' && continuedFromEarlierVersion ? { continuedFromEarlierVersion: true } : {}),
        ...(status === 'succeeded' && renderedWithoutContinuation ? { renderedWithoutContinuation: true } : {}),
        ...(status === 'failed' && state?.latestSucceededTaskId && !view?.taskId ? { earlierVideo: true } : {}),
        ...(waitingFor ? { waitingFor } : {}),
        ...(status === 'succeeded' && readTask && readTask === previousShown ? { opensOnContinuedTail: true } : {}),
        ...(continued && !task && video.data.config.task?.prompt ? { compiledPrompt: video.data.config.task.prompt } : {}),
        ...(status === 'failed' && facts.error ? { error: facts.error } : {}),
        ...(status === 'failed' && facts.rejection ? { rejection: facts.rejection } : {}),
        ...(status === 'succeeded' && facts.videoMediaObjectId ? { videoMediaObjectId: facts.videoMediaObjectId } : {}),
        ...(status === 'succeeded' && tail ? { tail } : {}) })
      if (continued && task) renderedPrompts.set(shots.at(-1)!, task.id)
    }
    // Only the continuing shots' rendered prompts are read: they decide what each seam is.
    if (renderedPrompts.size) {
      const rows = await deps.db.select({ id: tasks.id, prompt: sql<string | null>`${tasks.config}->>'prompt'` }).from(tasks)
        .where(and(eq(tasks.accountId, session.accountId), inArray(tasks.id, [...new Set(renderedPrompts.values())]))).catch(() => [])
      const byTask = new Map(rows.map(row => [row.id, row.prompt]))
      for (const [shot, taskId] of renderedPrompts) { const prompt = byTask.get(taskId); if (prompt) shot.compiledPrompt = prompt }
    }
    const final = compositions[0]
    const editFacts = await productionEditing?.facts(session, workspace, shots, final)
    const finalStaleReasons: string[] = []
    let finalViewed: boolean | undefined = undefined
    let finalSourceEdit: { version: number; hash: string } | undefined = undefined
    if (final) {
      if (final.timeline.sourceEdit) finalSourceEdit = { version: final.timeline.sourceEdit.version, hash: final.timeline.sourceEdit.hash }
      const finalMedia = final.timeline.clips.map(clip => clip.mediaObjectId)
      const existingMedia = new Set((finalMedia.length ? await deps.db.select({ id: mediaObjects.id }).from(mediaObjects).where(and(eq(mediaObjects.accountId, session.accountId), inArray(mediaObjects.id, finalMedia), isNull(mediaObjects.deletedAt))) : []).map(row => row.id))
      for (const mediaId of finalMedia) if (!existingMedia.has(mediaId)) finalStaleReasons.push(`media_missing:${mediaId}`)
      if (finalSourceEdit || session.settings?.editing === 'advanced') {
        const edit = editFacts?.edit
        if (finalSourceEdit && (!edit || edit.version !== finalSourceEdit.version || edit.hash !== finalSourceEdit.hash)) finalStaleReasons.push('edit_changed')
        if (!finalSourceEdit && edit) finalStaleReasons.push('edit_source_missing')
      } else {
        const currentShots = shots.filter(shot => shot.status === 'succeeded' && shot.videoMediaObjectId)
        const labelled = final.timeline.clips.map(clip => {
          const legacy = typeof clip.label === 'string' ? /\[shot:([^\]]+)\]/.exec(clip.label) : undefined
          return { clip, shotId: clip.shotId ?? legacy?.[1] }
        })
        const hasStableLabels = labelled.length > 0 && labelled.every(item => item.shotId)
        if (hasStableLabels) {
          for (const { clip, shotId } of labelled) {
            if (!shotId) continue
            const shot = shots.find(candidate => candidate.id === shotId)
            if (!shot?.videoMediaObjectId || clip.mediaObjectId !== shot.videoMediaObjectId) finalStaleReasons.push(`shot_media_changed:${shotId}`)
          }
        } else {
          // Legacy cuts must still identify each selected take uniquely. Omitted shots are intentional.
          for (const { clip, shotId } of labelled) {
            const matches = currentShots.filter(shot => shot.videoMediaObjectId === clip.mediaObjectId && (!shotId || shot.id === shotId))
            if (matches.length !== 1) finalStaleReasons.push(`shot_media_changed:${shotId ?? clip.mediaObjectId}`)
          }
        }
      }
      if (final.outputMediaObjectId) {
        // Viewed means its observation reached this session's agent, not that a cached viewing exists.
        finalViewed = (await deps.db.select({ id: agentToolCalls.id }).from(agentToolCalls).where(and(eq(agentToolCalls.sessionId, session.sessionId),
          sql`jsonb_exists(${agentToolCalls.receipt}->'deliveredMedia', ${final.outputMediaObjectId})`)).limit(1)).length > 0
      }
    }

    const seen: WorkspaceOverview = {
      ...(imagePlan ? { imagePlan } : {}),
      ...(episode?.durationTargetSeconds ? { targetSeconds: episode.durationTargetSeconds } : {}),
      ...(generation.video ? { video: generation.video } : {}), ...(generation.image ? { image: generation.image } : {}),
      ...(generation.realPerson ? { realPerson: generation.realPerson } : {}),
      ...(generation.continuity !== undefined ? { continuity: generation.continuity } : {}),
      ...(script ? { script: { id: script.id, version: script.version, characters: script.content.length, updatedAt: script.updatedAt, ...authorOf(script.actorType) } } : {}),
      ...(storyboard ? { storyboard: { ...storyboardFacts([...imageless], storyboard, parsedStoryboard, assetList.items), ...authorOf(storyboard.actorType) } } : {}),
      ...(style ? { style: { version: style.version ?? 1, ...(style.summary ? { summary: style.summary.slice(0, 400) } : {}),
        ...(shots.some(shot => shot.staleReasons?.includes('style_changed')) ? { staleShots: shots.filter(shot => shot.staleReasons?.includes('style_changed')).length } : {}) } } : {}),
      ...(reference ? { reference: referenceFactOf(reference) } : {}),
      assets: assetList.items.map(asset => ({
        ref: asset.refKey, name: asset.name, type: asset.assetType,
        sourceFields: {
          description: digest([asset.description]),
          appearance: digest([asset.attributes]),
          identity: digest([asset.assetType, asset.aliases?.toSorted()]),
          voices: digest([asset.voices?.map(voice => [voice.refKey, voice.mediaObjectId, voice.isPrimary, voice.note]).sort()]),
        },
        sourceDigest: digest([asset.id, asset.description, asset.attributes, asset.aliases?.toSorted(),
          asset.voices?.map(voice => [voice.refKey, voice.mediaObjectId, voice.isPrimary, voice.note]).sort(),
          asset.variants.map(variant =>
            [variant.id, variant.refKey, variant.stateKey, variant.title, variant.description, variant.inheritsFromVariantId,
              variant.isDefault, variant.productionContext?.population, variant.productionContext?.references]).sort()]),
        mediaDigest: digest([
          asset.images.map(image => [image.variantId, image.refKey, image.mediaObjectId, image.isPrimary, image.profile?.renderKey]).sort(),
          asset.variants.flatMap(variant => (waiting.get(variant.id) ?? []).map(id => [variant.id, id])).sort(),
        ]),
        states: asset.variants.map(variant => {
          const images = asset.images.filter(image => image.variantId === variant.id)
          // A picture rendered here carries how it was rendered; one without it is the person's own photo.
          const supplied = images.some(image => image.isPrimary && (image.supplied || (asset.assetType === 'character' && !image.profile?.renderKey && !image.profile?.sourceRevision)))
          const binding = assetStateBinding(asset, variant, { styleRevision: assetStyle })
          const outdated = binding?.outdated ?? []
          return { ref: variant.refKey, title: variant.title, isDefault: variant.isDefault, views: visualViews(asset, variant),
            ...(binding ? { selection: primarySelection(binding.image) } : {}),
            pictures: images.map(image => ({ ref: image.refKey, hash: pictureIdentity(image) })),
            sourceDigest: digest([variant.id, variant.stateKey, variant.title, variant.description, variant.inheritsFromVariantId,
              variant.isDefault, variant.productionContext?.population, variant.productionContext?.references]),
            images: images.length, ...(supplied ? { supplied: true } : chosen.has(variant.id) ? { chosen: true } : {}),
            ...(binding ? { bound: binding.image.refKey } : {}),
            ...(outdated.length ? { outdated: {
              reasons: outdated,
              ...(outdated.includes('style') ? { madeUnderStyle: styleVersionOf.get(binding!.image.profile?.styleRevision ?? '') ?? 'earlier' } : {}),
              ...(outdated.includes('description') ? { madeFrom: binding!.image.profile?.description ?? '', now: variant.description ?? asset.description ?? '' } : {}),
            } } : {}),
            ...(waiting.get(variant.id) ? { candidates: waiting.get(variant.id)?.length,
              candidateRevision: digest([variant.id, [...waiting.get(variant.id)!].sort()]) } : {}) }
        }),
      })),
      shots,
      editing: session.settings?.editing ?? 'simple',
      viewing: session.settings?.viewing ?? 'economy',
      ...editFacts,
      ...(final ? { finalCut: { id: final.id, status: final.status, clips: final.timeline.clips.length, createdAt: final.createdAt,
        clipMedia: final.timeline.clips.map(clip => clip.mediaObjectId),
        ...(final.outputMediaObjectId ? { mediaObjectId: final.outputMediaObjectId } : {}), ...(final.errorCode ? { errorCode: final.errorCode } : {}),
        ...(finalSourceEdit ? { sourceEdit: finalSourceEdit } : {}), ...(finalViewed !== undefined ? { viewed: finalViewed } : {}),
        ...(finalStaleReasons.length ? { staleReasons: [...new Set(finalStaleReasons)] } : {}) } } : {}),
    }
    observations.set(seen, { seen, accountId: session.accountId, workspace, version: canvas?.snapshot.version, final, selected })
    return seen
  }

  /** Membership is bookkeeping: a link that cannot be written never fails the work that made the asset. */
  const linkAssets = async (session: SessionRef, workspace: ProductionWorkspace, assetIds: readonly string[]) => {
    for (const id of new Set(assetIds)) await deps.episodeAssets?.addManualLink(session.accountId, workspace.episodeId, id).catch(() => undefined)
  }
  const referenceThread = (session: SessionRef, workspace: ProductionWorkspace) =>
    deps.chat.createThread(session.accountId, { ensure: true, workflowId: workspace.workflowId, purpose: 'episode' }, session.userId)
  const currentReference = async (session: SessionRef, workspace: ProductionWorkspace, referenceId?: string) => {
    if (!deps.references) return undefined
    return referenceId ? deps.references.get(session.accountId, referenceId).catch(() => undefined) : deps.references.current(session.accountId, workspace.episodeId)
  }
  const references: ProductionPorts['references'] = {
    duration: async (session, mediaObjectId) => deps.mediaDuration?.(session.accountId, mediaObjectId),
    analyze: async (session, workspace, input) => {
      const service = deps.references
      if (!service) return { problem: 'Reference videos are not available on this server.' }
      let record = input.referenceId ? await service.get(session.accountId, input.referenceId).catch(() => undefined)
        : input.mediaObjectId ? (await service.repository.listForEpisode(session.accountId, workspace.episodeId)).find(item => item.sourceMediaObjectId === input.mediaObjectId)
          : await service.current(session.accountId, workspace.episodeId)
      if (!record) {
        if (!input.mediaObjectId) return { problem: 'There is no reference video yet; name the attached video.' }
        try {
          record = await service.create({ accountId: session.accountId, userId: session.userId, projectId: workspace.projectId, episodeId: workspace.episodeId,
            mediaObjectId: input.mediaObjectId, name: input.name ?? 'reference', ...(input.focus ? { focus: input.focus } : {}) })
        } catch (error) {
          if (error instanceof HttpError && error.status < 500) return { problem: error.fallbackMessage ?? error.code }
          throw error
        }
      } else if (input.focus) await service.setUse(session.accountId, record.id, { focus: input.focus })
      if (record.status === 'analyzing' && record.analysisRunId) {
        const running = await deps.chatRepository.findAssistantRun({ accountId: session.accountId, runId: record.analysisRunId }).catch(() => undefined)
        if (running && (running.status === 'queued' || running.status === 'running')) return { referenceId: record.id, runId: running.id }
      }
      const thread = await referenceThread(session, workspace)
      const text = callText(session.locale, input) || (zh(session.locale) ? '拆解这条参考片。' : 'Break down this reference video.')
      const message = await deps.chat.createMessage(session.accountId, session.userId, thread.id, {
        clientMessageId: input.idempotencyKey, chainKey: 'reference.analyze', runIntent: { mode: 'analyze_reference', referenceId: record.id, scope: input.scope, ...(input.detail ? { detail: input.detail } : {}) },
        parts: textParts(text),
      }, { locale: session.locale, budgetDelegation: { sessionId: session.sessionId, parentKey: input.idempotencyKey } })
      const run = await deps.chatRepository.findAssistantRun({ accountId: session.accountId, userMessageId: message.id })
      if (!run) throw new Error('The analysis run was not queued.')
      await service.repository.update(session.accountId, record.id, { status: 'analyzing', analysisRunId: run.id, error: null })
      return { referenceId: record.id, runId: run.id }
    },
    reconcile: async (session, workspace, idempotencyKey) => {
      const thread = await referenceThread(session, workspace)
      const message = await deps.chatRepository.findMessageByClientId(thread.id, idempotencyKey)
      if (!message) return undefined
      const run = await deps.chatRepository.findAssistantRun({ accountId: session.accountId, userMessageId: message.id })
      const reference = await deps.references?.current(session.accountId, workspace.episodeId)
      return run && reference ? { referenceId: reference.id, runId: run.id, status: targetStatus(run.status) } : undefined
    },
    setUse: async (session, workspace, input) => {
      const record = await currentReference(session, workspace, input.referenceId)
      if (!record || !deps.references) return { problem: 'There is no reference video yet.' }
      if (input.cast) {
        const known = new Set(record.breakdown?.cast.map(cast => cast.id) ?? [])
        const unknown = input.cast.filter(item => !known.has(item.castId)).map(item => item.castId)
        if (unknown.length) return { problem: `Not in the reference cast: ${unknown.join(', ')}. The state lists the reference cast by id.` }
        const missingAsset = input.cast.filter(item => item.use === 'replace' && !item.asset).map(item => item.castId)
        if (missingAsset.length) return { problem: `Name the asset that replaces ${missingAsset.join(', ')} ("asset", a ref from the state).` }
      }
      const merged = input.cast ? [...record.castMapping.filter(use => !input.cast!.some(item => item.castId === use.castId)),
        ...input.cast.map(item => ({ castId: item.castId, use: item.use, ...(item.asset ? { asset: item.asset } : {}), ...(item.note ? { note: item.note } : {}) }))] : undefined
      const saved = await deps.references.setUse(session.accountId, record.id, { ...(input.focus ? { focus: input.focus } : {}), ...(merged ? { castMapping: merged } : {}),
        ...(input.allowMediaReference !== undefined ? { allowMediaReference: input.allowMediaReference } : {}) })
      return referenceFactOf(saved)
    },
    read: async (session, workspace, input) => {
      const record = await currentReference(session, workspace, input.referenceId)
      if (!record?.breakdown) return undefined
      const breakdown = input.fromShot || input.toShot
        ? { ...record.breakdown, shots: record.breakdown.shots.filter(shot => shot.index >= (input.fromShot ?? 1) && shot.index <= (input.toShot ?? Number.MAX_SAFE_INTEGER)) }
        : record.breakdown
      const text = renderReferenceBrief({ ...record, breakdown }, session.locale, input.layers ?? [...REFERENCE_FOCUS])
      return { text, fact: referenceFactOf(record) }
    },
    fact: async (session, referenceId) => {
      const record = await deps.references?.get(session.accountId, referenceId).catch(() => undefined)
      return record ? referenceFactOf(record) : undefined
    },
  }

  const productionEditing = deps.editing ? createProductionEditing(deps, canvasOf) : undefined
  return {
    ...(productionEditing ? { editing: productionEditing.port } : {}),
    pickupOpen: async (session, pickupId, tx) => {
      if(tx)await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${session.accountId}),hashtext(${'room:'+session.sessionId}))`)
      const [request] = await (tx ?? deps.db).execute(sql`
        select i.seq from agent_session_items i join agent_sessions e on e.id=i.session_id
        where i.ref_id=${pickupId} and i.kind='notice' and i.payload->'event'->>'action'='pickup'
          and e.parent_session_id=${session.sessionId} and e.account_id=${session.accountId}
          and e.agent_key='editroom' and e.deleted_at is null
          and exists(select 1 from agent_session_items c where c.session_id=e.id and c.payload->'event'->>'action'='confirm'
            and c.payload->'event'->>'by'='person' and c.payload->'event'->'approved' @> jsonb_build_array(jsonb_build_object('id',${pickupId}::text)))
          and not exists(select 1 from agent_session_items r where r.session_id=e.id
            and r.payload->'event'->>'requestId'=${pickupId}
            and r.payload->'event'->>'action' in ('return','cancel'))
        limit 1`)
      return !!request
    },
    log: { warn: (detail, message) => appLogger.warn(detail, message) },
    references,
    workspaces: {
      provision: async (session, setup) => {
        // The project is ordinary in every respect but one: lists do not show it until the person keeps it.
        const project = await deps.projects.createProject(session.accountId, { name: `Agent ${session.sessionId.slice(-8)}`, workflowIds: [] }, { listed: false })
        const episode = await deps.episodes.createEpisode(session.accountId, session.userId, project.id, { title: zh(session.locale) ? '成片' : 'Video' })
        await canvasOf(session.accountId, episode.workflowId)
        // What the person chose when starting is this canvas's own generation settings, as on a new canvas;
        // what they left out follows the account. The agent records the frame on the same layer later.
        if (setup && (setup.imageDefaults || setup.videoDefaults || setup.realPersonMode != null || setup.shotContinuity != null)) {
          await deps.generationProfiles.upsertLayer(session.accountId, { scope: { type: 'workflow', id: episode.workflowId },
            imageDefaults: setup.imageDefaults ?? null, videoDefaults: setup.videoDefaults ?? null, realPersonMode: setup.realPersonMode ?? null,
            shotContinuity: setup.shotContinuity ?? null })
        }
        return { projectId: project.id, episodeId: episode.id, workflowId: episode.workflowId }
      },
      dispose: async (workspace, session) => {
        const [shared] = await deps.db.select({ id: agentSessions.id }).from(agentSessions)
          .where(and(eq(agentSessions.accountId, session.accountId), sql`${agentSessions.id} <> ${session.sessionId}`,
            sql`${agentSessions.workspaces}->'production'->'ref'->>'projectId' = ${workspace.projectId}`)).limit(1)
        if (shared) return
        // A workspace the person kept as a studio project is theirs now and outlives the session.
        const [row] = await deps.db.select({ listed: projects.listed }).from(projects)
          .where(and(eq(projects.id, workspace.projectId), eq(projects.accountId, session.accountId), isNull(projects.deletedAt))).limit(1)
        if (row && !row.listed) await deps.projects.deleteProject(session.accountId, workspace.projectId)
      },
      setTargetLength: async (session, workspace, seconds) => { await deps.episodes.updateEpisode(session.accountId, workspace.episodeId, { durationTargetSeconds: seconds }) },
      setRealPersonMode: async (session, workspace, on) => {
        try { await deps.generationProfiles.setRealPersonMode(session.accountId, workspace.workflowId, on, session.commit) } catch (error) {
          if (error instanceof HttpError && error.status < 500) throw new ToolRejectedError(`Real-person mode was not switched ${on ? 'on' : 'off'}: ${error.fallbackMessage ?? error.code} (${error.code}).`)
          throw error
        }
      },
      setFrame: async (session, workspace, aspect) => {
        try { await deps.generationProfiles.setVideoFrame(session.accountId, workspace.workflowId, aspect) } catch (error) {
          // The model's parameters do not take this frame: a fact the agent acts on, nothing to reconcile.
          if (error instanceof HttpError && error.status < 500) throw new ToolRejectedError(`The frame ${aspect} was not set: the video model does not accept it (${error.code}).`)
          throw error
        }
      },
    },
    chains: {
      invoke: async (session, workspace, input) => {
        const chain = CHAINS[input.chain]
        const purpose = chain.thread === 'production_watch' && deps.isolatedWatch?.(session.accountId) === false ? 'episode' : chain.thread
        const thread = await deps.chat.createThread(session.accountId, purpose === 'style'
          ? { ensure: true, projectId: workspace.projectId, purpose: 'series_style' }
          : { ensure: true, workflowId: workspace.workflowId, purpose }, session.userId)
        const fallback = chain.fallback[zh(session.locale) ? 1 : 0]
        const text = callText(session.locale, input) || fallback
        const message = await deps.chat.createMessage(session.accountId, session.userId, thread.id, {
          clientMessageId: input.idempotencyKey, chainKey: chain.chainKey, runIntent: runIntentOf(input.chain, input.intent, session.settings?.viewing),
          ...(chain.docType ? { documentTarget: { docType: chain.docType, episodeId: workspace.episodeId } } : {}),
          // The files the call is about travel as the message's own, so the chain sees and binds them.
          parts: [...textParts(text), ...(input.attachments ?? []).map(file => file.kind === 'image'
            ? { type: 'image' as const, mediaObjectId: file.mediaObjectId, alt: file.name.slice(0, 200) }
            : { type: 'file' as const, mediaObjectId: file.mediaObjectId, name: file.name.slice(0, 500) })],
        }, { locale: session.locale, budgetDelegation: { sessionId: session.sessionId, parentKey: input.idempotencyKey },
          ...(input.context ? { callerContext: input.context } : {}) })
        const run = await deps.chatRepository.findAssistantRun({ accountId: session.accountId, userMessageId: message.id })
        if (!run) throw new Error('The chain run was not queued.')
        return { runId: run.id }
      },
      reconcile: async (session, workspace, input) => {
        const chain = CHAINS[input.chain]
        const threads = await deps.chatRepository.listThreads({ accountId: session.accountId, limit: 100, ...(chain.thread === 'style'
          ? { projectId: workspace.projectId, purpose: 'series_style' as const }
          : { workflowId: workspace.workflowId, purpose: chain.thread }) })
        // Watches submitted before the split can still be queued on the episode thread.
        const legacy = chain.thread === 'production_watch' ? (await deps.chatRepository.listThreads({
          accountId: session.accountId, workflowId: workspace.workflowId, purpose: 'episode', limit: 100,
        })).items : []
        for (const thread of [...threads.items, ...legacy]) {
          const message = await deps.chatRepository.findMessageByClientId(thread.id, input.idempotencyKey)
          if (!message) continue
          const run = await deps.chatRepository.findAssistantRun({ accountId: session.accountId, userMessageId: message.id })
          if (run && (!run.chainKey || run.chainKey === chain.chainKey)) return { runId: run.id, status: targetStatus(run.status) }
        }
        return undefined
      },
      outcome: async (session, runId) => {
        const run = await currentChainRun(session, runId)
        if (!run) return { status: 'failed', text: '', error: 'The run no longer exists.' }
        const message = await deps.chat.getMessage(session.accountId, run.threadId, run.assistantMessageId)
        // The whole reply: each caller decides what of it the agent reads. A structured result
        // (a viewing's observations) cut here could never be read again.
        const text = textOf(message)
        const intent = run.runIntent
        const media = intent?.mode === 'watch_media' ? intent.items.map(item => ({ id: item.id, mediaObjectId: item.mediaObjectId,
          ...(item.range ? { range: item.range } : {}), ...(item.comparison ? { comparisonHash: digest(item.comparison) } : {}) }))
          : intent?.mode === 'review_shots' ? intent.shots.map(shot => ({ id: shot.id, mediaObjectId: shot.mediaObjectId })) : undefined
        if (run.status === 'cancelled') return { status: 'cancelled', text, ...(media ? { media } : {}) }
        // Read before it settled (the job's deadline passed): it is stopped with the job, and says so.
        if (run.status !== 'succeeded' && run.status !== 'failed') return { status: 'failed', text, ...(media ? { media } : {}), error: 'The run had not finished when the job ran out of time; it was stopped.' }
        const error = message.parts.find(part => part.type === 'error')
        if (run.status !== 'succeeded' || error?.type === 'error') {
          const message = error?.type === 'error' ? error.message : undefined
          // The platform's own refusals (a validation, a shot that cannot be compiled) say exactly what was
          // wrong, and the caller needs that to act. A provider's failure is told as its code and what
          // happened, never the upstream's own words.
          const detail = run.errorCode === 'CHAT_ASSISTANT_RESPONSE_FAILED' || !message ? run.errorDebugMessage ?? undefined
            : runFailureFacts(run, await isRetry(session, run))
          return { status: 'failed', text, ...(media ? { media } : {}), error: [message, detail && detail !== message ? detail : undefined].filter(Boolean).join(' — ').slice(0, 1_500) || 'The run did not finish.' }
        }
        const document = message.parts.find(part => part.type === 'document')
        const assets = message.parts.find(part => part.type === 'asset_changes')
        const plan = message.parts.find(part => part.type === 'plan')
        const style = message.parts.find(part => part.type === 'style_change')
        const confirmation = message.parts.find(part => part.type === 'run_confirmation')
        const handoff = message.parts.find(part => part.type === 'handoff')
        const syncedPlan = document?.type === 'document' && document.videoSync
          ? {
              planId: document.videoSync.planId,
              items: document.videoSync.items.length + (document.videoFailures?.length ?? 0),
              blocked: document.videoSync.items.filter(item => item.status === 'blocked').length,
              failed: document.videoFailures?.length ?? 0,
              warnings: document.videoSync.items.reduce((total, item) => total + item.report.issues.filter(issue => issue.severity === 'warning').length, 0),
            }
          : undefined
        // The warnings themselves, per shot, so the agent can decide which shot (if any) to revise.
        const planItems = document?.type === 'document' && document.videoSync ? document.videoSync.items
          : plan?.type === 'plan' && (plan.warningCount || assets?.type === 'asset_changes' || plan.chainKey === 'assets.extract') ? (await deps.plans.getPlan(session.accountId, plan.planId).catch(() => undefined))?.planGraph?.items ?? [] : []
        // Why each reference image was planned, as the asset chain recorded it.
        const imagePlan = plan?.type === 'plan' && plan.chainKey === 'assets.extract' ? imagePlanFacts(plan.planId, planItems) : undefined
        const plannedImages = planItems.filter(item => item.status === 'planned').flatMap(item => (item.report.adjustments ?? []).filter(issue => issue.code === 'image_planned').map(issue => ({
          state: String(issue.params.state ?? ''), view: String(issue.params.view ?? ''), reason: String(issue.params.reason ?? '') })))
        const warningDetails = planItems.flatMap(item => item.report.issues.filter(issue => issue.severity === 'warning').map(issue => ({
          shot: item.identity?.kind === 'shot' ? item.identity.shotId : item.title, code: issue.code, ...(issue.message ? { message: issue.message.slice(0, 300) } : {}) })))
          .slice(0, 30)
        const landing = document?.type === 'document' ? document.landing : undefined
        const needs = confirmation?.type === 'run_confirmation'
          ? `${confirmation.title}${confirmation.affected.length ? ` (${confirmation.affected.slice(0, 8).map(item => item.label ?? item.identityKey).join(', ')})` : ''}`
          : handoff?.type === 'handoff' ? handoff.reason
            : landing?.kind === 'proposal' ? 'The document was edited while it was being written, so the new text was kept as a proposal instead of replacing it. The person resolves it in the document.' : undefined
        return {
          status: 'succeeded', text, ...(media ? { media } : {}),
          ...(document?.type === 'document' && landing?.kind === 'committed' ? { document: {
            id: landing.documentId, version: landing.toVersion, characters: document.text.length,
            kind: run.documentTarget?.docType === 'storyboard' ? 'storyboard' as const : 'script' as const } } : {}),
          ...(imagePlan ? { imagePlan } : {}),
          ...(assets?.type === 'asset_changes' ? { assetChanges: { rejected: assets.rejected.length, unresolved: assets.unresolved?.length ?? 0, refs: [...new Set(assets.applied.flatMap(item => [item.assetRef, item.variantRef].filter((ref): ref is string => Boolean(ref))))], summary:
            `${assets.applied.length} asset changes applied${assets.rejected.length ? `, ${assets.rejected.length} rejected` : ''}${assets.unresolved?.length ? `; unresolved: ${assets.unresolved.join('; ')}` : ''}.` } } : {}),
          ...(plan?.type === 'plan' ? { plan: { planId: plan.planId, items: plan.itemCount, blocked: plan.blockedCount, failed: plan.failedCount,
            ...(plan.warningCount ? { warnings: plan.warningCount } : {}), ...(warningDetails.length ? { warningDetails } : {}),
            ...(plannedImages.length ? { plannedImages } : {}) } }
            : syncedPlan ? { plan: { ...syncedPlan, ...(warningDetails.length ? { warningDetails } : {}) } } : {}),
          ...(style?.type === 'style_change' ? { styleVersion: style.toVersion } : {}),
          ...(needs ? { needs } : {}),
        }
      },
      status: async (session, runId) => targetStatus((await currentChainRun(session, runId))?.status ?? 'failed'),
      retry: async (session, runId) => {
        const run = await deps.chatRepository.findAssistantRun({ accountId: session.accountId, runId })
        const retry = run ? await retryRunOf(session, run) : undefined
        return retry && retry.id !== runId ? retry.id : undefined
      },
      cancel: async (session, runId) => {
        const run = await deps.chatRepository.findAssistantRun({ accountId: session.accountId, runId })
        if (run) await deps.chat.cancelAssistantMessage(session.accountId, run.threadId, run.assistantMessageId).catch(() => undefined)
        // A retry of a failed run is cancelled with it; none is started to be cancelled.
        const original = run?.status === 'failed' ? await deps.chat.getMessage(session.accountId, run.threadId, run.userMessageId).catch(() => undefined) : undefined
        const retry = original?.clientMessageId ? await deps.chatRepository.findMessageByClientId(run!.threadId, `${original.clientMessageId}${RETRY_SUFFIX}`) : undefined
        const retryRun = retry ? await deps.chatRepository.findAssistantRun({ accountId: session.accountId, userMessageId: retry.id }) : undefined
        if (retryRun) await deps.chat.cancelAssistantMessage(session.accountId, retryRun.threadId, retryRun.assistantMessageId).catch(() => undefined)
      },
    },
    reader: {
      overview,
      supplementaryPlan: async (session, workspace, planId) => {
        const latest = await deps.plans.findLatestPlan({ accountId: session.accountId, workflowId: workspace.workflowId,
          chainKey: 'assets.extract', imagePurpose: 'supplement', includeItems: false })
        if (latest?.id !== planId || latest.planGraph?.imagePurpose !== 'supplement' ||
          (latest.projectId && latest.projectId !== workspace.projectId)) return undefined
        const assets = await deps.assets.listAssets(session.accountId, scopeOf(workspace), {})
        return imagePlanFacts(planId, latest.planGraph.items, assets.items)
      },
      deliveryGuard: (seen, kind) => {
        const evidence = observations.get(seen)
        return evidence && productionDeliveryGuard(evidence, kind)
      },
      styleChange: async (session, workspace, version) => {
        if (!deps.styles.history) return undefined
        const revision = (await deps.styles.history(session.accountId, scopeOf(workspace))).find(item => item.version === version)
        if (!revision) return undefined
        const before = revision.before ? styleFields(revision.before) : undefined
        const after = styleFields(revision.after)
        return { version, ...(revision.instruction ? { instruction: revision.instruction } : {}),
          changed: revision.changed.map(field => ({ field, before: before?.[field] ?? '', after: after[field] })) }
      },
      document: async (session, workspace, kind, range) => {
        const document = await deps.documents.findCurrentDocument(session.accountId, scopeOf(workspace), kind === 'script' ? 'episode_script' : 'storyboard', workspace.episodeId)
        if (!document) return undefined
        if (range.version && range.version > document.version) throw new ToolRejectedError(`The ${kind} is at v${document.version}; there is no v${range.version}.`)
        const content = range.version && range.version !== document.version
          ? (await deps.documents.getVersion(session.accountId, document.id, range.version).catch((error: unknown) => {
              if (error instanceof HttpError && error.status === 404) throw new ToolRejectedError(`${kind} v${range.version} is no longer kept.`)
              throw error
            })).content
          : document.content
        const versions = range.history
          ? (await deps.documents.listHistory(session.accountId, document.id, { limit: 20 })).items.map(commit => ({
              version: commit.version, by: authorName(commit.actorType), at: commit.authoredAt }))
          : undefined
        return { id: document.id, version: range.version ?? document.version, currentVersion: document.version,
          text: content.slice(range.offset, range.offset + range.limit), totalCharacters: content.length, ...(versions ? { versions } : {}) }
      },
    },
    canvas: {
      preparePickup: async(session,workspace,input)=>{
        const {template,id,prompt,seconds}=input
        const project:ImageProjection['project']=canvas=>{
          const original=canvas.nodes.find(n=>n.id===template)
          if(!original||original.data.nodeType!=='video_generation'||!original.data.config.task||canvas.nodes.some(n=>n.id===id))
            throw new ExecutionRefusal('plan_changed','Pickup template unavailable or target already present.')
          const task=original.data.config.task
          const node:WorkflowCanvasNode={id,type:'video_generation',position:{x:original.position.x+400,y:original.position.y+360},
            data:{nodeType:'video_generation',title:prompt.slice(0,60),config:{task:{...task,prompt,params:{...task.params,...(seconds?{durationSeconds:seconds}:{})}}}}}
          const incoming=canvas.edges.filter(edge=>edge.target===template).map(edge=>({...edge,id:'edge_'+digest([edge.id,id]).slice(0,24),target:id}))
          return {nodes:[...canvas.nodes,node],edges:[...canvas.edges,...incoming]}
        }
        const [item]=await prepareCanvasRuns(session,workspace,[{selectedNodeId:id}],{project,place:async tx=>{
          await applyServerCanvasChange(tx,{accountId:session.accountId,workflowId:workspace.workflowId},canvas=>({...project(canvas),value:undefined}))
        }})
        if(!item||item.terms.charges.some(c=>c.key!==id))throw new ExecutionRefusal('plan_changed','A pickup cannot implicitly generate its template inputs.')
        return item
      },
      prepareRuns: (session, workspace, targets) => prepareCanvasRuns(session, workspace, targets.map(selectedNodeId => ({ selectedNodeId }))),
      prepareAssetRuns: async (session, workspace, args, fixed) => {
        const pinned = fixed?.[0]?.selection.planId
        if (fixed && (typeof pinned !== 'string' || args.planId && args.planId !== pinned)) throw new ExecutionRefusal('plan_changed', 'The requested plan changed.')
        const { plan, regenerate, styled, canvas, runtime } = await selectImageWork(session, workspace, args, typeof pinned === 'string' ? pinned : args.planId)
        return prepareImageTargets({ session, workspace, plan, styled, regenerate, runtime, snapshot: canvas.snapshot },
          (inputs, projection) => prepareCanvasRuns(session, workspace, inputs, projection), fixed)
      },
      runReceipt: (session, workspace, runId) => deps.workflows.runCostReceipt(session.accountId, workspace.workflowId, runId),
      placeAssetImages: async (session, workspace, input) => {
        const { plan, styled, canvas } = await selectImageWork(session, workspace, input, input.planId)
        const projection = await applyServerCanvasChange(deps.db, { accountId: session.accountId, workflowId: workspace.workflowId }, snapshot => {
          const projected = projectAssetPlanItems(snapshot, { planId: plan.id, items: styled.items, executePlan: true, episodeId: workspace.episodeId, sectionTitle: zh(session.locale) ? '资产' : 'Assets',
            refreshItemKeys: styled.refreshItemKeys, reboundSlots: styled.bindings })
          return { nodes: projected.nodes, edges: projected.edges, value: projected }
        })
        // Resyncing the room is what reaches the sockets of every replica.
        if (projection.insertedNodeIds.length || projection.refreshedNodeIds.length) await deps.canvasRooms.snapshotForWorkflow(canvas.workflow)
        return { sectionId: projection.sectionId, nodeIds: projection.nodeIds, inserted: projection.insertedNodeIds.length, skipped: projection.skippedItemKeys.length,
          refreshedNodeIds: projection.refreshedNodeIds, unknownStates: [],
          ...(styled.restyledVariantIds.length ? { restyled: styled.restyledVariantIds.length } : {}),
          ...(styled.unrestyledRefs.length ? { unrestyled: styled.unrestyledRefs } : {}),
          ...(styled.outdatedRefs.length ? { outdated: styled.outdatedRefs } : {}),
          planId: plan.id }
      },
      estimateAssetImages: async (session, workspace, input) => {
        const { plan, styled, canvas, runtime: latest } = await selectImageWork(session, workspace, input, input.planId)
        const projected = projectAssetPlanItems({ nodes: canvas?.snapshot.nodes ?? [], edges: canvas?.snapshot.edges ?? [] },
          { planId: plan.id, items: styled.items, executePlan: true, episodeId: workspace.episodeId, sectionTitle: 'Assets',
            refreshItemKeys: styled.refreshItemKeys, reboundSlots: styled.bindings })
        // What will render: nodes placed now or refreshed, and nodes placed when the plan was made
        // that have not rendered yet. A node that already holds its image or is rendering is not paid again.
        const runtime = new Map(latest.map(entry => [entry.nodeId, entry.status]))
        const again = new Set([...projected.insertedNodeIds, ...projected.refreshedNodeIds])
        const rendering = new Set(projected.nodeIds.filter(nodeId => !['queued', 'running', 'preparing'].includes(runtime.get(nodeId) ?? '')
          && (again.has(nodeId) || runtime.get(nodeId) !== 'succeeded')))
        return estimateNodes(session.accountId, projected.nodes.filter(node => rendering.has(node.id)), zh(session.locale) ? '参考图' : 'reference images')
      },
      runAssetImages: async (session, workspace, input) => {
        const canvas = await canvasOf(session.accountId, workspace.workflowId)
        const runtime = new Map((await deps.workflows.listNodeRuntime(workspace.workflowId, session.accountId)).map(entry => [entry.nodeId, entry.status]))
        const done = (nodeId: string): boolean => runtime.get(nodeId) === 'succeeded'
        const busy = (nodeId: string): boolean => ['queued', 'running', 'preparing'].includes(runtime.get(nodeId) ?? '')
        const again = new Set(input.again ?? [])
        const deferredNodeIds = input.nodeIds.filter(busy)
        const pending = input.nodeIds.filter(nodeId => !busy(nodeId) && (again.has(nodeId) || !done(nodeId)))
        if (!pending.length) return { runIds: [], deferred: deferredNodeIds.length, deferredNodeIds }
        const sectionImages = new Set((canvas?.snapshot.nodes ?? []).filter(node => node.parentId === input.sectionId && node.data.nodeType === 'image_generation').map(node => node.id))
        const inSection = pending.filter(nodeId => sectionImages.has(nodeId))
        // One run of the section renders what is pending in dependency order: a state derived from
        // another reads the image made earlier in the same run (see WorkflowMediaResolver), and an
        // image it reads that is not being redrawn is read as it is now.
        const section = inSection.length ? await startRuns([input.sectionId], async sectionId => (await deps.workflows.createRun(workspace.workflowId, {
          selectedNodeId: sectionId, idempotencyKey: `${input.idempotencyKey}:section`,
          // Always the exact nodes: the section may hold more than these images.
          targetNodeIds: inSection,
        }, session.accountId, session.locale)).id, () => existingRun(session, workspace, `${input.idempotencyKey}:section`)) : { runIds: [], refused: [] }
        const outside = pending.filter(nodeId => !sectionImages.has(nodeId))
        const loose = outside.length ? await startRuns(outside, async nodeId => (await deps.workflows.createRun(workspace.workflowId, { selectedNodeId: nodeId, idempotencyKey: `${input.idempotencyKey}:node:${nodeId}` }, session.accountId, session.locale)).id,
          nodeId => existingRun(session, workspace, `${input.idempotencyKey}:node:${nodeId}`)) : { runIds: [], refused: [] }
        const refused = [...section.refused, ...loose.refused]
        return { runIds: [...section.runIds, ...loose.runIds], deferred: deferredNodeIds.length, deferredNodeIds, rendering: pending.length, ...(refused.length ? { refused } : {}) }
      },
      run: async (session, workspace, targets, idempotencyKey) => {
        const { runIds, refused } = await startRuns(targets, async target => (await deps.workflows.createRun(workspace.workflowId, { selectedNodeId: target, idempotencyKey: `${idempotencyKey}:node:${target}` }, session.accountId, session.locale)).id,
          target => existingRun(session, workspace, `${idempotencyKey}:node:${target}`))
        return { runIds, ...(refused.length ? { refused } : {}) }
      },
      findRunsByIdempotencyPrefix: async (session, workspace, prefix) => (await deps.workflows.findRunsByIdempotencyPrefix(session.accountId, workspace.workflowId, prefix)).map(run => run.id),
      findRunByIdempotencyKey: (session, workspace, key) => existingRun(session, workspace, key),
      estimate: async (session, workspace, targets) => {
        const canvas = await canvasOf(session.accountId, workspace.workflowId)
        const wanted = new Set(targets)
        const videos = (canvas?.snapshot.nodes ?? []).filter(node => node.data.nodeType === 'video_generation' && (wanted.has(node.id) || (node.parentId && wanted.has(node.parentId))))
        return estimateNodes(session.accountId, videos, zh(session.locale) ? '镜头视频' : 'shot videos')
      },
      imageBindings: async (session, workspace, runIds) => {
        const outcomes = await deps.imageBindings?.outcomesForRuns(session.accountId, runIds) ?? []
        if (!outcomes.length) return []
        const refs = new Map((await deps.assets.listAssets(session.accountId, scopeOf(workspace), {})).items
          .flatMap(asset => asset.variants.map(variant => [variant.id, { ref: variant.refKey, asset: asset.name, state: variant.title }] as const)))
        return outcomes.map(outcome => {
          const state = refs.get(outcome.variantId) ?? { ref: outcome.variantId, asset: '', state: '' }
          return { ...outcome, id: String(outcome.id), ...state, reason: outcome.reason ?? undefined }
        })
      },
      imageSyncStatus: async (session, id) => {
        const state = /^\d{1,18}$/.test(id) ? await deps.imageBindings?.jobState?.(session.accountId, Number(id)) : undefined
        return state === 'pending' ? 'pending' : state === 'ended' ? 'succeeded' : 'failed'
      },
      runErrors: async (session, runIds) => (await Promise.all(runIds.map(async runId => {
        if (!await ownsRun(session.accountId, runId)) return []
        const run = await deps.workflows.getRun(runId).catch(() => undefined)
        if (run?.status !== 'failed' || !run.error) return []
        return [{ runId, reason: (run.error.debugMessage ?? run.error.message).slice(0, 400) }]
      }))).flat(),
      runStatus: async (session, runId) => await ownsRun(session.accountId, runId)
        ? targetStatus((await deps.workflows.getRun(runId).catch(() => undefined))?.status ?? 'failed') : 'failed',
      cancelRun: async (session, runId) => {
        const access = await deps.workflows.getRunAccessFacts(runId)
        if (!access || access.accountId !== session.accountId) return
        await deps.workflows.cancelRun(runId)
      },
    },
    assets: {
      useImage: async (session, workspace, input) => {
        const scope = scopeOf(workspace)
        const { items } = await deps.assets.listAssets(session.accountId, scope, {})
        const wanted = input.asset?.trim(), name = input.name?.trim()
        // Never silently redirect an explicit state ref to a like-named asset or
        // create a new one after the referenced state disappeared.
        const matches = items.filter(item => wanted
          ? item.refKey === wanted || item.variants.some(variant => variant.refKey === wanted)
          : item.name === name)
        if (matches.length > 1) return { problem: 'The asset name is ambiguous. Identify the intended asset state by its current ref.' }
        let asset = matches[0]
        let created = false
        if (!asset) {
          if (wanted || !name || !input.type) return { problem: wanted ? `No asset "${wanted}" exists. Check the current asset refs.` : 'Give the ref of an existing asset, or a "name" and "type" to add one.' }
          asset = await deps.assets.createAsset(session.accountId, session.userId, scope, { assetType: input.type, name, aliases: [], attributes: {}, ...(input.description ? { description: input.description } : {}) })
          created = true
        }
        const variant = asset.variants.find(item => item.refKey === (input.state ?? wanted))
          ?? asset.variants.find(item => item.isDefault) ?? asset.variants[0]
        if (!variant) return { problem: `Asset "${asset.name}" has no state to hold an image.` }
        if (input.state && variant.refKey !== input.state) return { problem: `Asset "${asset.name}" has no state "${input.state}". Its states: ${asset.variants.map(item => item.refKey).join(', ')}.` }
        // The person's own image is the reference from now on.
        const updated = await deps.assets.bindImage(session.accountId, asset.id,
          { mediaObjectId: input.imageRef, variantId: variant.id, isPrimary: true }, session.commit)
        const primary = updated.images.find(image => image.variantId === variant.id && image.isPrimary && image.mediaObjectId === input.imageRef)
        if (!primary) return { problem: 'The attached image was not selected for this state. Check whether it already belongs to a different state.' }
        await linkAssets(session, workspace, [asset.id])
        return { assetRef: asset.refKey, assetName: asset.name, stateRef: variant.refKey, created, selection: primarySelection(primary), picture: pictureIdentity(primary) }
      },
      candidates: async (session, workspace, ref) => {
        const { items } = await deps.assets.listAssets(session.accountId, scopeOf(workspace), {})
        const asset = items.find(item => item.refKey === ref || item.variants.some(variant => variant.refKey === ref))
        if (!asset || !deps.imageCandidates) return []
        const refOf = new Map(asset.variants.map(variant => [variant.id, variant.refKey]))
        return (await deps.imageCandidates.candidates(session.accountId, asset.variants.map(variant => variant.id)))
          .map(candidate => ({ id: candidate.id, stateRef: refOf.get(candidate.variantId) ?? candidate.variantId, mediaObjectId: candidate.mediaObjectId, createdAt: candidate.createdAt }))
      },
      adopt: async (session, workspace, input) => {
        const { items } = await deps.assets.listAssets(session.accountId, scopeOf(workspace), {})
        const asset = items.find(item => item.refKey === input.asset || item.variants.some(variant => variant.refKey === input.asset))
        if (!asset || !deps.imageCandidates) return { problem: `No asset "${input.asset}" exists.` }
        const candidate = (await deps.imageCandidates.candidates(session.accountId, asset.variants.map(variant => variant.id))).find(item => item.id === input.candidate)
        if (!candidate || !await deps.imageCandidates.adopt(session.accountId, input.candidate, session.commit)) return { problem: 'That image is no longer waiting to be adopted.' }
        return { assetName: asset.name, stateRef: asset.variants.find(variant => variant.id === candidate.variantId)?.refKey ?? candidate.variantId }
      },
    },
    compose: {
      prepare: async (session, workspace, seen, clips) => {
        const evidence = observations.get(seen)
        const advanced = session.settings?.editing === 'advanced'
        if (advanced && (!deps.editing || seen.edit?.state !== 'finalized')) {
          throw new ExecutionRefusal('plan_changed', 'The current edit is not finalized. Accepting the current proposal finalizes it.')
        }
        if (!evidence || evidence.workspace.workflowId !== workspace.workflowId) {
          throw new ExecutionRefusal('plan_changed', 'The final cut requires current, verified footage.')
        }
        const timeline = advanced ? await deps.editing!.export({ accountId: session.accountId, ...workspace }) : { clips }
        const edit = 'sourceEdit' in timeline ? timeline.sourceEdit : undefined
        if (advanced && (!edit || edit.version !== seen.edit?.version || edit.hash !== seen.edit.hash)) {
          throw new ExecutionRefusal('plan_changed', 'The finalized edit changed during preparation.')
        }
        const ownerRef = finalCutOwner(workspace)
        const validate = productionDeliveryGuard(evidence, 'final', timeline)!
        const insert = await deps.compositions.prepare(session.accountId, session.userId, { ownerRef, workflowId: workspace.workflowId, timeline })
        const selection = { workspace: digest(workspace), timeline: digest(timeline), ...(edit ? { edit } : { storyboard: seen.storyboard?.version }) }
        const key = 'final_cut'
        const name = zh(session.locale) ? '成片合成' : 'Final cut'
        return { terms: { key, label: `${name} ×${timeline.clips.length}${edit ? ` · v${edit.version}` : ''}`, selection,
          automatic: false, dependsOn: [], semanticHash: digest(selection),
          charges: [{ key, pricing: 'free', credits: 0, usageHash: digest(['compose', timeline.clips.length]),
            units: [{ label: zh(session.locale) ? '片段' : 'clips', count: timeline.clips.length }] }] },
          accept: async (tx, requestId) => {
            const composition = await insert(tx, requestId, validate).catch((error: unknown) => {
              if (error instanceof HttpError && error.status === 409) throw new ExecutionRefusal('plan_changed', 'The selected footage changed.')
              throw error
            })
            await productionEditing?.recordIn(tx, session, session.idempotencyKey, { exportCount: 1 })
            return { kind: 'composition', refId: composition.id }
          } }
      },
      receipt: async (session, workspace, id) => {
        const cut = await deps.compositions.get(session.accountId, id)
        if (cut.ownerRef !== finalCutOwner(workspace) || !['failed', 'cancelled', 'succeeded'].includes(cut.status)) return undefined
        return { spent: 0, evidence: { compositionId: id, status: cut.status, timeline: digest(cut.timeline) } }
      },
      start: async (session, workspace, input) => {
        const composition = await deps.compositions.create(session.accountId, session.userId, {
          ownerRef: finalCutOwner(workspace), workflowId: workspace.workflowId, clientRequestId: input.requestId,
          timeline: session.settings?.editing === 'advanced' && deps.editing ? await deps.editing.export({ accountId: session.accountId, ...workspace }) : { clips: input.clips },
        })
        return { id: composition.id }
      },
      status: async id => targetStatus(await deps.compositions.status(id) ?? 'failed'),
      cancel: async (session, id) => { await deps.compositions.cancel(session.accountId, id) },
      findByRequestId: async (session, requestId) => await deps.compositions.findByRequestId(session.accountId, requestId),
    },
  }
}
