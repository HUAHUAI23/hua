import { taskKnowledgeFacts, withTargetKnowledge } from '../../../core/runtime/knowledge-context'
import { imagePromptFingerprint, reusableImagePrompts } from './prompt-reuse'
import { assetImageSuppliedByPerson, assetReferenceRevision, assetReferencePopulation, assetStyleRevision, assetAnchorRenderKey, assetReferenceRequirements, assetStateDefaultImage, type AssetReferenceRequirement } from '@mina/contracts/modules/story-assets'
import { appendQualityReview } from '../../../core/runtime/quality-review'
import { assetReviewTargets } from '../../../core/runtime/quality-review-snapshots'
import type {
  CompileIssue,
  PlanItem,
} from '@mina/contracts/modules/agent/plan-graph'
import type {
  AssetCurationOperation,
  AssetOperationSummary,
  StoryAsset,
  StoryAssetVariant,
  StoryAssetSummary,
} from '@mina/contracts/modules/story-assets'
import type { ChatAssetChangesPart, ChatRunConfirmationPart } from '@mina/contracts/modules/chat'
import { hasScriptBody } from '@mina/contracts/modules/series/script-source'
import { HttpError } from '../../../../../lib/http/http-error'

import { classifyChatAssistantError } from '../../../../chat/chat-error-classifier'
import { createVideoCapabilityProbe } from '../../../compiler/capability'
import { type PictureSource, assetImagePlanNodeKey, compileAssetImagePlan, currentReferenceImage } from '../../../compiler/compile-asset-image-plan'
import { compileTexts } from '../../../compiler/compile-text'
import { characterSheetLayout } from '../../../compiler/image-frame'
import type { ChainModule, ChainRuntimeDeps } from '../../../core/chain-module'
import { buildChainContext, requireChainScope, requireGenerationProfile, styleContextText } from '../../../core/context/chain-context'
import { referenceAppearanceFor, referenceBriefFor, referenceFramesWanted } from '../../../core/context/reference-brief'
import type { MinaLocale } from '@mina/i18n'
import { ASSET_INDEX_LIMIT, selectAssetContext } from '../../../core/context/select-asset-context'
import { assemblePrompt } from '../../../core/prompting/assemble-prompt'
import { callerContextText } from '../../../core/context/caller-context'
import { mapWithConcurrencySettled } from '../../../core/runtime/concurrency'
import { configuredChainModelMessages, latestUserAttachmentContent, latestUserMessage, latestUserText, runLocale } from '../../../core/runtime/messages'
import { chainRunId, withStep, publishStep } from '../../../core/runtime/step-events'
import { protocolOutputFailure, runProtocolCompletion, type ProtocolCompletionResult } from '../../../core/runtime/protocol-completion'
import { persistPlanResult, type GeneratedPlanItem } from '../../shared/plan-result'
import { normalizeExtraction, type NormalizedExtraction } from './delta'
import { episodeUsagesFromExtraction } from './episode-usages'
import { episodeAssetStateIds } from '@mina/contracts/modules/series/episode-asset'
import { imagePromptFanOutLimit } from './image-prompt-concurrency'
import { imageVariant } from './image-prompt-rules'
import { extractionPrompts, imagePromptPrompts } from './prompt'
import { parseAssetImagePlan, type AssetImagePlan } from './schema'
import { createExtractionSession } from './extraction-session'
import { findAssetReferenceCanvasNode, selectAssetImageTargets } from './target-selection'
import { assertCurrentRetry, mergeRevisionPlan, prepareImagePlanRetry } from './retry-plan'
import { blockMissingPlanDependencies } from './plan-dependencies'
import { assertAssetWriteIntent } from '../shared/asset-routing'
import { assetRefsInIntent, scopeAssetOperations } from '../shared/operation-scope'
import {
  assetMergeConfirmationPart,
  confirmedAssetMergeOperations,
  splitAssetMergeOperations,
} from '../shared/merge-confirmation'

/** The reference's cast for extraction, led by what it is for: appearance, never the list of assets to make. */
const referenceCastBrief = (reference: Parameters<typeof referenceBriefFor>[0] | undefined, locale: MinaLocale): string => {
  const brief = reference ? referenceBriefFor(reference, locale) : ''
  if (!brief) return ''
  return `${locale === 'zh-Hans'
    ? '参考片的出场只作外观依据：本片需要哪些资产，由本片的文案和分镜决定；同一主体的不同外观是同一资产的状态。'
    : 'The reference\'s cast is evidence of appearance only: which assets this video needs is decided by its script and storyboard, and one subject\'s looks are states of one asset.'}\n${brief}`
}

const chainKey = 'assets.extract' as const

const definition: ChainModule['definition'] = {
  contextNeeds: {
    attachments: true,
    canvasNodes: true,
    // The episode script is the default extraction source when the
    // message itself is a short instruction rather than pasted text.
    documents: { episodeScript: true, storyboard: true },
    generationProfile: true,
    // A second extraction is almost always a correction of the first
    // ("the castle came out generic"), so the run reads this chain's
    // own earlier turns. Other stages' turns are filtered out.
    history: true,
    storyAssets: true,
    styleProfile: true,
    reference: true,
  },
  descriptionMessageKey: 'agent_chain_assets_extract_description',
  family: 'assets',
  key: chainKey,
  resultKind: 'plan',
  titleMessageKey: 'agent_chain_assets_extract_title',
}

const normalizeIdentity = (value: string): string => value.normalize('NFKC').trim().toLocaleLowerCase()

export const extractionCurationOperations = (
  delta: NormalizedExtraction,
  existingAssets: Array<Pick<StoryAssetSummary, 'aliases' | 'name' | 'refKey'> & Partial<Pick<StoryAssetSummary, 'variantSummaries'>>>,
): AssetCurationOperation[] => [
  ...delta.newEntities.map((entity): AssetCurationOperation => ({
    op: 'create_asset',
    aliases: entity.aliases,
    assetType: entity.assetType,
    name: entity.name,
    description: entity.description,
    ...(entity.baseProductionContext ? { baseProductionContext: entity.baseProductionContext } : {}),
    ...(entity.attributes ? { attributes: Object.fromEntries(Object.entries(entity.attributes).map(([key, value]) => [key, typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : JSON.stringify(value) ?? 'null'])) } : {}),
  })),
  ...delta.updates.map((update): AssetCurationOperation => ({
    op: 'update_description',
    assetRef: update.refKey,
    description: update.description,
  })),
  ...delta.newStateChanges.map((change): AssetCurationOperation => ({
    op: 'create_variant',
    assetRef: change.refKey,
    stateKey: change.stateKey,
    title: change.title,
    description: change.description,
    ...(change.productionContext ? { productionContext: change.productionContext } : {}),
    ...(change.inheritsFrom ? { inheritsFrom: change.inheritsFrom } : {}),
  })),
  ...delta.updatedStateChanges.flatMap((change): AssetCurationOperation[] => {
    const variant = existingAssets.find(asset => asset.refKey === change.refKey)?.variantSummaries?.find(variant => variant.stateKey === change.stateKey)
    return variant ? [{ op: 'update_variant', variantRef: variant.refKey, description: change.description,
      ...(change.productionContext ? { productionContext: change.productionContext } : {}) }] : []
  }),
  ...delta.identityLinks.map((link): AssetCurationOperation => {
    const source = existingAssets.find((asset) =>
      asset.refKey !== link.existingRefKey &&
      [asset.name, ...asset.aliases].some((identity) => normalizeIdentity(identity) === normalizeIdentity(link.alias)))
    return source
      ? {
          op: 'merge_asset',
          reason: link.reason,
          sourceRefKey: source.refKey,
          targetRefKey: link.existingRefKey,
        }
      : {
          op: 'link_identity',
          alias: link.alias,
          existingRefKey: link.existingRefKey,
          reason: link.reason,
        }
  }),
]

