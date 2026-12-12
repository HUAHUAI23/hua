import type { EditingService } from '../../modules/production-editing/editing.service'
import { createProductionEditing } from './production-editing'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { appLogger } from '../../lib/logger/logger'
import type { AgentCostEstimate } from '@mina/contracts/modules/agent-kernel'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { documentShotBindings, readsLastFrameOf } from '@mina/contracts/modules/canvas/shot-bindings'
import type { ChatMessage, CreateChatMessagePartInput, RunIntent } from '@mina/contracts/modules/chat'
import type { DocumentTarget } from '@mina/contracts/modules/series/story-document'
import { normalizeStoryboardText, parseStoryboardProtocol } from '@mina/contracts/modules/series/storyboard-protocol'
import { storyboardNodeInputDigest } from '@mina/contracts/modules/series/storyboard-video-sync'
import { NO_IMAGE_MEDIA, shotCompileStaleness, shotPromptEdited, styleDigest } from '@mina/contracts/modules/series/shot-compile-inputs'
import { realPersonRejectionCode } from '@mina/i18n'
import { assetAnchorRenderKey, assetImageOutdatedReasons, assetReferenceRequirements, assetReferenceRevision, assetStateBinding, assetStateBindingChanged, assetStyleRevision, imageMatchesAssetReference } from '@mina/contracts/modules/story-assets'
import { extractReferences } from '@mina/contracts/modules/agent/reference'
import type { TaskConfig, TaskDraftConfig } from '@mina/contracts/modules/tasks'
import type { MinaLocale } from '@mina/i18n'

