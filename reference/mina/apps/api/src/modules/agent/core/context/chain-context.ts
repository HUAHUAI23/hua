import type { GenerationProfile } from '@mina/contracts/modules/agent/generation-profile'
import type { StyleProfile } from '@mina/contracts/modules/agent/style-profile'
import type { Episode } from '@mina/contracts/modules/series/episode'
import type { StoryDocument, StoryDocumentType, StoryDocumentVersion } from '@mina/contracts/modules/series/story-document'
import type { StoryAsset, StoryAssetSummary } from '@mina/contracts/modules/story-assets'
import { ReferenceTokenRegex } from '@mina/contracts/modules/agent/reference'
import type { EpisodeAssetUsage } from '@mina/contracts/modules/series/episode-asset'
import type { MinaLocale } from '@mina/i18n'
import { planItemIdentityKey } from '@mina/contracts/modules/agent/plan-graph'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { shotRefOfNode, type ShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'

import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import { applicationFailure } from '../../../chat/chat-error-classifier'
import type { CompileUploadReference } from '../../compiler/compiler-types'
import type { ChainContextNeeds, ChainRuntimeDeps } from '../chain-module'
import { isPlanCheckpoint } from '../runtime/plan-checkpoint'
import { resolveAssetScope, scopeProjectId, type AssetScope } from './asset-scope'
import { uploadReferences } from './uploads'
import type { ReferenceRecord } from '../../../reference-video/reference.repository'

/**
 * Everything a chain needs resolved before its first model call,
 * assembled once per run according to the chain's declared
 * `contextNeeds`. Undeclared needs stay empty so chains cannot
 * accidentally depend on context they did not declare.
 */
export interface ChainContext {
  canvasNodes?: WorkflowCanvasNode[]
  /** Shot → video bindings of the same canvas read; present exactly when `canvasNodes` is. */
  canvasShotBindings?: ShotBindings
  /** Stable plan identities currently represented by live canvas nodes. */
  canvasIdentityKeys?: Set<string>
  /**
   * Loaded per declared `documents` needs, plus the run's
   * documentTarget current draft (read-modify-write by default).
   */
  documents: {
    edit?: StoryDocument
    episodeScript?: StoryDocument
    masterScript?: StoryDocument
    scriptBatch?: StoryDocument
    storyboard?: StoryDocument
  }
  /** The earlier version of the target document a revision starts from, when the run names one. */
  revisionBase?: StoryDocumentVersion
  /** The episode this canvas belongs to, when it is an episode canvas. */
  episode?: Episode
  /**
   * Assets this episode has used, by id. Extraction records both what
   * it created and what the script merely mentioned, so this is the
   * episode's cast — empty before the first extraction.
   */
  episodeAssetIds: string[]
  /**
   * The states each linked asset is used in, per usage record; an asset with
   * no records uses its default state (see `episodeAssetStateIds`). Keyed by
   * every linked asset, so presence also means "in this episode".
   */
  episodeUsagesByAssetId: Map<string, EpisodeAssetUsage[]>
  generationProfile?: GenerationProfile
  /**
   * Full hydration for a selected set, in the order given. Chains call
   * it after selection so a scope of any size is matched in full while
   * only what a run renders carries descriptions and media.
   */
  hydrateAssets(assetIds: string[]): Promise<StoryAsset[]>
  scope?: AssetScope
  /**
   * Every asset in scope, projected to what matching and duplicate
   * detection need. Unbounded on purpose: an asset missing here is one
   * an extraction chain will re-create, and the projection is roughly
   * an eighth of a hydrated asset.
   */
  storyAssets: StoryAssetSummary[]
  styleProfile?: StyleProfile
  /** The analysed reference video this episode (or, without an episode, this project) follows. */
  reference?: ReferenceRecord
  uploads: CompileUploadReference[]
  /**
   * What this chain has already produced, by durable identity: the
   * union of the live canvas nodes and the most recent plan. Consumers
   * scope it further (a shot chain to the current storyboard document,
   * say) because identity keys outlive both the plan and the document
   * they were minted from.
   */
  priorPlan?: {
    byIdentity: Map<string, {
      compiledPrompt: string
      generatedText: string
      handEdited: boolean
      hasOutput: boolean
    }>
    /** Absent when every identity came from the canvas. */
    planId?: string
  }
}

const nodeIdentityKey = (node: WorkflowCanvasNode, bindings: ShotBindings): string | undefined => {
  if (node.data.nodeType === 'video_generation') {
    const ref = shotRefOfNode(bindings, node.id)
    return ref?.role === 'video' ? planItemIdentityKey({ kind: 'shot', documentId: ref.documentId, shotId: ref.shotId })
      : node.data.config.planItemRef?.identityKey
  }
  if (node.data.nodeType === 'image_generation') {
    return node.data.config.planItemRef?.identityKey
      ?? (node.data.config.assetBinding
        ? planItemIdentityKey({ kind: 'asset_variant', variantId: node.data.config.assetBinding.variantId, ...(node.data.config.assetBinding.profile?.renderKey ? { renderKey: node.data.config.assetBinding.profile.renderKey } : {}) })
        : undefined)
  }
  return undefined
}

const loadPriorPlan = async (
  deps: ChainRuntimeDeps,
  input: GenerateAssistantMessageInput,
  needs: ChainContextNeeds,
  canvasNodes: WorkflowCanvasNode[] | undefined,
  canvasShotBindings: ShotBindings,
): Promise<ChainContext['priorPlan']> => {
  const chainKey = input.run?.chainKey
  if (!needs.priorPlan || !chainKey || !input.thread) {
    return undefined
  }
  const latest = await deps.agentPlansService.findLatestPlan({
    ...(chainKey === 'assets.extract' ? { imagePurpose: 'batch' as const } : {}),
    accountId: input.accountId,
    chainKey,
    threadId: input.thread.id,
    ...(input.thread.workflowId ? { workflowId: input.thread.workflowId } : {}),
  })
  // A run that never finished produced no round to build on; the canvas still speaks for the rest.
  const plan = isPlanCheckpoint(latest) ? undefined : latest
  const resolvedCanvasNodes = canvasNodes ?? []
  const canvasNodeByIdentity = new Map<string, typeof resolvedCanvasNodes[number]>()
  for (const node of resolvedCanvasNodes) {
    const key = nodeIdentityKey(node, canvasShotBindings)
    // The bound video speaks for its shot; a candidate created for the same shot never overrides it.
    const boundVideo = node.data.nodeType === 'video_generation' && shotRefOfNode(canvasShotBindings, node.id)?.role === 'video'
    if (key && (boundVideo || !canvasNodeByIdentity.has(key))) {
      canvasNodeByIdentity.set(key, node)
    }
  }
  const planItemByIdentity = new Map<string, { generatedText: string; prompt: string }>()
  for (const [index, item] of (plan?.planGraph?.items ?? []).entries()) {
    // A failed item without nodes produced no result to build on; its text is whatever the model
    // or the provider returned instead (a malformed envelope, a refusal notice).
    if (!item.identity || (item.status === 'failed' && item.nodes.length === 0)) {
      continue
    }
    planItemByIdentity.set(planItemIdentityKey(item.identity), {
      generatedText: plan?.items[index]?.generatedText ?? '',
      prompt: item.nodes.at(-1)?.prompt ?? '',
    })
  }
  // The canvas is the durable record of what this chain has produced;
  // the latest plan only covers the last run. A targeted re-run plans
  // one item, so reading identities from the plan alone would make the
  // round after it blind to every other shot that is still on screen.
  const byIdentity = new Map<string, { compiledPrompt: string; generatedText: string; handEdited: boolean; hasOutput: boolean }>()
  for (const key of new Set([...planItemByIdentity.keys(), ...canvasNodeByIdentity.keys()])) {
    const node = canvasNodeByIdentity.get(key)
    const planItem = planItemByIdentity.get(key)
    const media = node && (node.data.nodeType === 'video_generation' || node.data.nodeType === 'image_generation')
      ? node.data
      : undefined
    byIdentity.set(key, {
      compiledPrompt: media?.config.task?.prompt ?? planItem?.prompt ?? '',
      generatedText: planItem?.generatedText ?? '',
      handEdited: Boolean(media && !media.config.planItemRef),
      hasOutput: Boolean(media?.mediaView?.outputResourceId),
    })
  }
  return byIdentity.size > 0
    ? { byIdentity, ...(plan ? { planId: plan.id } : {}) }
    : undefined
}

/**
 * Guard for chains that only make sense on a canvas conversation
 * (anything that reads or writes scope-bound state).
 */
export const requireChainScope = (context: ChainContext, chainKey: string): AssetScope => {
  if (!context.scope) {
    throw applicationFailure(
      'CHAT_ASSISTANT_RESPONSE_FAILED',
      'This agent chain requires a canvas conversation.',
      { chainKey },
    )
  }
  return context.scope
}

/**
 * The episode's own cast, for a chain that writes about one episode.
 * Falls back to the whole scope when the episode has no membership yet
 * — before the first extraction, narrowing would leave the chain with
 * no reference grammar at all.
 */
export const episodeScopedAssets = (context: ChainContext, named = ''): StoryAssetSummary[] => {
  if (context.episodeAssetIds.length === 0) {
    return context.storyAssets
  }
  const ids = new Set(context.episodeAssetIds)
  // What the text names (a storyboard, a request) is in scope whether or not the episode recorded it.
  const refs = new Set([...named.matchAll(ReferenceTokenRegex)].map(match => match[0].slice(1)))
  const scoped = context.storyAssets.filter((asset) => ids.has(asset.id) || refs.has(asset.refKey)
    || asset.variantRefKeys.some(ref => refs.has(ref)) || asset.imageRefKeys.some(ref => refs.has(ref)))
  return scoped.length > 0 ? scoped : context.storyAssets
}

/** Invariant accessor for chains that declare the profile need. */
export const requireGenerationProfile = (context: ChainContext): GenerationProfile => {
  if (!context.generationProfile) {
    throw new Error('Chain context has no generation profile; declare the generationProfile context need.')
  }
  return context.generationProfile
}

/** Give visual authors the exact medium-specific style the compiler
 * will append. Non-visual consumers can still request only a summary. */
export const styleContextText = (
  styleProfile: StyleProfile | undefined,
  locale: MinaLocale = 'en',
  medium?: 'image' | 'video',
): string | undefined =>
  styleProfile
    ? [
        locale === 'zh-Hans' ? '## 项目风格' : '## Project style',
        styleProfile.summary,
        ...(medium ? [
          locale === 'zh-Hans'
            ? `完整${medium === 'image' ? '图像' : '视频'}风格：${styleProfile[medium].prompt}`
            : `Full ${medium} style: ${styleProfile[medium].prompt}`,
          ...(styleProfile[medium].negativePrompt
            ? [locale === 'zh-Hans'
                ? `对应负向约束：${styleProfile[medium].negativePrompt}`
                : `Corresponding negative constraints: ${styleProfile[medium].negativePrompt}`]
            : []),
        ] : []),
        ...(styleProfile.referenceNotes.length > 0
          ? [`${locale === 'zh-Hans' ? '备注' : 'Notes'}: ${styleProfile.referenceNotes.join(' / ')}`]
          : []),
      ].join('\n')
    : undefined

/** The context document slot a doc type loads into. */
const documentSlotForType: Record<StoryDocumentType, keyof ChainContext['documents']> = {
  edit: 'edit',
  episode_script: 'episodeScript',
  master_script: 'masterScript',
  script_batch: 'scriptBatch',
  storyboard: 'storyboard',
}

const loadContextDocuments = async (
  deps: ChainRuntimeDeps,
  input: GenerateAssistantMessageInput,
  needs: ChainContextNeeds,
  scope: AssetScope | undefined,
  episode: Episode | undefined,
): Promise<ChainContext['documents']> => {
  if (!scope) {
    return {}
  }
  const wanted = new Set<StoryDocumentType>()
  if (needs.documents?.masterScript) {
    wanted.add('master_script')
  }
  if (needs.documents?.scriptBatch && input.run?.documentTarget?.batchId) {
    wanted.add('script_batch')
  }
  if (needs.documents?.episodeScript) {
    wanted.add('episode_script')
  }
  if (needs.documents?.storyboard) {
    wanted.add('storyboard')
  }
  // The run's landing target always joins the read set so refinement
  // instructions iterate on the current draft instead of restarting.
  const target = input.run?.documentTarget
  if (target && (
    target.docType === 'master_script' ||
    (target.docType === 'script_batch' && target.batchId) ||
    target.docType === 'episode_script' || target.docType === 'storyboard'
  )) {
    wanted.add(target.docType)
  }
  const documents: ChainContext['documents'] = {}
  for (const docType of wanted) {
    const episodeId = docType === 'episode_script' || docType === 'storyboard' ? episode?.id : undefined
    const batchId = docType === 'script_batch' ? target?.batchId : undefined
    const document = await deps.storyDocumentsService.findCurrentDocument(
      input.accountId,
      scope,
      docType,
      episodeId,
      batchId,
    )
    if (document) {
      documents[documentSlotForType[docType]] = document
    }
  }
  return documents
}

/** The earlier version a revision names as its starting point; none when it names the current one. */
const loadRevisionBase = async (
  deps: ChainRuntimeDeps,
  input: GenerateAssistantMessageInput,
  documents: ChainContext['documents'],
): Promise<StoryDocumentVersion | undefined> => {
  const intent = input.run?.runIntent
  const target = input.run?.documentTarget
  if ((intent?.mode !== 'revise' && intent?.mode !== 'write_episode_storyboard') || !intent.baseVersion || !target || target.selection) return undefined
  const document = documents[documentSlotForType[target.docType]]
  if (!document || intent.baseVersion >= document.version) return undefined
  return deps.storyDocumentsService.getVersion(input.accountId, document.id, intent.baseVersion)
}

/**
 * Renders a loaded document as a context segment. Chains append it to
 * the model's user context so the current draft is what a refinement
 * instruction operates on.
 */
export const documentContextText = (
  document: StoryDocument | undefined,
  locale: MinaLocale,
  heading?: string,
): string | undefined =>
  document
    ? [
        heading ?? (locale === 'zh-Hans' ? `## 当前文档（v${document.version}）` : `## Current document (v${document.version})`),
        document.content,
      ].join('\n')
    : undefined

/**
 * What a document-targeted run is working on. With a selection the
 * chain sees only that excerpt and is told to return only its
 * replacement; without one it sees the whole document and replaces it.
 */
export const documentWorkingText = (
  documents: ChainContext['documents'],
  input: GenerateAssistantMessageInput,
  locale: MinaLocale,
  base?: StoryDocumentVersion,
): string | undefined => {
  const target = input.run?.documentTarget
  if (!target) {
    return undefined
  }
  const document = documents[documentSlotForType[target.docType]]
  if (!document) {
    return undefined
  }
  const zh = locale === 'zh-Hans'
  if (!target.selection) {
    const from = base ?? document
    const heading = base
      ? zh ? `## 底稿：第 ${base.version} 版（当前为第 ${document.version} 版）` : `## Starting from v${base.version} (the current version is v${document.version})`
      : zh ? `## 当前全文（第 ${document.version} 版）` : `## Current document (v${document.version})`
    // A revision is the next version of the same document, not a fresh draft.
    const revising = input.run?.runIntent?.mode === 'revise'
      ? zh ? '这是对这一版的修订，结果是同一份文档的下一版；用户没要求改变的地方保持原样。' : 'This is a revision of this version: the result is the next version of the same document, and what the person did not ask to change stays as it is.'
      : undefined
    return [heading, from.content, ...(revising ? ['', revising] : [])].join('\n')
  }
  const excerpt = document.content.slice(target.selection.start, target.selection.end)
  return [
    zh ? '## 选中的片段' : '## Selected excerpt',
    excerpt,
    '',
    zh
      ? '只重写这一段并只返回重写后的这一段，不要重复文档的其余部分，也不要添加解释。'
      : 'Rewrite only this excerpt and return only the rewritten excerpt. Do not repeat the rest of the document and do not add commentary.',
  ].join('\n')
}

/**
 * Renders every loaded context document as one segment block, in a
 * stable order (master, episode script, storyboard), for chains that
 * write against or refine them.
 */
export const renderContextDocuments = (
  documents: ChainContext['documents'],
  locale: MinaLocale,
): string | undefined => {
  const segments = [
    documentContextText(documents.masterScript, locale, locale === 'zh-Hans'
      ? `## 总剧本（v${documents.masterScript?.version ?? 1}）`
      : `## Master script (v${documents.masterScript?.version ?? 1})`),
    documentContextText(documents.scriptBatch, locale, locale === 'zh-Hans'
      ? `## 当前剧本批次（v${documents.scriptBatch?.version ?? 1}）`
      : `## Current script batch (v${documents.scriptBatch?.version ?? 1})`),
    documentContextText(documents.episodeScript, locale, locale === 'zh-Hans'
      ? `## 本集剧本（v${documents.episodeScript?.version ?? 1}）`
      : `## Episode script (v${documents.episodeScript?.version ?? 1})`),
    documentContextText(documents.storyboard, locale, locale === 'zh-Hans'
      ? `## 当前分镜表（v${documents.storyboard?.version ?? 1}）`
      : `## Current storyboard (v${documents.storyboard?.version ?? 1})`),
  ].filter((segment): segment is string => Boolean(segment))
  return segments.length > 0 ? segments.join('\n\n') : undefined
}

export const buildChainContext = async (
  deps: ChainRuntimeDeps,
  input: GenerateAssistantMessageInput,
  needs: ChainContextNeeds,
): Promise<ChainContext> => {
  const scope = await resolveAssetScope(deps, input)
  const episode = input.thread?.workflowId
    ? await deps.episodesService.findEpisodeByWorkflow(input.accountId, input.thread.workflowId)
    : undefined
  const documents = await loadContextDocuments(deps, input, needs, scope, episode)
  const revisionBase = await loadRevisionBase(deps, input, documents)
  const canvas = (needs.canvasNodes || needs.priorPlan) && input.thread?.workflowId && deps.workflowSnapshotReader
    ? await deps.workflowSnapshotReader
        .snapshotCanvas(input.accountId, input.thread.workflowId)
        .catch((error: unknown) => {
          if (needs.priorPlan || needs.canvasNodes) {
            throw error
          }
          return undefined
        })
    : undefined
  const canvasNodes = canvas?.nodes
  const canvasShotBindings = canvas?.shotBindings ?? {}
  const canvasIdentityKeys = canvasNodes
    ? new Set(canvasNodes.flatMap((node) => {
        const key = nodeIdentityKey(node, canvasShotBindings)
        return key ? [key] : []
      }))
    : undefined
  const priorPlan = await loadPriorPlan(deps, input, needs, canvasNodes, canvasShotBindings)
  // Upload refs are identity (compile-time slot sources), not message
  // content; `needs.attachments` only gates attachment content in the
  // model messages, so refs are always available.
  const uploads = uploadReferences(input.history)
  const projectId = scopeProjectId(scope)
  const storyAssets = needs.storyAssets && scope
    ? await deps.storyAssetsRepository.listAssetSummaries({ accountId: input.accountId, scope })
    : []
  const episodeAssetLinks = needs.storyAssets && episode
    ? await deps.episodeAssetsService.listLinksForEpisode(input.accountId, episode.id)
    : []
  const episodeAssetIds = episodeAssetLinks.map((link) => link.storyAssetId)
  const generationProfile = needs.generationProfile
    ? await deps.generationProfileService.resolve(input.accountId, {
        ...(projectId ? { projectId } : {}),
        ...(input.thread?.workflowId ? { workflowId: input.thread.workflowId } : {}),
      })
    : undefined
  const styleProfile = needs.styleProfile && scope
    ? await deps.styleProfilesRepository.findByScope({ accountId: input.accountId, scope })
    : undefined
  const reference = needs.reference && deps.referenceVideos
    ? await (episode ? deps.referenceVideos.current(input.accountId, episode.id) : projectId ? deps.referenceVideos.currentForProject(input.accountId, projectId) : undefined)
    : undefined
  return {
    ...(canvasIdentityKeys ? { canvasIdentityKeys } : {}),
    ...(canvasNodes ? { canvasNodes, canvasShotBindings } : {}),
    documents,
    ...(revisionBase ? { revisionBase } : {}),
    ...(episode ? { episode } : {}),
    episodeAssetIds,
    episodeUsagesByAssetId: new Map(episodeAssetLinks.map(link => [link.storyAssetId, link.usages ?? []])),
    ...(generationProfile ? { generationProfile } : {}),
    hydrateAssets: (assetIds) => assetIds.length > 0
      ? deps.storyAssetsRepository.hydrateAssets({ accountId: input.accountId, assetIds })
      : Promise.resolve([]),
    ...(scope ? { scope } : {}),
    ...(priorPlan ? { priorPlan } : {}),
    storyAssets,
    ...(styleProfile ? { styleProfile } : {}),
    // A reference reaches every chain as fact once analysed; the layers chosen only say what is followed (design 30 §A3).
    ...(reference?.status === 'ready' && reference.breakdown ? { reference } : {}),
    uploads,
  }
}