export const assetDescriptor = (
  asset: StoryAsset,
  variant: StoryAssetVariant,
  continuity?: { inheritedTitle: string },
  reference?: AssetReferenceRequirement,
  layoutLine?: string,
): string => [
  `Asset type: ${asset.assetType}`,
  `Name: ${asset.name}`,
  asset.aliases.length > 0 ? `Aliases: ${asset.aliases.join(', ')}` : undefined,
  `Ref key: ${asset.refKey}`,
  `Shared identity description: ${asset.description ?? ''}`,
  `Target variant: ${variant.title} (@${variant.refKey}, state=${variant.stateKey}, default=${String(variant.isDefault)})`,
  variant.description ? `State appearance: ${variant.description}` : undefined,
  `Source evidence: ${JSON.stringify(variant.productionContext?.evidence ?? [])}`,
  reference ? `Required image (return only its prompt): ${JSON.stringify(reference)}` : undefined,
  layoutLine ? `Main reference layout, fixed by the image frame (write the prompt for exactly this layout): ${layoutLine}` : undefined,
  'This call implements this one registered reference. Other states and views in the context are continuity information, not extra renders to return.',
  `Population policy for this image: ${JSON.stringify(assetReferencePopulation(asset, variant, reference) ?? { mode: 'unknown' })}. Unknown is not proof of an empty scene. Preserve established background people; do not invent crowd activities.`,
  asset.assetType === 'scene' ? 'Default to a clean location plate. When the person requests a character in this picture, depict them using their identity reference, overriding conflicting older descriptions or empty-scene exclusions.' : undefined,
  variant.inheritsFromVariantId ? `Inherits from variant id: ${variant.inheritsFromVariantId}` : undefined,
  // The compiler attaches an existing or planned image. Preserve what has not
  // changed without freezing appearance, population or camera position across states/views.
  continuity
    ? `Continuity: the image of "${continuity.inheritedTitle}" will be attached as the image-to-image input. Describe how to transform it into the specified state/view. Preserve the same identity and unaffected visual/spatial facts, while implementing explicit changes to age, hair, clothing, condition, population or viewpoint. Do not carry over details that the target replaces. You have text metadata here, not a pixel inspection of that image.`
    : undefined,
  Object.keys(asset.attributes).length > 0
    ? `Attributes: ${Object.entries(asset.attributes).map(([key, value]) => `${key}=${String(value)}`).join(', ')}`
    : undefined,
].filter(Boolean).join('\n')

const failedAssetImagePlanItem = (
  asset: StoryAsset,
  variant: StoryAssetVariant,
  issue: CompileIssue,
  reference?: AssetReferenceRequirement,
  revision?: string,
): PlanItem => ({
  edges: [],
  identity: { kind: 'asset_variant', variantId: variant.id,
    ...(reference && reference.renderKey !== assetAnchorRenderKey(asset.assetType) ? { renderKey: reference.renderKey } : {}),
    ...(revision ? { revision } : {}) },
  key: `asset-${asset.refKey}-${variant.stateKey}${reference ? `-${reference.renderKey}` : ''}`,
  nodes: [],
  report: {
    adjustments: [],
    blockedRefs: [],
    issues: [issue],
  },
  status: 'failed',
  title: `${asset.name} · ${variant.title}`,
})

/** The named subjects the places' states and views say are present (population.subjects). */
export const presentSubjects = (assets: ReadonlyArray<{ variants: ReadonlyArray<{ productionContext?: {
  population?: { subjects?: ReadonlyArray<{ assetRef: string }> | undefined } | undefined
  references?: ReadonlyArray<{ population?: { subjects?: ReadonlyArray<{ assetRef: string }> | undefined } | undefined }> | undefined
} | undefined }> }>): string[] => [...new Set(assets.flatMap(asset => asset.variants.flatMap(variant => [
  ...(variant.productionContext?.population?.subjects ?? []),
  ...(variant.productionContext?.references ?? []).flatMap(reference => reference.population?.subjects ?? []),
].map(subject => subject.assetRef))))]

/**
 * Identities and states a request asked to be made that the library does not hold: what a run that
 * only plans images leaves undone, in words the agent can act on.
 */
export const requestedButMissing = (
  requirements: ReadonlyArray<{ kind: string; title: string; assetRef?: string | undefined; stateKey?: string | undefined }>,
  assets: ReadonlyArray<{ refKey: string; variants: ReadonlyArray<{ stateKey: string }> }>,
): string[] => requirements.flatMap(requirement => {
  if (requirement.kind === 'identity' && !requirement.assetRef) return [`not made here: the new identity "${requirement.title}" (this run only planned images for what exists; creating it is an asset revision)`]
  if (requirement.kind !== 'state' || !requirement.assetRef || !requirement.stateKey) return []
  const asset = assets.find(entry => entry.refKey === requirement.assetRef)
  if (!asset || asset.variants.some(variant => variant.stateKey === requirement.stateKey)) return []
  return [`not made here: the new state "${requirement.stateKey}" of ${requirement.assetRef} (this run only planned images for what exists; creating it is an asset revision)`]
})