import type { MinaDbClient } from '../../db/client'
import { agentToolCalls, mediaObjects, projects, tasks } from '../../db/schema'
import type { ProductionPorts, ProductionWorkspace, ReferenceFact, ShotFact, ShotTail, WorkspaceOverview } from '../../modules/agent-capabilities/production/ports'
import { REFERENCE_FOCUS, referenceFilmedSeconds, referenceFollowDigest, referenceShotsOf, referenceSpeechState, renderReferenceBrief } from '@mina/contracts/modules/reference-video'
import type { ReferenceRecord } from '../../modules/reference-video/reference.repository'
import type { ReferenceVideoService } from '../../modules/reference-video/reference-video.service'
import { ToolRejectedError, type JobTargetStatus, type SessionRef } from '../../modules/agent-kernel/public/capability'
import { HttpError } from '../../lib/http/http-error'
import { upstreamDetailFromParams } from '../../lib/ai/upstream-failure'
import { continuationFirstFrameOnly, createVideoCapabilityProbe } from '../../modules/agent/compiler/capability'
import type { CompilerModelRegistry } from '../../modules/agent/compiler/compiler-types'
import type { AgentPlansService } from '../../modules/agent/services/agent-plans.service'
import type { CompilePreflightService } from '../../modules/agent/services/compile-preflight.service'
import type { GenerationProfileService } from '../../modules/agent/services/generation-profile.service'
import type { StyleProfileService } from '../../modules/agent/services/style-profile.service'
import type { ChatAssistantRun, ChatRepository } from '../../modules/chat/chat.repository'
import type { ChatService } from '../../modules/chat/chat.service'
import type { MediaCompositionsService } from '../../modules/media-compose/media-compositions.service'
import type { ProjectsService } from '../../modules/projects/projects.service'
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
  db: MinaDbClient
  editing?: EditingService
  publishEdit?: (scope: { accountId: string; episodeId: string }, version: number) => Promise<void>
  ensurePreviews?: (accountId: string, userId: string, workflowId: string, ids: string[]) => Promise<void>
  chat: Pick<ChatService, 'createThread' | 'createMessage' | 'getMessage' | 'cancelAssistantMessage'>
  chatRepository: Pick<ChatRepository, 'findAssistantRun' | 'findMessageByClientId'>
  projects: Pick<ProjectsService, 'createProject' | 'deleteProject'>
  episodes: Pick<EpisodesService, 'createEpisode' | 'updateEpisode' | 'findEpisodeByWorkflow'>
  generationProfiles: Pick<GenerationProfileService, 'resolve' | 'setVideoFrame' | 'upsertLayer' | 'setRealPersonMode' | 'realPersonMode' | 'realPersonAvailable' | 'shotContinuity' | 'setShotContinuity'>
  modelRegistry: CompilerModelRegistry
  documents: Pick<StoryDocumentsService, 'findCurrentDocument' | 'getVersion' | 'listHistory'>
  assets: Pick<StoryAssetsService, 'listAssets' | 'createAsset' | 'bindImage'>
  /** Episode membership: what the agent makes in its workspace is used by the workspace's one episode. */
  episodeAssets?: Pick<EpisodeAssetsService, 'addManualLink'>
  styles: Pick<StyleProfileService, 'find'> & Partial<Pick<StyleProfileService, 'history'>>
  plans: Pick<AgentPlansService, 'getPlan' | 'findLatestPlan'>
  workflows: Pick<WorkflowsService, 'createRun' | 'getRun' | 'getRunAccessFacts' | 'cancelRun' | 'listNodeRuntime' | 'listPendingRunNodeIds' | 'findRunsByIdempotencyPrefix' | 'findRunByIdempotencyKey'>
  workflowDefinitions: Pick<WorkflowDefinitionRepository, 'findById'>
  canvasRooms: Pick<WorkflowYjsRoomService, 'snapshotForWorkflow' | 'ensureEmptyWorkflow'>
  tasks: Pick<TasksService, 'getTask' | 'estimateTaskCost'>
  compositions: Pick<MediaCompositionsService, 'create' | 'list' | 'status' | 'cancel' | 'findByRequestId'>
  /** The studio's own compile preflight: which assets the storyboard names that have no image. */
  preflight?: Pick<CompilePreflightService, 'inspect'>
  /** How rendered reference images were attached to their asset states. */
  imageBindings?: Pick<StoryAssetImageSyncStore, 'outcomesForRuns'> & Partial<Pick<StoryAssetImageSyncStore, 'jobState'>>
  /** Whether a connection can run this generation model for the account: undefined when it can, otherwise the refusal code. */
  generationAccess?: (accountId: string, capability: 'image' | 'video', provider: string, model: string) => Promise<string | undefined>
  /** Reference videos of the episode (docs/design/agent-plaza/11). */
  references?: ReferenceVideoService
  /** Rendered images that wait for the person, and adopting one (docs/design/agent-plaza/12). */
  imageCandidates?: { candidates(accountId: string, variantIds: readonly string[]): Promise<Array<{ id: string; variantId: string; mediaObjectId: string; createdAt: string }>>; adopt(accountId: string, candidateId: string): Promise<boolean>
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
const CHAINS: Record<Parameters<ProductionPorts['chains']['invoke']>[2]['chain'], { chainKey: ChainKey; thread: 'episode' | 'style'; docType?: DocumentTarget['docType']; fallback: [string, string] }> = {
  screenplay: { chainKey: 'writing.screenplay', thread: 'episode', docType: 'episode_script', fallback: ['Write the script.', '撰写文案。'] },
  style: { chainKey: 'style.bind', thread: 'style', fallback: ['Set the visual style for this video.', '为这条视频设定画面风格。'] },
  assets_extract: { chainKey: 'assets.extract', thread: 'episode', docType: 'episode_script', fallback: ['Extract the assets of this episode and plan their reference images.', '抽取本集资产并规划参考图。'] },
  assets_revise: { chainKey: 'assets.curation', thread: 'episode', fallback: ['Revise the assets.', '修订资产。'] },
  storyboard: { chainKey: 'writing.storyboard', thread: 'episode', docType: 'storyboard', fallback: ['Write the storyboard from the script.', '依据文案撰写分镜。'] },
  shots_compile: { chainKey: 'production.storyboard_to_video', thread: 'episode', docType: 'storyboard', fallback: ['Compile the storyboard into video nodes.', '把当前分镜表编译成视频节点。'] },
  shot_revise: { chainKey: 'production.storyboard_to_video', thread: 'episode', docType: 'storyboard', fallback: ['Revise the video prompt of these shots.', '修订这些镜头的视频提示词。'] },
  watch: { chainKey: 'production.watch', thread: 'episode', fallback: ['Watch materials', '查看素材'] },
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
  if (intent.kind === 'edit_image') return { mode: 'edit_asset_image', target: intent.target, ...(intent.renderKey ? { renderKey: intent.renderKey } : {}),
    sources: intent.sources.map(source => ({ kind: source.kind, role: source.role, ...(source.ref ? { ref: source.ref } : {}), ...(source.note ? { note: source.note } : {}) })),
    replace: intent.replace }
  if (intent.kind === 'extract_episode') return { mode: 'extract_episode_assets', skipReview }
  if (intent.kind === 'compile_episode') return { mode: 'compile_episode_videos', skipReview }
  if (intent.kind === 'fill_gaps') return { mode: 'fill_gaps', targetIds: intent.targetIds, skipReview }
  if (intent.kind === 'watch') return { mode: 'watch_media', items: intent.items, ...(detail ? { detail } : {}), skipReview }
  if (intent.kind === 'review') return { mode: 'review_shots', shots: intent.shots, ...(intent.editing ? { editing: intent.editing } : {}), ...(detail ? { detail } : {}), skipReview }
  // The agent compiles shots as its own step once the storyboard is accepted: writing it never rewrites video nodes.
  const documentOnly = chain === 'storyboard' ? { documentOnly: true } : {}
  if (intent.kind === 'revise') return { mode: 'revise', ...(intent.targetIds?.length ? { targetIds: intent.targetIds } : {}),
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
 * The production pack's ports over the platform's public services (docs/design/agent-plaza/08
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
  /**
   * The plan as the current style would have compiled it. States whose prompts cannot be brought
   * to the current style are left out: rendering them would spend credits on images that never bind.
   */
  /**
   * An image plan as it can be rendered now. Items written under another style are brought to the
   * current one (see restyleAssetPlanItems); those whose style could not be proven are left out.
   * Items written for an earlier description of their state are left out too: rendering them
   * draws the old look, which never binds. A restyled state is redrawn only when it has no image
   * for the current style yet.
   */
  const currentStylePlan = async (session: SessionRef, workspace: ProductionWorkspace, items: readonly PlanItem[]) => {
    const style = await deps.styles.find(session.accountId, scopeOf(workspace)).catch(() => undefined)
    const restyled = restyleAssetPlanItems(items, style?.image)
    const assets = (await deps.assets.listAssets(session.accountId, scopeOf(workspace), {})).items
    const owner = new Map(assets.flatMap(asset => asset.variants.map(variant => [variant.id, { asset, variant }] as const)))
    const styleRevision = assetStyleRevision(style?.image)
    const outdated = new Set<string>()
    const current = new Set<string>()
    for (const item of restyled.items) {
      if (item.identity?.kind !== 'asset_variant') continue
      const found = owner.get(item.identity.variantId)
      if (!found) continue
      for (const node of item.nodes) {
        const profile = node.nodeType === 'image_generation' ? node.assetBinding?.profile : undefined
        if (!profile) continue
        const renderKey = profile.renderKey ?? assetAnchorRenderKey(found.asset.assetType)
        if (profile.sourceRevision && profile.sourceRevision !== assetReferenceRevision(found.asset, found.variant, renderKey)) outdated.add(found.variant.id)
        const requirement = assetReferenceRequirements(found.asset, found.variant).find(entry => entry.renderKey === renderKey) ?? { renderKey, title: found.variant.title, description: '' }
        if (found.asset.images.some(image => imageMatchesAssetReference(found.asset, found.variant, requirement, image, styleRevision))) current.add(found.variant.id)
      }
    }
    const left = new Set([...restyled.unrestyledVariantIds, ...outdated])
    const refOf = (variantId: string) => owner.get(variantId)?.variant.refKey ?? variantId
    return {
      items: restyled.items.filter(item => !(item.identity?.kind === 'asset_variant' && left.has(item.identity.variantId))),
      restyledVariantIds: restyled.restyledVariantIds.filter(id => !left.has(id)),
      /** Restyled states that have no image for the current style yet. */
      redrawVariantIds: restyled.restyledVariantIds.filter(id => !left.has(id) && !current.has(id)),
      unrestyledRefs: restyled.unrestyledVariantIds.map(refOf),
      outdatedRefs: [...outdated].map(refOf),
      outdatedIds: [...outdated],
    }
  }
  /**
   * The image plan a call names, or this workspace's latest one when the name is missing or
   * unknown (a model copying a long id can garble it; the plan meant is the latest one).
   */
  const imagePlanOf = async (session: SessionRef, workspace: ProductionWorkspace, planId: string | undefined) => {
    const named = planId ? await deps.plans.getPlan(session.accountId, planId).catch(() => undefined) : undefined
    if (named) return { plan: named, substituted: false }
    const latest = await deps.plans.findLatestPlan({ accountId: session.accountId, chainKey: 'assets.extract', workflowId: workspace.workflowId })
    if (!latest) throw new Error(planId ? `Image plan ${planId} does not exist, and this workspace has no other image plan; extract or revise the assets to plan their images.` : 'This workspace has no image plan yet; extract or revise the assets to plan their images.')
    return { plan: latest, substituted: Boolean(planId) }
  }
  /** The asset states named by ref, as the ids plans know them by. */
  const variantIdsOf = async (session: SessionRef, workspace: ProductionWorkspace, refs: readonly string[] | undefined): Promise<{ ids: string[]; unknown: string[] }> => {
    if (!refs?.length) return { ids: [], unknown: [] }
    const variants = new Map((await deps.assets.listAssets(session.accountId, scopeOf(workspace), {})).items.flatMap(asset => asset.variants.map(variant => [variant.refKey, variant.id] as const)))
    return { ids: refs.flatMap(ref => variants.get(ref) ?? []), unknown: refs.filter(ref => !variants.has(ref)) }
  }
  /**
   * The retry of a run that failed on a passing provider fault (a dropped connection, an upstream
   * briefly away): sent once as it was, under an idempotent client id, so one network blip does
   * not cost the agent a turn. A second failure is the result. Undefined when no retry is due.
   */
  const retryRunOf = async (session: SessionRef, run: ChatAssistantRun): Promise<ChatAssistantRun | undefined> => {
    if (run.status !== 'failed' || !passingFailure(run)) return undefined
    const original = await deps.chat.getMessage(session.accountId, run.threadId, run.userMessageId).catch(() => undefined)
    const clientId = original?.clientMessageId
    const text = original ? textOf(original) : ''
    if (!clientId || clientId.endsWith(RETRY_SUFFIX) || !text) return undefined
    const retryId = `${clientId}${RETRY_SUFFIX}`
    const retry = await deps.chatRepository.findMessageByClientId(run.threadId, retryId)
      ?? await deps.chat.createMessage(session.accountId, session.userId, run.threadId, {
        clientMessageId: retryId, ...(run.chainKey ? { chainKey: run.chainKey } : {}), ...(run.runIntent ? { runIntent: run.runIntent } : {}),
        ...(run.documentTarget ? { documentTarget: run.documentTarget } : {}),
        // The retry carries the original files too: a chain that saw a picture the first time sees it again.
        parts: [...textParts(text), ...(original?.parts ?? []).flatMap((part): CreateChatMessagePartInput[] => part.type === 'image'
          ? [{ type: 'image', mediaObjectId: part.mediaObjectId, ...(part.alt ? { alt: part.alt } : {}) }]
          : part.type === 'file' ? [{ type: 'file', mediaObjectId: part.mediaObjectId, name: part.name }] : [])],
      }, { locale: session.locale, ...(run.callerContext ? { callerContext: run.callerContext } : {}) }).catch(() => undefined)
    return retry ? await deps.chatRepository.findAssistantRun({ accountId: session.accountId, userMessageId: retry.id }) : undefined
  }
  /** Whether a run is itself the retry of another. */
  const isRetry = async (session: SessionRef, run: ChatAssistantRun): Promise<boolean> => {
    const message = await deps.chat.getMessage(session.accountId, run.threadId, run.userMessageId).catch(() => undefined)
    return Boolean(message?.clientMessageId?.endsWith(RETRY_SUFFIX))
  }
  /**
   * The run that answers for a chain target: the run itself, or its retry once one is due. The job
   * normally follows the retry as soon as the first run fails (`retry`); reading through here
   * covers a target whose failure event was missed.
   */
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
    preflightImageless: string[] | undefined,
    storyboard: { id: string; version: number; updatedAt: string; content: string },
    parsed: ReturnType<typeof parseStoryboardProtocol> | undefined,
    assets: ReadonlyArray<{ refKey: string; name: string; updatedAt: string; variants: ReadonlyArray<{ id: string; refKey: string }>; images: ReadonlyArray<{ variantId?: string | undefined }> }>,
  ): NonNullable<WorkspaceOverview['storyboard']> => {
    const changedAfter = assets.filter(asset => asset.updatedAt > storyboard.updatedAt).map(asset => asset.name)
    const named = new Set(extractReferences(storyboard.content).map(reference => reference.refKey))
    // The studio's preflight resolves refs the way the compiler does (episode states included);
    // without it, a ref whose state has no image is the plain reading of the same fact.
    const imageless = preflightImageless ?? assets.flatMap(asset => [
      ...(named.has(asset.refKey) && asset.images.length === 0 ? [asset.refKey] : []),
      ...asset.variants.filter(variant => named.has(variant.refKey) && !asset.images.some(image => image.variantId === variant.id)).map(variant => variant.refKey),
    ])
    // How finely it is divided: a shot is one generation, so many single-composition shots means
    // a cut was turned into a generation (docs/design/agent-plaza/15). A fact, never a gate.
    const single = (parsed?.value ?? []).filter(shot => compositionCount(shot.body) <= 1).length
    return { id: storyboard.id, version: storyboard.version, updatedAt: storyboard.updatedAt,
      ...(single ? { singleComposition: single } : {}),
      ...(changedAfter.length ? { assetsChangedAfter: changedAfter.slice(0, 20) } : {}),
      ...(imageless.length ? { imagelessRefs: imageless.slice(0, 20) } : {}),
      ...(parsed?.errors.length ? { problems: parsed.errors.length } : {}) }
  }
  const overview = async (session: SessionRef, workspace: ProductionWorkspace): Promise<WorkspaceOverview> => {
    const scope = scopeOf(workspace)
    const [script, storyboard, style, assetList, canvas, runtime, compositions, episode, generation, preflight, reference, pendingRunNodes] = await Promise.all([
      deps.documents.findCurrentDocument(session.accountId, scope, 'episode_script', workspace.episodeId),
      deps.documents.findCurrentDocument(session.accountId, scope, 'storyboard', workspace.episodeId),
      deps.styles.find(session.accountId, scope),
      deps.assets.listAssets(session.accountId, scope, {}),
      canvasOf(session.accountId, workspace.workflowId),
      deps.workflows.listNodeRuntime(workspace.workflowId, session.accountId).catch(() => []),
      deps.compositions.list(session.accountId, finalCutOwner(workspace), 1),
      deps.episodes.findEpisodeByWorkflow(session.accountId, workspace.workflowId).catch(() => undefined),
      generationFacts(session.accountId, workspace.workflowId),
      deps.preflight?.inspect(session.accountId, { workflowId: workspace.workflowId }).catch(() => undefined),
      deps.references?.current(session.accountId, workspace.episodeId).catch(() => undefined),
      deps.workflows.listPendingRunNodeIds(workspace.workflowId, session.accountId).catch(() => [] as string[]),
    ])
    const pendingInRun = new Set(pendingRunNodes)
    const variantIds = assetList.items.flatMap(asset => asset.variants.map(variant => variant.id))
    const [pending, kept] = await Promise.all([
      deps.imageCandidates?.candidates(session.accountId, variantIds).catch(() => []) ?? [],
      deps.imageCandidates?.keptChoices?.(session.accountId, variantIds).catch(() => []) ?? [],
    ])
    const waiting = new Map<string, number>()
    for (const candidate of pending) waiting.set(candidate.variantId, (waiting.get(candidate.variantId) ?? 0) + 1)
    const chosen = new Set(kept)
    const taskIds = [...new Set([...runtime.flatMap(entry => entry.latestTaskId ? [entry.latestTaskId] : []), ...(canvas?.snapshot.nodes ?? []).flatMap(node => 'mediaView' in node.data && node.data.mediaView?.taskId ? [node.data.mediaView.taskId] : [])])]
    const taskRows = taskIds.length ? await deps.db.select({ id: tasks.id, output: tasks.output, error: tasks.errorMessage, code: tasks.errorCode, messageKey: tasks.errorMessageKey, media: sql<TaskConfig['media'] | null>`${tasks.config}->'media'` }).from(tasks).where(and(eq(tasks.accountId, session.accountId), inArray(tasks.id, taskIds))) : []
    const taskMap = new Map(taskRows.map(row => [row.id, row]))
    const runtimeByNode = new Map(runtime.map(entry => [entry.nodeId, entry]))
    // What an unpinned node's output reads as: its latest task, or the latest that succeeded when that one did not (design 37 §1).
    const shownOutputTask = (entry: typeof runtime[number] | undefined) => entry?.status === 'succeeded' ? entry.latestTaskId : entry?.latestSucceededTaskId ?? entry?.latestTaskId
    const nodes = new Map((canvas?.snapshot.nodes ?? []).map(node => [node.id, node]))
    const bindings = storyboard && canvas ? documentShotBindings(canvas.snapshot.shotBindings, storyboard.id) : new Map()
    const shots: ShotFact[] = []
    // A continuing shot's prompt as its take on show was rendered from, read after the list (40 §1.4).
    const renderedPrompts = new Map<ShotFact, string>()
    const continuityOn = generation.continuity !== false
    const parsedStoryboard = storyboard ? parseStoryboardProtocol(normalizeStoryboardText(storyboard.content)) : undefined
    const currentStyle = styleDigest(style)
    // One binding rule for the compiler, the staleness and these facts (docs/design/agent-plaza/35).
    const assetStyle = assetStyleRevision(style?.image)
    const bindingChanged = (ref: string, media: string) => assetStateBindingChanged(assetList.items, ref, media, { styleRevision: assetStyle, noImageMedia: NO_IMAGE_MEDIA })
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
      const base = { id: shot.shotId, index: shot.index, title: shot.title ?? '', ...(shot.duration?.kind === 'seconds' ? { seconds: shot.duration.seconds } : {}),
        ...(named.length ? { refs: [...new Set(named.map(reference => reference.refKey))] } : { unreferenced: true }),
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
      const staleReasons = shotCompileStaleness(video.data.config.planItemRef?.compileInputs, { shot, assets: assetList.items, style: currentStyle, bindingChanged, continuity: continuityOn,
        ...(compiledContinues ? { continuationLinked: readsLastFrameOf(video, bindings.get(compiledContinues)?.video) } : {}),
        ...(reference?.status === 'analyzing' ? {} : { referenceVideo: referenceFollowDigest(reference, referenceShotsOf(shot.body)) }) })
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
      const renderedDigest = shownTask ? state?.inputDigests?.[shownTask] : undefined
      const earlierInputs = Boolean(renderedDigest && renderedDigest !== storyboardNodeInputDigest(video))
      const recordedRefs = video.data.config.planItemRef?.compileInputs?.refs ?? []
      const tail = resource?.kind === 'video' ? shotTailOf(resources, resource.id) : undefined
      shots.push({ ...base, target, node: video.id, status,
        ...(recordedRefs.length ? { bound: recordedRefs.map(boundFact) } : {}),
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
      if (session.settings?.editing === 'advanced') {
        const edit = editFacts?.edit
        if (finalSourceEdit && (!edit || edit.version !== finalSourceEdit.version || edit.hash !== finalSourceEdit.hash)) finalStaleReasons.push('edit_changed')
        if (!finalSourceEdit && edit) finalStaleReasons.push('edit_source_missing')
      } else {
        const currentShots = shots.filter(shot => shot.status === 'succeeded' && shot.videoMediaObjectId)
        const shotByMedia = new Map(currentShots.map(shot => [shot.videoMediaObjectId!, shot]))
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
          // Older simple-mode compositions had no stable shot id. Keep a safe positional
          // fallback for those records, while comparing the complete sequence.
          const expectedMedia = currentShots.map(shot => shot.videoMediaObjectId!)
          if (finalMedia.length !== expectedMedia.length || finalMedia.some((mediaId, index) => mediaId !== expectedMedia[index])) {
            for (const shot of currentShots) if (!finalMedia.includes(shot.videoMediaObjectId!)) finalStaleReasons.push(`shot_media_changed:${shot.id}`)
            for (const [index, mediaId] of finalMedia.entries()) {
              const expectedId = expectedMedia[index]
              if (expectedId && mediaId !== expectedId) {
                const shot = shotByMedia.get(expectedId)
                if (shot) finalStaleReasons.push(`shot_media_changed:${shot.id}`)
              }
            }
          }
        }
      }
      if (final.outputMediaObjectId) {
        // Viewed means its observation reached this session's agent, not that a cached viewing exists.
        finalViewed = (await deps.db.select({ id: agentToolCalls.id }).from(agentToolCalls).where(and(eq(agentToolCalls.sessionId, session.sessionId),
          sql`jsonb_exists(${agentToolCalls.receipt}->'deliveredMedia', ${final.outputMediaObjectId})`)).limit(1)).length > 0
      }
    }

    return {
      ...(episode?.durationTargetSeconds ? { targetSeconds: episode.durationTargetSeconds } : {}),
      ...(generation.video ? { video: generation.video } : {}), ...(generation.image ? { image: generation.image } : {}),
      ...(generation.realPerson ? { realPerson: generation.realPerson } : {}),
      ...(generation.continuity !== undefined ? { continuity: generation.continuity } : {}),
      ...(script ? { script: { id: script.id, version: script.version, characters: script.content.length, updatedAt: script.updatedAt, ...authorOf(script.actorType) } } : {}),
      ...(storyboard ? { storyboard: { ...storyboardFacts(preflight?.imagelessAssets.map(asset => asset.refKey), storyboard, parsedStoryboard, assetList.items), ...authorOf(storyboard.actorType) } } : {}),
      ...(style ? { style: { version: style.version ?? 1, ...(style.summary ? { summary: style.summary.slice(0, 400) } : {}),
        ...(shots.some(shot => shot.staleReasons?.includes('style_changed')) ? { staleShots: shots.filter(shot => shot.staleReasons?.includes('style_changed')).length } : {}) } } : {}),
      ...(reference ? { reference: referenceFactOf(reference) } : {}),
      assets: assetList.items.map(asset => ({
        ref: asset.refKey, name: asset.name, type: asset.assetType,
        states: asset.variants.map(variant => {
          const images = asset.images.filter(image => image.variantId === variant.id)
          // A picture rendered here carries how it was rendered; one without it is the person's own photo.
          const supplied = images.some(image => image.isPrimary && (image.supplied || (asset.assetType === 'character' && !image.profile?.renderKey && !image.profile?.sourceRevision)))
          const binding = assetStateBinding(asset, variant, { styleRevision: assetStyle })
          const outdated = binding?.outdated ?? []
          return { ref: variant.refKey, title: variant.title, images: images.length, ...(supplied ? { supplied: true } : chosen.has(variant.id) ? { chosen: true } : {}),
            ...(binding ? { bound: binding.image.refKey } : {}),
            ...(outdated.length ? { outdated: {
              reasons: outdated,
              ...(outdated.includes('style') ? { madeUnderStyle: styleVersionOf.get(binding!.image.profile?.styleRevision ?? '') ?? 'earlier' } : {}),
              ...(outdated.includes('description') ? { madeFrom: binding!.image.profile?.description ?? '', now: variant.description ?? asset.description ?? '' } : {}),
            } } : {}),
            ...(waiting.get(variant.id) ? { candidates: waiting.get(variant.id) } : {}) }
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
      }, { locale: session.locale })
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
        // A workspace the person kept as a studio project is theirs now and outlives the session.
        const [row] = await deps.db.select({ listed: projects.listed }).from(projects)
          .where(and(eq(projects.id, workspace.projectId), eq(projects.accountId, session.accountId), isNull(projects.deletedAt))).limit(1)
        if (row && !row.listed) await deps.projects.deleteProject(session.accountId, workspace.projectId)
      },
      setTargetLength: async (session, workspace, seconds) => { await deps.episodes.updateEpisode(session.accountId, workspace.episodeId, { durationTargetSeconds: seconds }) },
      setRealPersonMode: async (session, workspace, on) => {
        try { await deps.generationProfiles.setRealPersonMode(session.accountId, workspace.workflowId, on) } catch (error) {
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
        const thread = await deps.chat.createThread(session.accountId, chain.thread === 'style'
          ? { ensure: true, projectId: workspace.projectId, purpose: 'series_style' }
          : { ensure: true, workflowId: workspace.workflowId, purpose: 'episode' }, session.userId)
        const fallback = chain.fallback[zh(session.locale) ? 1 : 0]
        const text = callText(session.locale, input) || fallback
        const message = await deps.chat.createMessage(session.accountId, session.userId, thread.id, {
          clientMessageId: input.idempotencyKey, chainKey: chain.chainKey, runIntent: runIntentOf(input.chain, input.intent, session.settings?.viewing),
          ...(chain.docType ? { documentTarget: { docType: chain.docType, episodeId: workspace.episodeId } } : {}),
          // The files the call is about travel as the message's own, so the chain sees and binds them.
          parts: [...textParts(text), ...(input.attachments ?? []).map(file => file.kind === 'image'
            ? { type: 'image' as const, mediaObjectId: file.mediaObjectId, alt: file.name.slice(0, 200) }
            : { type: 'file' as const, mediaObjectId: file.mediaObjectId, name: file.name.slice(0, 500) })],
        }, { locale: session.locale, ...(input.context ? { callerContext: input.context } : {}) })
        const run = await deps.chatRepository.findAssistantRun({ accountId: session.accountId, userMessageId: message.id })
        if (!run) throw new Error('The chain run was not queued.')
        return { runId: run.id }
      },
      reconcile: async (session, workspace, input) => {
        const chain = CHAINS[input.chain]
        const thread = await deps.chat.createThread(session.accountId, chain.thread === 'style'
          ? { ensure: true, projectId: workspace.projectId, purpose: 'series_style' }
          : { ensure: true, workflowId: workspace.workflowId, purpose: 'episode' }, session.userId)
        const message = await deps.chatRepository.findMessageByClientId(thread.id, input.idempotencyKey)
        if (!message) return undefined
        const run = await deps.chatRepository.findAssistantRun({ accountId: session.accountId, userMessageId: message.id })
        if (!run) return undefined
        return { runId: run.id, status: targetStatus(run.status) }
      },
      outcome: async (session, runId) => {
        const run = await currentChainRun(session, runId)
        if (!run) return { status: 'failed', text: '', error: 'The run no longer exists.' }
        const message = await deps.chat.getMessage(session.accountId, run.threadId, run.assistantMessageId)
        // The whole reply: each caller decides what of it the agent reads. A structured result
        // (a viewing's observations) cut here could never be read again.
        const text = textOf(message)
        const intent = run.runIntent
        const media = intent?.mode === 'watch_media' ? intent.items.map(item => ({ id: item.id, mediaObjectId: item.mediaObjectId, ...(item.range ? { range: item.range } : {}) }))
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
          : plan?.type === 'plan' && (plan.warningCount || assets?.type === 'asset_changes') ? (await deps.plans.getPlan(session.accountId, plan.planId).catch(() => undefined))?.planGraph?.items ?? [] : []
        // Why each reference image was planned, as the asset chain recorded it.
        const plannedImages = planItems.flatMap(item => (item.report.adjustments ?? []).filter(issue => issue.code === 'image_planned').map(issue => ({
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
          ...(assets?.type === 'asset_changes' ? { assetChanges: { refs: [...new Set(assets.applied.flatMap(item => [item.assetRef, item.variantRef].filter((ref): ref is string => Boolean(ref))))], summary:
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
      placeAssetImages: async (session, workspace, input) => {
        const { plan, substituted } = await imagePlanOf(session, workspace, input.planId)
        const canvas = await canvasOf(session.accountId, workspace.workflowId)
        if (!canvas) throw new Error('The canvas is unavailable.')
        const states = await variantIdsOf(session, workspace, input.regenerate)
        const styled = await currentStylePlan(session, workspace, plan.planGraph?.items ?? [])
        const projection = await applyServerCanvasChange(deps.db, { accountId: session.accountId, workflowId: workspace.workflowId }, snapshot => {
          const projected = projectAssetPlanItems(snapshot, { planId: plan.id, items: styled.items, episodeId: workspace.episodeId, sectionTitle: zh(session.locale) ? '资产' : 'Assets',
            refreshVariantIds: [...new Set([...states.ids.filter(id => !styled.outdatedIds.includes(id)), ...styled.redrawVariantIds])] })
          return { nodes: projected.nodes, edges: projected.edges, value: projected }
        })
        // Resyncing the room is what reaches the sockets of every replica.
        if (projection.insertedNodeIds.length || projection.refreshedNodeIds.length) await deps.canvasRooms.snapshotForWorkflow(canvas.workflow)
        return { sectionId: projection.sectionId, nodeIds: projection.nodeIds, inserted: projection.insertedNodeIds.length, skipped: projection.skippedItemKeys.length,
          refreshedNodeIds: projection.refreshedNodeIds, unknownStates: states.unknown,
          ...(styled.restyledVariantIds.length ? { restyled: styled.restyledVariantIds.length } : {}),
          ...(styled.unrestyledRefs.length ? { unrestyled: styled.unrestyledRefs } : {}),
          ...(styled.outdatedRefs.length ? { outdated: styled.outdatedRefs } : {}),
          planId: plan.id, ...(substituted ? { substitutedFor: input.planId } : {}) }
      },
      estimateImageEdit: async (session, workspace, input) => {
        const unit = zh(session.locale) ? '改图' : 'edited image'
        const profile = await deps.generationProfiles.resolve(session.accountId, { workflowId: workspace.workflowId }).catch(() => undefined)
        if (!profile) return { units: [{ label: unit, count: 1 }] }
        const draft = createVideoCapabilityProbe(deps.modelRegistry, profile).imageTaskDraft({ prompt: 'edit' })
        const estimate = await deps.tasks.estimateTaskCost({ draft: draft as TaskDraftConfig, mediaCounts: { inputImages: input.inputs, firstFrame: 0, lastFrame: 0, referenceAudios: 0, referenceImages: 0, referenceVideos: 0 } }, session.accountId).catch((error: unknown) => {
          if (accessRefusal(error)) throw new Error(refusalText(error, profile.imageDefaults.model))
          return undefined
        })
        return { ...(estimate ? { credits: Math.round(estimate.estimatedCost * 100) / 100 } : {}), units: [{ label: unit, count: 1 }] }
      },
      estimateAssetImages: async (session, workspace, input) => {
        const { plan } = await imagePlanOf(session, workspace, input.planId)
        const canvas = await canvasOf(session.accountId, workspace.workflowId)
        const styled = await currentStylePlan(session, workspace, plan.planGraph?.items ?? [])
        const projected = projectAssetPlanItems({ nodes: canvas?.snapshot.nodes ?? [], edges: canvas?.snapshot.edges ?? [] },
          { planId: plan.id, items: styled.items, episodeId: workspace.episodeId, sectionTitle: 'Assets',
            refreshVariantIds: [...new Set([...(await variantIdsOf(session, workspace, input.regenerate)).ids.filter(id => !styled.outdatedIds.includes(id)), ...styled.redrawVariantIds])] })
        // What will render: nodes placed now or refreshed, and nodes placed when the plan was made
        // that have not rendered yet. A node that already holds its image or is rendering is not paid again.
        const runtime = new Map((await deps.workflows.listNodeRuntime(workspace.workflowId, session.accountId).catch(() => [])).map(entry => [entry.nodeId, entry.status]))
        const again = new Set([...projected.insertedNodeIds, ...projected.refreshedNodeIds])
        const rendering = new Set(projected.nodeIds.filter(nodeId => again.has(nodeId)
          || !['succeeded', 'queued', 'running', 'preparing'].includes(runtime.get(nodeId) ?? '')))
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
      cancelRun: async (session, runId) => { if (await ownsRun(session.accountId, runId)) await deps.workflows.cancelRun(runId).catch(() => undefined) },
    },
    assets: {
      useImage: async (session, workspace, input) => {
        const scope = scopeOf(workspace)
        const { items } = await deps.assets.listAssets(session.accountId, scope, {})
        const wanted = input.asset?.trim(), name = input.name?.trim()
        let asset = items.find(item => item.refKey === wanted || item.variants.some(variant => variant.refKey === wanted))
          ?? items.find(item => item.name === (name ?? wanted))
        let created = false
        if (!asset) {
          if (!name || !input.type) return { problem: wanted ? `No asset "${wanted}" exists. Asset refs are in the state; to add a new asset give "name" and "type".` : 'Give the ref of an existing asset, or a "name" and "type" to add one.' }
          asset = await deps.assets.createAsset(session.accountId, session.userId, scope, { assetType: input.type, name, aliases: [], attributes: {}, ...(input.description ? { description: input.description } : {}) })
          created = true
        }
        const variant = asset.variants.find(item => item.refKey === (input.state ?? wanted)) ?? asset.variants[0]
        if (!variant) return { problem: `Asset "${asset.name}" has no state to hold an image.` }
        if (input.state && variant.refKey !== input.state) return { problem: `Asset "${asset.name}" has no state "${input.state}". Its states: ${asset.variants.map(item => item.refKey).join(', ')}.` }
        // The person's own image is the reference from now on.
        await deps.assets.bindImage(session.accountId, asset.id, { mediaObjectId: input.imageRef, variantId: variant.id, isPrimary: true })
        await linkAssets(session, workspace, [asset.id])
        return { assetRef: asset.refKey, assetName: asset.name, stateRef: variant.refKey, created }
      },
      linkToEpisode: async (session, workspace, refs) => {
        if (!refs.length) return
        const { items } = await deps.assets.listAssets(session.accountId, scopeOf(workspace), {})
        const wanted = new Set(refs)
        await linkAssets(session, workspace, items.filter(asset => wanted.has(asset.refKey) || asset.variants.some(variant => wanted.has(variant.refKey))).map(asset => asset.id))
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
        if (!candidate || !await deps.imageCandidates.adopt(session.accountId, input.candidate)) return { problem: 'That image is no longer waiting to be adopted.' }
        return { assetName: asset.name, stateRef: asset.variants.find(variant => variant.id === candidate.variantId)?.refKey ?? candidate.variantId }
      },
    },
    compose: {
      start: async (session, workspace, input) => {
        const composition = await deps.compositions.create(session.accountId, session.userId, {
          ownerRef: finalCutOwner(workspace), workflowId: workspace.workflowId, clientRequestId: input.requestId,
          timeline: session.settings?.editing === 'advanced' && deps.editing ? await deps.editing.export({ accountId: session.accountId, ...workspace }) : { clips: input.clips },
        })
        return { id: composition.id }
      },
      status: async id => targetStatus(await deps.compositions.status(id) ?? 'failed'),
      cancel: async (session, id) => { await deps.compositions.cancel(session.accountId, id).catch(() => undefined) },
      findByRequestId: async (session, requestId) => await deps.compositions.findByRequestId(session.accountId, requestId),
    },
  }
}