export const assetExtractChain: ChainModule = {
  definition,
  prompts: extractionPrompts,
  createExecutor: (deps: ChainRuntimeDeps) => async (input) => {
    assertAssetWriteIntent(input)
    const context = await buildChainContext(deps, input, definition.contextNeeds)
    const scope = requireChainScope(context, chainKey)
    const locale = runLocale(input)
    const texts = compileTexts(locale)
    const userText = latestUserText(input.history)
    const sourceText = input.assetIntent?.source === 'episode_script'
      ? context.documents.episodeScript?.content ?? '' : userText
    const confirmedMerges = confirmedAssetMergeOperations(input.run?.runIntent)
    if (confirmedMerges) {
      const confirmedOutcome = await withStep(input, 'extract.merge_confirmed', 'apply', { chainKey }, () =>
        deps.storyAssetsService.applyCurationOperations({
          accountId: input.accountId,
          operations: confirmedMerges,
          ...(context.episode ? { originEpisodeId: context.episode.id } : {}),
          scope,
          uploads: [],
          userId: input.userId,
        }))
      const changes: ChatAssetChangesPart = {
        applied: confirmedOutcome.applied,
        ...(confirmedOutcome.refRewrites.length > 0 ? { refRewrites: confirmedOutcome.refRewrites } : {}),
        rejected: confirmedOutcome.rejected,
        type: 'asset_changes',
      }
      return {
        parts: [
          changes,
          {
            text: texts.curationSummary({
              applied: confirmedOutcome.applied.length,
              rejected: confirmedOutcome.rejected.length,
            }),
            type: 'text',
          },
        ],
        status: 'sent',
      }
    }
    const modules = await deps.promptModulesService.listActiveModules(input.accountId, chainKey, locale)
    const fillGapTargetRefs = new Set(input.run?.runIntent?.mode === 'fill_gaps'
      ? input.run.runIntent.targetIds.map((refKey) => refKey.trim().toLowerCase())
      : [])
    const attachmentContent = fillGapTargetRefs.size ? [] : await latestUserAttachmentContent(deps, input)
    if (!fillGapTargetRefs.size && !attachmentContent.length
      && !hasScriptBody(sourceText, [context.documents.episodeScript?.title ?? '', context.episode?.title ?? ''])) {
      throw new HttpError(422, 'ASSET_SOURCE_BODY_MISSING', {
        fallbackMessage: 'This episode has no screenplay body to extract from. Check the split draft and restore the body before extracting assets.',
      })
    }
    let delta: NormalizedExtraction = {
      existingStateBindings: [],
      identityLinks: [],
      mentions: [],
      newEntities: [],
      newStateChanges: [],
      updatedStateChanges: [],
      stateChanges: [],
      unresolved: [],
      updates: [],
    }
    let outcome: {
      applied: AssetOperationSummary[]
      refRewrites: Array<{ fromRefKey: string; toRefKey: string }>
      rejected: AssetOperationSummary[]
    } = {
      applied: [],
      refRewrites: [],
      rejected: [],
    }
    let mergeConfirmation: ChatRunConfirmationPart | undefined
    // A fill-gaps request already carries stable variant refs chosen by
    // the asset library. It must not spend an extraction call or depend
    // on the model mentioning/touching those assets again.
    if (fillGapTargetRefs.size === 0) {
      const historyMessages = await configuredChainModelMessages(deps, input, {
        chainKey,
        defaultHistoryEnabled: definition.contextNeeds.history,
        excludeLatestUser: true,
        includeAttachments: false,
        scopeToChain: true,
      })
      const extractionSystem = assemblePrompt({
        locale,
        modules: modules.items,
        prompts: extractionPrompts,
      })
      const assetContext = selectAssetContext({
        assets: context.storyAssets,
        // Which state this episode is on, and which states came from
        // elsewhere: that is what separates "this episode reuses the
        // recorded look" from "this episode needs a state of its own".
        episode: {
          ...(context.episode ? { currentEpisodeId: context.episode.id } : {}),
          usagesByAssetId: context.episodeUsagesByAssetId,
        },
        focusText: sourceText,
        limit: ASSET_INDEX_LIMIT,
        locale,
        mode: 'identity',
        uploads: context.uploads,
      })
      // When the script is the source, the message itself is the user's
      // instruction for this pass ("skip background extras", "the castle
      // came out generic") and would otherwise be dropped entirely.
      const instructionText = `User request (operation and scope):\n${userText}\nResolved requirements:\n${JSON.stringify(input.assetIntent)}`
      const extractionUserText = [
        assetContext.text,
        styleContextText(context.styleProfile, locale),
        referenceCastBrief(context.reference, locale),
        instructionText,
        `Source text:\n${sourceText}`,
        context.documents.storyboard?.content.trim()
          ? `Existing episode storyboard (downstream reference needs; preserve script facts, do not invent additional shots):\n${context.documents.storyboard.content}`
          : 'No existing episode storyboard is available. Infer only reference needs supported by the supplied script; do not invent future shots to justify extra images.',
      ].filter(Boolean).join('\n\n')
      const extractionSession = createExtractionSession(context.storyAssets)
      const extraction = await runProtocolCompletion(deps, {
        data: { chainKey },
        input,
        stepId: 'extract',
      }, {
        buildRepairPrompt: (raw, errors) => [
          extractionUserText,
          extractionSession.repairContext() ?? `Invalid output:\n${raw}`,
          `Parser errors:\n${errors.map((error) => `- ${error}`).join('\n')}`,
          'Return corrected assets only, in the JSON extraction envelope. Accepted assets must remain unchanged. No commentary.',
        ].join('\n\n'),
        content: [{ type: 'text' as const, text: extractionUserText }, ...attachmentContent],
        historyMessages,
        parse: extractionSession.parse,
        system: extractionSystem,
      }).catch(async error => {
        // A failed local repair must not discard independent, already validated facts.
        await input.control?.assertActive()
        const value = extractionSession.salvage()
        if (!value) throw error
        return { value, errors: [], raw: '' }
      })
      const extracted = extraction.value ?? extractionSession.salvage()
      if (!extracted) {
        throw protocolOutputFailure(extraction, 'The model did not return a valid entity extraction.',
          { chainKey, runId: chainRunId(input) })
      }
      delta = normalizeExtraction(extracted, context.storyAssets)
      const evidence = { excerpt: sourceText.slice(0, 8_000),
        ...(latestUserMessage(input.history)?.id ? { messageId: latestUserMessage(input.history)!.id } : {}),
        ...(input.assetIntent?.source === 'episode_script' && context.documents.episodeScript ? { documentId: context.documents.episodeScript.id, documentVersion: context.documents.episodeScript.version } : {}) }
      if (evidence.excerpt.trim()) {
        for (const entity of delta.newEntities) entity.baseProductionContext = { ...entity.baseProductionContext, evidence: [evidence] }
        for (const change of [...delta.newStateChanges, ...delta.updatedStateChanges]) change.productionContext = { ...change.productionContext, evidence: [evidence] }
      }
      publishStep(input, 'assets.requirements.reconcile', 'compile', 'complete', { data: { chainKey,
        requirements: JSON.stringify(input.assetIntent?.requirements ?? []), unresolved: JSON.stringify(delta.unresolved),
        states: JSON.stringify(delta.stateChanges.map(change => ({ refKey: change.refKey, stateKey: change.stateKey, action: change.action ?? 'inferred' }))),
        references: JSON.stringify(delta.referenceRequests ?? []) } })
      const allowedRefs = assetRefsInIntent(input.assetIntent, context.storyAssets)
      if (allowedRefs) {
        delta.mentions = delta.mentions.filter(ref => allowedRefs.has(ref))
        delta.identityLinks = delta.identityLinks.filter(link => allowedRefs.has(link.existingRefKey))
      }
      const scoped = scopeAssetOperations(extractionCurationOperations(delta, context.storyAssets), input.assetIntent, context.storyAssets)
      const operations = scoped.allowed
      const splitOperations = splitAssetMergeOperations(operations, context.storyAssets)
      mergeConfirmation = splitOperations.proposals.length > 0
        ? assetMergeConfirmationPart({ chainKey, locale, proposals: splitOperations.proposals })
        : undefined
      outcome = await withStep(input, 'extract.apply', 'apply', { chainKey }, async () =>
        splitOperations.safeOperations.length > 0
          ? deps.storyAssetsService.applyCurationOperations({
              accountId: input.accountId,
              operations: splitOperations.safeOperations,
              ...(context.episode ? { originEpisodeId: context.episode.id } : {}),
              scope,
              uploads: [],
              userId: input.userId,
            })
          : { applied: [], refRewrites: [], rejected: [] })
      outcome.rejected.push(...scoped.rejected.map(operation => ({ op: operation.op, status: 'rejected' as const,
        reason: 'Operation exceeds the explicitly requested asset scope.' })))
      // The request also said an attachment IS an identity's or state's look: keep that picture on
      // it even though the main result is extraction. A target that cannot be resolved is reported.
      const depicted = (input.assetIntent?.requirements ?? []).filter(item => item.uploads?.length && (item.kind === 'identity' || item.kind === 'state'))
      if (depicted.length && context.uploads.length) {
        const library = await deps.storyAssetsRepository.listAssets({ accountId: input.accountId, scope })
        const created = new Set(outcome.applied.flatMap(item => item.op === 'create_asset' && item.assetRef ? [item.assetRef] : []))
        const binds = depicted.flatMap((item): AssetCurationOperation[] => {
          const asset = item.assetRef
            ? library.find(candidate => candidate.refKey === item.assetRef || candidate.variants.some(variant => variant.refKey === item.assetRef))
            : library.find(candidate => created.has(candidate.refKey) && candidate.name === item.title.trim())
              ?? library.find(candidate => created.has(candidate.refKey) && (item.title.includes(candidate.name) || item.evidence.includes(candidate.name)))
          if (!asset) {
            delta.unresolved.push(`Attachment ${item.uploads!.join(', ')} for ${item.title} was not bound: its asset could not be identified.`)
            return []
          }
          const stateKey = item.stateKey && asset.variants.some(variant => variant.stateKey === item.stateKey) ? item.stateKey : undefined
          return item.uploads!.map(upload => ({ op: 'bind_image' as const, assetRef: asset.refKey, upload, ...(stateKey ? { stateKey } : {}) }))
        })
        if (binds.length) {
          const bound = await withStep(input, 'extract.bind_uploads', 'apply', { chainKey, count: binds.length }, () =>
            deps.storyAssetsService.applyCurationOperations({ accountId: input.accountId, operations: binds,
              ...(context.episode ? { originEpisodeId: context.episode.id } : {}), scope, userId: input.userId,
              uploads: context.uploads.map(upload => ({ kind: upload.kind, mediaObjectId: upload.mediaObjectId })) }))
          outcome.applied.push(...bound.applied)
          outcome.rejected.push(...bound.rejected)
        }
      }
    }

    // New assets receive their full reference set. Existing assets that
    // were updated receive a single image-to-image reference node using
    // their current primary image for continuity.
    const assets = await deps.storyAssetsRepository.listAssets({ accountId: input.accountId, scope })
    const assetsByRefKey = new Map(assets.map((asset) => [asset.refKey, asset]))
    const createdRefs = new Set(outcome.applied.flatMap(summary => summary.op === 'create_asset' && summary.assetRef ? [summary.assetRef] : []))
    const temporaryNames = new Map(delta.newEntities.flatMap(entity => entity.tempRef ? [[entity.tempRef, entity.name] as const] : []))
    const resolveCreatedRef = (ref: string) => assets.find(asset => asset.name === (temporaryNames.get(ref) ?? ref) && createdRefs.has(asset.refKey))?.refKey ?? ref
    const allowedRefs = assetRefsInIntent(input.assetIntent, context.storyAssets)
    const inScope = (ref: string) => !allowedRefs || allowedRefs.has(ref) || createdRefs.has(ref)
    const resolvePopulation = (population: import('@mina/contracts/modules/story-assets').ScenePopulation | undefined) => population && ({ ...population,
      ...(population.subjects ? { subjects: population.subjects.map(subject => ({ ...subject, assetRef: resolveCreatedRef(subject.assetRef) })) } : {}) })
    const resolveProductionContext = (metadata: NonNullable<StoryAssetVariant['productionContext']>) => ({ ...metadata,
      ...(metadata.population ? { population: resolvePopulation(metadata.population) } : {}),
      ...(metadata.references ? { references: metadata.references.map(reference => ({ ...reference,
        ...(reference.population ? { population: resolvePopulation(reference.population) } : {}) })) } : {}),
    })
    for (const asset of [...assets].filter(asset => inScope(asset.refKey) && outcome.applied.some(item => item.assetRef === asset.refKey))) {
      for (const variant of asset.variants) {
        const metadata = variant.productionContext
        if (!metadata) continue
        const resolved = resolveProductionContext(metadata)
        if (JSON.stringify(resolved) === JSON.stringify(metadata)) continue
        await input.control?.assertActive()
        const updated = await deps.storyAssetsService.updateVariant(input.accountId, variant.id, { productionContext: resolved })
        assets[assets.findIndex(item => item.id === updated.id)] = updated
        assetsByRefKey.set(updated.refKey, updated)
      }
    }
    delta.stateChanges = delta.stateChanges.map(change => ({ ...change, refKey: resolveCreatedRef(change.refKey) })).filter(change => inScope(change.refKey))
    delta.newStateChanges = delta.newStateChanges.map(change => ({ ...change, refKey: resolveCreatedRef(change.refKey) })).filter(change => inScope(change.refKey))
    delta.usages = delta.usages?.map(usage => ({ ...usage, refKey: resolveCreatedRef(usage.refKey) })).filter(usage => inScope(usage.refKey))
    delta.referenceRequests = delta.referenceRequests?.map(request => ({ ...request, refKey: resolveCreatedRef(request.refKey) })).filter(request => inScope(request.refKey))
    // Creation already installs base. Populate that actual first look instead of losing its
    // description or forcing the model to create a second, equivalent state and image.
    for (const change of delta.stateChanges.filter(change => createdRefs.has(change.refKey) && change.stateKey === 'base')) {
      const asset = assetsByRefKey.get(change.refKey)
      const variant = asset?.variants.find(item => item.stateKey === 'base')
      if (!asset || !variant) continue
      await input.control?.assertActive()
      const updated = await deps.storyAssetsService.updateVariant(input.accountId, variant.id, {
        title: change.title, description: change.description,
        ...(change.productionContext ? { productionContext: resolveProductionContext(change.productionContext) } : {}),
      })
      assets[assets.findIndex(item => item.id === asset.id)] = updated
      assetsByRefKey.set(updated.refKey, updated)
    }
    // Explicit view requests survive even when a fill-gaps action skips entity extraction.
    const referenceRequests = [...(delta.referenceRequests ?? []), ...(input.assetIntent?.requirements ?? []).flatMap(request => {
      if (request.kind !== 'reference' || !request.assetRef || !request.renderKey || !request.description.trim()) return []
      const asset = assetsByRefKey.get(request.assetRef)
      const variant = request.stateKey ? asset?.variants.find(variant => variant.stateKey === request.stateKey) : asset?.variants.find(variant => variant.id === episodeAssetStateIds(asset, context.episodeUsagesByAssetId.get(asset.id))[0])
      return asset && variant ? [{ refKey: asset.refKey, stateKey: variant.stateKey, renderKey: request.renderKey,
        title: request.title, description: request.description, ...(request.evidence ? { evidence: { excerpt: request.evidence } } : {}) }] : []
    })]
    for (const request of referenceRequests) {
      if (!inScope(request.refKey)) continue
      const asset = assetsByRefKey.get(request.refKey)
      const variant = asset?.variants.find(variant => variant.stateKey === request.stateKey)
      if (!asset || !variant) {
        delta.unresolved.push(`Reference ${request.title}: target state ${request.refKey}/${request.stateKey} is not registered.`)
        continue
      }
      const { refKey: _ref, stateKey: _state, ...reference } = request
      if ('population' in reference && reference.population) reference.population = resolvePopulation(reference.population)!
      await input.control?.assertActive()
      const updated = await deps.storyAssetsService.updateVariant(input.accountId, variant.id, {
        productionContext: { references: [reference] },
      })
      assets[assets.findIndex(item => item.id === updated.id)] = updated
      assetsByRefKey.set(updated.refKey, updated)
      outcome.applied.push({ op: 'update_variant', assetRef: updated.refKey, variantRef: variant.refKey, status: 'applied' })
    }

    // Episode usage membership: everything this run created, updated,
    // or merely mentioned counts as used by the episode — that is what
    // makes a character from episode 1 show up in episode 2's default
    // asset view the moment its script mentions them.
    const usedRefKeys = new Set<string>([
      ...outcome.applied.flatMap((summary) => (summary.assetRef ? [summary.assetRef] : [])),
      // A named character a place of this episode holds is used by the episode, listed or not.
      ...presentSubjects(assets.filter(asset => outcome.applied.some(item => item.assetRef === asset.refKey)))
        .filter(ref => assetsByRefKey.has(ref)),
      ...delta.identityLinks.map((link) => link.existingRefKey),
      ...delta.stateChanges.map((change) => change.refKey),
      ...(delta.usages ?? []).map(usage => usage.refKey),
      ...delta.mentions,
    ])
    for (const asset of assets) {
      if (asset.variants.some((variant) => fillGapTargetRefs.has(variant.refKey))) {
        usedRefKeys.add(asset.refKey)
      }
    }
    let episodeUsagesByAssetId = context.episodeUsagesByAssetId
    if (context.episode && fillGapTargetRefs.size === 0) {
      const usedAssetIds = [...usedRefKeys]
        .map((refKey) => assetsByRefKey.get(refKey)?.id)
        .filter((id): id is string => Boolean(id))
      await withStep(input, 'extract.episode_links', 'apply', { chainKey, count: usedAssetIds.length }, () =>
        deps.episodeAssetsService.recordExtractedLinks(input.accountId, context.episode!.id, usedAssetIds))
      for (const asset of assets.filter(asset => usedRefKeys.has(asset.refKey))) {
        const usages = episodeUsagesFromExtraction({
          asset,
          existing: context.episodeUsagesByAssetId.get(asset.id) ?? [],
          usages: (delta.usages ?? []).filter(usage => usage.refKey === asset.refKey).map(({ refKey: _ref, ...usage }) => usage),
          stateKeys: delta.stateChanges.filter(change => change.refKey === asset.refKey).map(change => change.stateKey),
        })
        if (usages.length) await deps.episodeAssetsService.recordUsages(input.accountId, context.episode.id, asset.id, usages)
      }
      const refreshedLinks = await deps.episodeAssetsService.listLinksForEpisode(input.accountId, context.episode.id)
      episodeUsagesByAssetId = new Map(refreshedLinks.map(link => [link.storyAssetId, link.usages ?? []]))
    }
    const touchedVariantRefs = new Set([
      ...fillGapTargetRefs,
      ...outcome.applied.flatMap((summary) => summary.variantRef ? [summary.variantRef] : []),
    ])
    for (const change of delta.stateChanges) {
      const variant = assetsByRefKey.get(change.refKey)?.variants.find((item) => item.stateKey === change.stateKey)
      if (variant) touchedVariantRefs.add(variant.refKey)
    }
    const touchedAssetRefs = new Set(outcome.applied.flatMap((summary) =>
      summary.op === 'create_asset' && summary.assetRef ? [summary.assetRef] : []))
    const selectedTargets = selectAssetImageTargets({
      assets,
      canvasIdentityKeys: context.canvasIdentityKeys,
      styleRevision: assetStyleRevision(context.styleProfile?.image),
      ...(context.canvasNodes ? { canvasNodes: context.canvasNodes } : {}),
      requestedRenderKeys: new Map(assets.flatMap(asset => asset.variants.flatMap(variant => {
        const keys = (input.assetIntent?.requirements ?? []).filter(req => req.kind === 'reference' && req.assetRef === asset.refKey && (!req.stateKey || req.stateKey === variant.stateKey)).flatMap(req => req.renderKey ? [req.renderKey] : [])
        // A separate request made in this call is actionable. Merely having a
        // registered picture on the state must not enqueue it again.
        if (!keys.length) for (const request of delta.referenceRequests ?? []) {
          if (request.refKey === asset.refKey && request.stateKey === variant.stateKey
            && request.renderKey !== assetAnchorRenderKey(asset.assetType)) keys.push(request.renderKey)
        }
        return keys.length ? [[variant.id, keys] as const] : []
      }))),
      ...(input.assetIntent?.operation === 'remake' ? { remakeRevision: chainRunId(input) } : {}),
      onDecision: decision => publishStep(input, `assets.target.${decision.variantRef}.${decision.renderKey}`, 'compile', 'complete', { data: { chainKey, ...decision } }),
      episodeUsagesByAssetId,
      touchedAssetRefs,
      touchedVariantRefs,
      usedAssetRefs: usedRefKeys,
    })

    const retryPlanId = input.run?.runIntent?.mode === 'fill_gaps' ? input.run.runIntent.retryPlanId : undefined
    const workflowId = input.thread?.workflowId
    const prior = input.run?.runIntent?.mode === 'fill_gaps' ? input.run.runIntent.priorImagePlanId : undefined
    const namedPlan = retryPlanId ?? prior
    const direct = selectedTargets.filter(t => t.reason !== 'missing_inheritance_reference')
    const imagePurpose = namedPlan
      ? (await deps.agentPlansService.getPlan(input.accountId, namedPlan)).planGraph?.imagePurpose ?? 'batch'
      : input.assetIntent?.operation === 'remake' ? 'edit'
      : direct.length && direct.every(t => t.reference.renderKey !== assetAnchorRenderKey(t.asset.assetType)) ? 'supplement' : 'batch'
    const latestImagePlan = () => workflowId
      ? deps.agentPlansService.findLatestPlan({ accountId: input.accountId, chainKey, workflowId, imagePurpose }) : undefined
    const retry = retryPlanId ? prepareImagePlanRetry(await latestImagePlan(), {
      accountId: input.accountId, planId: retryPlanId, workflowId: workflowId ?? '',
      ...(scope.type === 'project' ? { projectId: scope.id } : {}), styleRevision: assetStyleRevision(context.styleProfile?.image),
    }, assets, selectedTargets) : undefined
    const targets = retry?.targets ?? selectedTargets

    // Filling gaps only plans images for what exists: an identity or state the request asked to be made
    // and that still does not exist is said back, so a run that made nothing of it never reads as done.
    const notMade = fillGapTargetRefs.size ? requestedButMissing(input.assetIntent?.requirements ?? [], assets) : []
    const unresolved = [...delta.unresolved, ...notMade]
    const assetChangesPart: ChatAssetChangesPart = {
      applied: outcome.applied,
      ...(outcome.refRewrites.length > 0 ? { refRewrites: outcome.refRewrites } : {}),
      rejected: outcome.rejected,
      ...(unresolved.length > 0 ? { unresolved } : {}),
      type: 'asset_changes',
    }
    const summaryText = texts.extractSummary({
      created: outcome.applied.filter((item) => item.op === 'create_asset').length,
      planned: 0,
      rejected: outcome.rejected.length,
      updated: outcome.applied.filter((item) => item.op === 'update_description').length,
    })
    const reviewResult = (result: Parameters<typeof appendQualityReview>[2]) => fillGapTargetRefs.size
      ? Promise.resolve(result)
      : appendQualityReview(deps, input, result, {
        subject: 'assets', scope: input.assetIntent?.scope === 'selected' ? 'selection' : 'full',
        targets: assetReviewTargets(context.episode
          ? assets.filter(asset => usedRefKeys.has(asset.refKey) || context.episodeAssetIds.includes(asset.id)) : assets)
          .filter(target => target.id === 'missing-assets' || inScope(target.id)),
        references: [
          { id: 'script', label: 'Extraction source', text: input.assetIntent?.source === 'attachments' ? '' : sourceText },
          ...(context.documents.storyboard ? [{ id: 'storyboard', label: 'Current storyboard reference', text: context.documents.storyboard.content }] : []),
          ...attachmentContent.flatMap((part, index) => part.type === 'text'
            ? [{ id: `attachment:${index}`, label: 'Attachment text', text: part.text }] : []),
        ],
      })
    if (targets.length === 0 || input.assetIntent?.planImages === false) {
      return reviewResult({
        parts: [
          assetChangesPart,
          ...(mergeConfirmation ? [mergeConfirmation] : []),
          { text: summaryText, type: 'text' },
        ],
        status: 'sent',
      })
    }

    const generationProfile = requireGenerationProfile(context)
    const capability = createVideoCapabilityProbe(deps.modelRegistry, generationProfile)
    const imagePromptSystem = assemblePrompt({
      locale,
      modules: modules.items,
      prompts: imagePromptPrompts,
    })

    const sessionWords = callerContextText(input)
    // The reference's own stills of what each state shows, cut once for the whole run (docs/design/agent-plaza/34 §5.3).
    const frameOffers = new Map(context.reference && deps.referenceVideos && capability.maxImageInputs > 0
      ? targets.map(target => [`${target.variant.id}:${target.reference.renderKey}`, referenceFramesWanted(context.reference, target.asset, target.variant, locale)] as const) : [])
    const offeredShots = [...new Set([...frameOffers.values()].flat().map(offer => offer.shot))]
    const referenceFrames = offeredShots.length && context.reference && deps.referenceVideos
      ? new Map((await deps.referenceVideos.framesFor(input.accountId, context.reference.id, offeredShots, input.control?.signal).catch(() => {
        input.control?.signal?.throwIfAborted()
        return []
      })).map(frame => [frame.shot, frame.mediaObjectId]))
      : new Map<number, string>()
    const imagePromptConcurrency = imagePromptFanOutLimit(targets.length)
    const imageStyleText = styleContextText(context.styleProfile, locale, 'image')
    // Explicit new attempts, dynamic knowledge and plans with no model identity
    // never reuse a prior completion. The original request and all image ids are part of the key.
    const modelConfig = deps.modelFactory.configurationHash?.()
    const reusable = modelConfig && !retry && !deps.knowledgeContext && deps.knowledgeBinding?.decision !== 'enabled'
      && input.assetIntent?.operation !== 'remake'
    const previous = reusable ? await latestImagePlan()?.catch(() => undefined) : undefined
    const readPrompt = reusableImagePrompts(previous, input.accountId, workflowId)
    // Resolve model-selected keys only against this task's images and the project library.
    // Dependent pictures keep a plan edge until an approved character image exists.
    const attachmentIds = new Set(latestUserMessage(input.history)?.parts.flatMap(part =>
      part.type === 'image' || part.type === 'file' && part.mimeType?.startsWith('image/') ? [part.mediaObjectId] : []) ?? [])
    const uploaded = context.uploads.filter(pic => attachmentIds.has(pic.mediaObjectId))
    // Share reads across concurrent prompts. The extraction already saw the photographs.
    // A sub-call gets only the files assigned to it, or the full list if routing is unknown.
    const uploadContents = new Map<string, ReturnType<typeof deps.attachmentReader.labeledImagesToUserContent>>()
    const uploadContent = (pic: typeof uploaded[number]) => {
      let read = uploadContents.get(pic.mediaObjectId)
      if (!read) {
        read = deps.attachmentReader.labeledImagesToUserContent(input.accountId, [{ label: pic.refKey, mediaObjectId: pic.mediaObjectId }], locale)
        uploadContents.set(pic.mediaObjectId, read)
      }
      return read
    }
    const characters = new Map<string, PictureSource>()
    for (const character of assets.filter(a => a.assetType === 'character')) {
      for (const state of character.variants) {
        const key = assetAnchorRenderKey(character.assetType)
        const picture = currentReferenceImage(character, state, key)
        const label = character.name + ' · ' + state.title
        // A portrait being remade in this batch supersedes its old appearance for dependent scenes.
        if (targets.some(t => t.variant.id === state.id && t.reference.renderKey === key))
          characters.set(state.refKey, { label, source: { type: 'plan_node_output', nodeKey: assetImagePlanNodeKey(character, state, key) } })
        else if (picture) characters.set(state.refKey, { label, source: { type: 'media_object', mediaObjectId: picture.mediaObjectId } })
      }
    }
    const generatedSettled = await mapWithConcurrencySettled(targets, imagePromptConcurrency, async ({ asset, variant, reference, revision, reason }, index): Promise<GeneratedPlanItem> => {
      // A derived state renders from the state it inherits: either that
      // state's existing image (episode 1's look), or the node planned
      // for it earlier in this same run when it has none yet.
      const inheritedVariant = reference.renderKey !== assetAnchorRenderKey(asset.assetType) ? variant : variant.isDefault
        ? undefined
        : asset.variants.find((item) => item.id === variant.inheritsFromVariantId)
          ?? asset.variants.find((item) => item.isDefault)
      const inheritedHasImage = Boolean(inheritedVariant && assetStateDefaultImage(asset, inheritedVariant))
      // The person's own main image of the inherited state is what a derived state starts from; a
      // redraw of that anchor in this run only takes its place when the person asked for the redo.
      const inheritedSupplied = Boolean(inheritedVariant) && input.assetIntent?.operation !== 'remake' &&
        asset.images.some(image => image.variantId === inheritedVariant!.id && image.isPrimary && assetImageSuppliedByPerson(image))
      const inheritedSourceNodeKey = inheritedVariant && !inheritedSupplied &&
        selectedTargets.some((target) => target.variant.id === inheritedVariant.id && target.reference.renderKey === assetAnchorRenderKey(asset.assetType))
        ? assetImagePlanNodeKey(asset, inheritedVariant, assetAnchorRenderKey(asset.assetType))
        : undefined
      const inheritedCanvasNode = inheritedVariant && !inheritedHasImage && !inheritedSourceNodeKey
        ? findAssetReferenceCanvasNode(asset, inheritedVariant, assetReferenceRequirements(asset, inheritedVariant)[0]!, context.canvasNodes) : undefined
      // A character's main reference is a sheet whose layout the image frame decides.
      const layout = asset.assetType === 'character' && reference.renderKey === assetAnchorRenderKey(asset.assetType)
        ? characterSheetLayout(capability.imageFrameRatio) : undefined
      const layoutLine = layout ? texts.characterSheetLayout(layout) : undefined
      const descriptor = assetDescriptor(
        asset,
        variant,
        inheritedVariant && (inheritedHasImage || inheritedSourceNodeKey || inheritedCanvasNode)
          ? { inheritedTitle: inheritedVariant.title }
          : undefined,
        reference,
        layoutLine,
      )
      const stepData = {
        chainKey,
        concurrency: imagePromptConcurrency,
        index: index + 1,
        total: targets.length,
      }
      let completion: ProtocolCompletionResult<AssetImagePlan>
      // A remake that keeps the picture edits the state's current image; any other remake draws
      // anew from text. An image model given the old picture as input carries its face, body and
      // shapes into the new one whatever the prompt says it is for, so a redo never receives it.
      const oldImage = currentReferenceImage(asset, variant, reference.renderKey)
      const revising = Boolean(oldImage && reason === 'explicit_remake')
      const editBase = revising && input.assetIntent?.basis === 'current_image' ? oldImage : undefined
      if (editBase && !capability.maxImageInputs) return {
        generatedText: '', sourceText: descriptor,
        item: failedAssetImagePlanItem(asset, variant, { code: 'image_inputs_unsupported', severity: 'error',
          message: 'Editing a picture requires a model that supports image inputs.', params: {} }, reference, revision),
      }
      const editLine = editBase
        ? 'EDIT: image 1 is the base. Write the prompt as an edit of that image: state exactly what changes FIRST, then describe only the unchanged features to preserve. Never put a requested change among the preserved features.'
        : revising ? 'REDO: the old image is not a base. Only specifically selected inputs will be used. Describe the new appearance completely from the current description.' : undefined
      // Stills the writer may take as input images; a state that inherits from a picture planned in this
      // run takes that picture alone, since only files can be listed beside it.
      const offers = editBase || inheritedSourceNodeKey || inheritedCanvasNode ? []
        : (frameOffers.get(`${variant.id}:${reference.renderKey}`) ?? []).filter(offer => referenceFrames.has(offer.shot))
      const needsSourceImage = reference.renderKey !== assetAnchorRenderKey(asset.assetType) || !variant.isDefault
      const sourceImage = offers.length && needsSourceImage && inheritedVariant ? currentReferenceImage(asset, inheritedVariant, assetAnchorRenderKey(asset.assetType)) : undefined
      const framesLine = offers.length ? [
        'Reference stills follow the text, each labelled with its shot (source: the reference video). Any of them can be an input image of this picture: list their shot numbers in referenceShots, in the order they become the input images. A picture made from an input image shows what is in that image; one made from text alone shows the text\'s retelling. Listing none omits these stills.',
        sourceImage ? `The state's source image (${asset.name}) is always input image 1; the stills you list follow it as image 2, image 3….` : 'The stills you list become image 1, image 2… in that order.',
      ].join(' ') : undefined
      const pictureOptions = new Map<string, PictureSource>()
      const routing = delta.stateChanges.find(change => change.refKey === asset.refKey && change.stateKey === variant.stateKey)?.pictureRefs
      const knownRouting = routing && routing.every(ref => uploaded.some(pic => pic.refKey === ref))
      const attachmentsForPrompt = uploaded.filter(pic => pic.mediaObjectId !== editBase?.mediaObjectId &&
        (!knownRouting || routing.includes(pic.refKey)))
      for (const pic of attachmentsForPrompt) pictureOptions.set(pic.refKey, { label: pic.label ?? pic.refKey, source: { type: 'media_object', mediaObjectId: pic.mediaObjectId } })
      if (asset.assetType !== 'character') for (const [ref, picture] of characters) pictureOptions.set(ref, picture)
      const inputNote = pictureOptions.size ? [
        'Available imageInputs (ref, label): ' + JSON.stringify([...pictureOptions].map(([key, pic]) => [key, pic.label])),
        'Choose by the person’s intent. A likeness, style, garment or pose can be a reference without being the base. Omit unrelated examples. Use the approved character state for a requested depiction, not for people merely mentioned.',
        'Selected pictures follow the existing edit or continuity source and any selected stills. Name them in this order in the prompt. Total image capacity: ' + capability.maxImageInputs,
      ].join('\n') : undefined
      const promptContext = [imageStyleText, inputNote,
        revising ? `Description used for the current image:\n${oldImage?.profile?.description ?? (editBase ? 'Not recorded; use the supplied current image as evidence, do not invent an old description.' : 'Not recorded; do not invent an old description.')}` : undefined,
        `Current description:\n${descriptor}`,
        // Everything the person said and the brief, with their sources, beside this call's words: a fact
        // the description lost on a rewrite is still here (docs/design/agent-plaza/34 §5.7).
        sessionWords ? `${sessionWords}\n\nThis call:\n${latestUserText(input.history)}` : `User's exact words:\n${latestUserText(input.history)}`,
        referenceAppearanceFor(context.reference, asset, locale), editLine, framesLine].filter(Boolean).join('\n\n')
      const fingerprint = reusable ? imagePromptFingerprint({
        accountId: input.accountId, userId: input.userId, threadId: input.thread?.id, workflowId,
        variant: variant.id, view: reference.renderKey, source: assetReferenceRevision(asset, variant, reference.renderKey),
        style: assetStyleRevision(context.styleProfile?.image), system: imagePromptSystem, context: promptContext,
        model: [modelConfig, deps.modelFactory.providerName(), input.thread?.model, deps.reasoningEffort],
        profile: generationProfile.imageDefaults, credential: [deps.credentialBinding?.source, deps.credentialBinding?.versionId],
        media: [[...pictureOptions], editBase?.mediaObjectId, sourceImage?.mediaObjectId, inheritedCanvasNode?.id, inheritedSourceNodeKey,
          inheritedHasImage, inheritedSupplied, inheritedVariant?.id, inheritedVariant &&
            currentReferenceImage(asset, inheritedVariant, assetAnchorRenderKey(asset.assetType))?.mediaObjectId,
          offers.map(offer => [offer.shot, offer.label, referenceFrames.get(offer.shot)])],
      }) : undefined
      const cached = fingerprint ? readPrompt(fingerprint) : undefined
      if (cached) {
        completion = cached
        publishStep(input, `asset.${index + 1}.prompt`, 'llm', 'complete', { data: { ...stepData, reused: true } })
      } else {
        try {
          const imageDeps = await withTargetKnowledge(deps, input, taskKnowledgeFacts(input, { stage: 'image_prompt', targetKey: `asset:${asset.id}:${variant.id}:${reference.renderKey}`, sourceText: descriptor, chainKey, modelId: generationProfile.imageDefaults.model, actorIds: asset.assetType === 'character' ? [asset.id] : [], referenceAvailable: inheritedHasImage, assetBindings: [{ assetId: asset.id, referenceId: asset.refKey }] }), imagePromptSystem + promptContext)
          completion = await runProtocolCompletion(imageDeps, {
            data: stepData,
            input,
            stepId: `asset.${index + 1}.prompt`,
          }, {
            buildRepairPrompt: (raw, errors) => [
              promptContext,
              `Invalid output:\n${raw}`,
              `Parser errors:\n${errors.map((error) => `- ${error}`).join('\n')}`,
              'Rewrite the invalid output so it is exactly the JSON image plan required by the output protocol. No commentary.',
            ].join('\n\n'),
            // The prompt is written as an edit of a picture the writer can see, not of its description.
            content: [{ type: 'text' as const, text: promptContext }, ...(editBase ? await deps.attachmentReader.labeledImagesToUserContent(input.accountId,
              [{ label: `Image 1: ${asset.name}, base to edit`, mediaObjectId: editBase.mediaObjectId }], locale) : []),
              ...(await Promise.all(attachmentsForPrompt.map(uploadContent))).flat(),
              ...(offers.length ? await deps.attachmentReader.labeledImagesToUserContent(input.accountId, [
                ...(sourceImage ? [{ label: `Image 1: ${asset.name}, the state's source image`, mediaObjectId: sourceImage.mediaObjectId }] : []),
                ...offers.map(offer => ({ label: `Reference still ${offer.label}`, mediaObjectId: referenceFrames.get(offer.shot)! })),
              ], locale) : [])],
            parse: parseAssetImagePlan,
            system: imagePromptSystem,
          })
        } catch (error) {
          input.control?.signal?.throwIfAborted()
          const failure = classifyChatAssistantError(error)
          return {
            generatedText: '',
            item: failedAssetImagePlanItem(asset, variant, {
              code: 'image_plan_generation_failed',
              message: failure.message.slice(0, 1_000),
              params: { ...failure.params, errorCode: failure.code, messageKey: failure.messageKey },
              severity: 'error',
            }, reference, revision),
            sourceText: descriptor,
          }
        }
      }
      if (!completion.value) {
        return {
          generatedText: completion.raw,
          item: failedAssetImagePlanItem(asset, variant, {
            code: 'image_plan_parse_failed',
            message: completion.errors.join('; '),
            params: {},
            severity: 'error',
          }, reference, revision),
          sourceText: descriptor,
        }
      }
      const imageInputs = completion.value.imageInputs ?? []
      const refs = imageInputs.map(item => item.ref)
      const unknown = refs.filter(ref => !pictureOptions.has(ref))
      if (unknown.length || new Set(refs).size !== refs.length) return {
        generatedText: completion.raw, sourceText: descriptor,
        item: failedAssetImagePlanItem(asset, variant, { code: 'invalid_image_input', severity: 'error',
          message: unknown.length ? 'Unknown picture: ' + unknown.join(', ') : 'Choose each picture only once.', params: {} }, reference, revision),
      }
      const chosenFrames = completion.value.referenceShots ?? []
      if (new Set(chosenFrames).size !== chosenFrames.length || chosenFrames.some(shot =>
        !offers.some(offer => offer.shot === shot) || !referenceFrames.has(shot))) return {
        generatedText: completion.raw, sourceText: descriptor,
        item: failedAssetImagePlanItem(asset, variant, { code: 'invalid_reference_frame', severity: 'error',
          message: 'Choose each reference frame once and only from the frames offered for this picture.', params: {} }, reference, revision),
      }
      const frameInputs = chosenFrames.length ? [
        ...(sourceImage ? [{ mediaObjectId: sourceImage.mediaObjectId, label: asset.name, role: 'continuity' as const }] : []),
        ...chosenFrames.map(shot => ({ mediaObjectId: referenceFrames.get(shot)!, label: `reference R${shot}` })),
      ] : undefined
      const variants = [imageVariant(reference.renderKey, completion.value, layout)]
      const item = compileAssetImagePlan({
        ...(layoutLine ? { layoutLine } : {}),
        reference,
        ...(revision ? { revision } : {}),
        force: revising || input.assetIntent?.operation === 'remake',
        ...(inheritedCanvasNode ? { inheritedCanvasNodeId: inheritedCanvasNode.id } : {}),
        asset,
        capability,
        ...(inheritedSourceNodeKey ? { inheritedSourceNodeKey } : {}),
        request: {
          operation: editBase ? 'edit' : reason === 'explicit_remake' ? 'regenerate' : 'create',
          resultPolicy: reference.renderKey === assetAnchorRenderKey(asset.assetType) ? 'primary' : 'additional',
          previousImage: assetStateDefaultImage(asset, variant)?.refKey ?? null,
          ...(editBase ? { sourceImage: editBase.refKey } : {}),
        },
        ...(editBase ? { editBase } : {}),
        ...(frameInputs ? { inputs: frameInputs } : {}),
        selectedPictures: imageInputs.map(({ ref, role, note }) => {
          const picture = pictureOptions.get(ref)!
          return { source: picture.source, role, label: (picture.label + ' · ' + note).slice(0, 300) }
        }),
        ...(context.styleProfile?.image ? { imageStyle: context.styleProfile.image } : {}),
        locale,
        targetVariant: variant,
        variants,
      })
      if (fingerprint) item.compilationFingerprint = fingerprint
      // Why this image is planned travels with it (docs/design/agent-plaza/35 §C4).
      if (reason) item.report.adjustments.push({ code: 'image_planned', params: { reason, state: variant.refKey, view: reference.renderKey } })
      return { generatedText: completion.raw, item, sourceText: descriptor }
    }, input.control?.signal)
    // Fan-out is per asset state. Preserve every result, including failures,
    // so one provider/parser fault cannot cancel later targets or make an
    // arbitrary position in the batch look like a missing asset.
    const generatedCandidates = generatedSettled.map((result, index): GeneratedPlanItem => {
      if (result.ok) return result.value
      const target = targets[index]!
      const failure = classifyChatAssistantError(result.error)
      return {
        generatedText: '',
        item: failedAssetImagePlanItem(target.asset, target.variant, {
          code: 'image_plan_generation_failed',
          message: failure.message.slice(0, 1_000),
          params: { ...failure.params, errorCode: failure.code, messageKey: failure.messageKey },
          severity: 'error',
        }, target.reference, target.revision),
        sourceText: assetDescriptor(target.asset, target.variant, undefined, target.reference),
      }
    })
    const combined = retry ? retry.merge(generatedCandidates) : prior ? mergeRevisionPlan(await latestImagePlan(), {
      accountId: input.accountId, workflowId: workflowId ?? '', planId: prior, styleRevision: assetStyleRevision(context.styleProfile?.image),
      ...(scope.type === 'project' ? { projectId: scope.id } : {}),
    }, assets, generatedCandidates) : generatedCandidates
    const generated = blockMissingPlanDependencies(combined)
    if (retry && retryPlanId) assertCurrentRetry(await latestImagePlan(), retryPlanId, retry.updatedAt)
    // Sequential per-state recipe merges avoid concurrent views overwriting each other's forms.
    const completed = new Map(generated.map(entry => [entry.item.key, entry]))
    for (const [index, candidate] of generatedCandidates.entries()) {
      const entry = completed.get(candidate.item.key)!
      const target = targets[index]
      if (!target || entry.item.status === 'failed') continue
      for (const node of entry.item.nodes) {
        if (node.nodeType !== 'image_generation' || !node.assetBinding?.profile?.renderKey) continue
        await input.control?.assertActive()
        // The current/parent picture is resolved again on each remake. Keep explicitly selected files.
        const referenceMediaObjectIds = [...new Set(node.mediaSlots.flatMap(slot =>
          slot.source.type === 'media_object' && slot.role !== 'continuity'
            && slot.key !== 'slot-image-edit-base' && slot.key !== 'slot-image-existing-asset' ? [slot.source.mediaObjectId] : []))]
        await deps.storyAssetsService.updateProductionRecipe(input.accountId, target.asset.id, {
          imageProfile: node.assetBinding.profile, taskDraft: node.taskDraft, referenceMediaObjectIds,
        }, target.variant.id, node.assetBinding.profile.renderKey)
      }
    }
    const plannedNodeCount = generated.reduce((count, entry) => count + (entry.item.status === 'failed' ? 0 : entry.item.nodes.length), 0)
    const finalSummaryText = texts.extractSummary({
      created: outcome.applied.filter((item) => item.op === 'create_asset').length,
      failed: generated.filter(entry => entry.item.status === 'failed').length,
      planned: plannedNodeCount,
      rejected: outcome.rejected.length,
      updated: outcome.applied.filter((item) => item.op === 'update_description').length,
    })

    const planResult = await persistPlanResult(deps, {
      chainKey, imagePurpose,
      generated,
      input,
      sourceText: retry?.sourceText ?? sourceText,
    })
    return reviewResult({
      ...planResult,
      parts: [
        assetChangesPart,
        ...(mergeConfirmation ? [mergeConfirmation] : []),
        ...planResult.parts,
        { text: finalSummaryText, type: 'text' },
      ],
    })
  },
}
