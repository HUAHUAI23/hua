import type { GenerateAssistantMessageInput } from '../../../../chat/assistant-responder'
import type { MinaLocale } from '@mina/i18n'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import { extractReferences } from '@mina/contracts/modules/agent/reference'
import { appendQualityReview, type QualityReviewSnapshot } from '../../../core/runtime/quality-review'
import { reviewShotText } from '../../../core/runtime/quality-review-snapshots'
import { createHash } from 'node:crypto'
import { boundShotVideoNode } from '@mina/contracts/modules/canvas/shot-bindings'
import { continuationFirstFrameOnly, createVideoCapabilityProbe } from '../../../compiler/capability'
import { compileShot, shotCompilationProfile } from '../../../compiler/compile-shot'
import { compileTexts } from '../../../compiler/compile-text'
import { stateSubstitutionWarnings, type ShotSource } from '../../../compiler/shot-fidelity'
import { shotTimingErrors } from '../../../compiler/shot-timing'
import type { PlanItem } from '@mina/contracts/modules/agent/plan-graph'
import type { ShotRef } from '@mina/contracts/modules/series/episode'
import { assetStyleRevision, type StoryAsset } from '@mina/contracts/modules/story-assets'
import { planItemIdentityKey } from '@mina/contracts/modules/agent/plan-graph'

import type { ChainExecutor, ChainModule, ChainRuntimeDeps, WorkflowCanvasView } from '../../../core/chain-module'
import type { StoryDocument } from '@mina/contracts/modules/series/story-document'
import { storyboardAuxiliaryBindings, storyboardNodeFingerprint } from '@mina/contracts/modules/series/storyboard-video-sync'
import { ClassifiedChatAssistantError, toClassification } from '../../../../chat/chat-error-classifier'
import { storyboardImageMessages, storyboardRequestImages } from '../../shared/storyboard-images'
import { referenceShotText } from '../../../core/context/reference-brief'
import { referenceFollowDigest, referenceShotsOf } from '@mina/contracts/modules/reference-video'
import {
  buildChainContext,
  episodeScopedAssets,
  requireGenerationProfile,
  styleContextText,
} from '../../../core/context/chain-context'
import { buildNeighborWindow } from '../../../core/context/neighbor-window'
import { videoGenerationContextText } from '../../../core/context/video-generation-context'
import {
  renderAssetManifest,
  selectAssetContext,
  selectShotAssetContexts,
} from '../../../core/context/select-asset-context'
import { referenceBudgetText } from '../../../core/context/reference-budget'
import { recallAssetsSemantically, shouldRunSemanticRecall } from '../../../core/context/semantic-asset-recall'
import { assembleSystemForChain } from '../../../core/prompting/assemble-prompt'
import { storyboardToVideoPrompts as prompts } from './prompt'
import { mapWithConcurrency } from '../../../core/runtime/concurrency'
import { failureScope } from '../../../core/runtime/failure-scope'
import { configuredChainModelMessages, latestUserText, runLocale } from '../../../core/runtime/messages'
import { publishStep } from '../../../core/runtime/step-events'
import { checkpointPlan, persistPlanResult, type GeneratedPlanItem } from '../../shared/plan-result'
import { PLAN_ITEM_PENDING } from '../../../core/runtime/plan-checkpoint'
import {
  failedPlanItem,
  generateShotProduction,
  mergeStoryboardDuration,
  parseShotProductionWithRepair,
  parseStoryboardWithRepair,
  shotProductionParser,
} from '../shared/shot-generation'
import { storyboardFanOutLimit } from './storyboard-concurrency'
import { continuationKeyframeFact, continuationShotText } from '@mina/contracts/modules/series/shot-continuity-facts'

/**
 * The script and the whole storyboard as context for every shot (docs/design/agent-plaza/34 §6.3
 * P1.2): what happens across the film and where each shot sits in it. The shot's own block is what
 * is compiled; these say what surrounds it.
 */
export const wholeStoryContextText = (script: string | undefined, storyboard: string | undefined, locale: MinaLocale): string => {
  const zh = locale === 'zh-Hans'
  return [
    script?.trim() ? `${zh ? '## 文案（上下文：这部片里发生了什么）' : '## Script (context: what happens in this film)'}\n${script.trim()}` : '',
    storyboard?.trim() ? `${zh ? '## 全部分镜（上下文：本镜所在的整体；要编译的是后面给出的本镜）' : '## The whole storyboard (context: what this shot sits in; the shot to compile is given after)'}\n${storyboard.trim()}` : '',
  ].filter(Boolean).join('\n\n')
}

const chainKey = 'production.storyboard_to_video' as const

/** How long the other shots wait for the first one to start answering before they go anyway. */
const WARM_UP_MAX_MS = 30_000

/**
 * Opens when the first shot's model call shows output (text, reasoning or a tool call), finishes,
 * fails, or WARM_UP_MAX_MS passes. The returned input reports those steps as before.
 */
const warmUpGate = (input: GenerateAssistantMessageInput) => {
  let open!: () => void
  const opened = new Promise<void>(resolve => { open = resolve })
  const timer = setTimeout(() => open(), WARM_UP_MAX_MS)
  void opened.then(() => clearTimeout(timer))
  const publish = input.publishStep
  return {
    opened,
    open: () => open(),
    input: { ...input, publishStep: (step: Parameters<NonNullable<GenerateAssistantMessageInput['publishStep']>>[0]) => {
      const state = step.data?.modelState
      if (/^item\.\d+\.(generate|repair)$/.test(step.stepId) && (step.status === 'complete' || step.status === 'failed'
        || (step.status === 'delta' && (state === 'text' || state === 'reasoning' || state === 'tool')))) open()
      publish?.(step)
    } },
  }
}

const priorItemText = (item: { compiledPrompt: string; generatedText: string; handEdited: boolean }, locale: 'en' | 'zh-Hans'): string => [
  locale === 'zh-Hans' ? '## 上一轮同镜结果' : '## Previous result for this shot',
  `${locale === 'zh-Hans' ? '原始信封' : 'Original envelope'}:\n${item.generatedText}`,
  `${locale === 'zh-Hans' ? '实际编译提示词' : 'Compiled prompt'}:\n${item.compiledPrompt}`,
  item.handEdited
    ? (locale === 'zh-Hans' ? '此镜曾被手改；本次用户已指定修订，以当前内容为基础落实要求。' : 'This shot was hand-edited. The user requested this revision; build on the current content.')
    : undefined,
].filter(Boolean).join('\n\n')

const shotInstructionText = (userText: string, locale: 'en' | 'zh-Hans'): string =>
  [
    locale === 'zh-Hans' ? '## 本次生成的要求' : '## Instruction for this pass',
    userText,
  ].join('\n')

/**
 * Stamp the stable shot identity onto the compiled item. Landing the item
 * binds its video node (and group) to this shot in the canvas bindings,
 * which is what the workbench shot table joins on.
 */
const withShotRef = (item: PlanItem, shotRef: ShotRef): PlanItem => ({
  ...item,
  identity: { kind: 'shot', ...shotRef },
})

const definition: ChainModule['definition'] = {
  contextNeeds: {
    attachments: true,
    // Production executes the confirmed storyboard. The script (what happens) and the whole
    // storyboard are read beside it as context (docs/design/agent-plaza/34 §6.3 P1.2).
    documents: { episodeScript: true, storyboard: true },
    generationProfile: true,
    // Scoped to this chain's own turns below, so a re-run reads what
    // the user said about the last batch of shots and nothing else.
    history: true,
    priorPlan: true,
    storyAssets: true,
    styleProfile: true,
    reference: true,
  },
  descriptionMessageKey: 'agent_chain_production_storyboard_to_video_description',
  family: 'production',
  key: chainKey,
  resultKind: 'plan',
  titleMessageKey: 'agent_chain_production_storyboard_to_video_title',
}

export const createStoryboardVideoExecutor = (deps: ChainRuntimeDeps, documentOverride?: StoryDocument, initialCanvas?: WorkflowCanvasView, historyChainKey: ChainKey = chainKey): ChainExecutor => async (input, _onDelta) => {
    const context = await buildChainContext(deps, input, definition.contextNeeds)
    const savedPlan = input.run ? await deps.agentPlansService.findPlanByAssistantRun(input.accountId, input.run.id) : undefined
    if (initialCanvas) { context.canvasNodes = initialCanvas.nodes; context.canvasShotBindings = initialCanvas.shotBindings }
    // Chat grids guide interpretation; they are not automatically video media inputs.
    const imageIds = new Set(storyboardRequestImages(input).map(image => image.mediaObjectId))
    const visualRevision = Boolean(documentOverride || input.run?.runIntent?.mode === 'revise')
    if (visualRevision) context.uploads = context.uploads.filter(upload => !imageIds.has(upload.mediaObjectId))
    if (documentOverride) context.documents.storyboard = documentOverride
    const locale = runLocale(input)
    const userText = latestUserText(input.history)
    const storyboardDocument = context.documents.storyboard
    // A message that carries the protocol (or when no document exists)
    // is the source; a bare instruction runs the episode's storyboard
    // document — the workbench "generate shot videos" button sends
    // exactly that.
    const sourceText = !documentOverride && (!storyboardDocument || (!input.run?.documentTarget && userText.includes('#shot')))
      ? userText
      : storyboardDocument!.content
    const historyMessages = await configuredChainModelMessages(deps, input, {
      chainKey: historyChainKey,
      defaultHistoryEnabled: definition.contextNeeds.history,
      excludeLatestUser: true,
      includeAttachments: false,
      scopeToChain: true,
    })
    historyMessages.push(...await storyboardImageMessages(deps, input, visualRevision))
    const visualContextText = [
      styleContextText(context.styleProfile, locale, 'video'),
      context.generationProfile
        ? videoGenerationContextText(context.generationProfile.videoDefaults, locale)
        : undefined,
    ].filter(Boolean).join('\n\n')
    publishStep(input, 'storyboard.parse', 'compile', 'start', { data: { chainKey } })
    const parsedStoryboard = await parseStoryboardWithRepair(deps, {
      chainKey,
      runContextText: visualContextText,
      historyMessages,
      input,
      sourceText,
    })
    if (!parsedStoryboard.value) {
      publishStep(input, 'storyboard.parse', 'compile', 'failed', { data: { chainKey } })
      return persistPlanResult(deps, {
        chainKey,
        generated: [
          failedPlanItem(input, { body: sourceText, index: 1 }, '', parsedStoryboard.errors.join('; ')),
        ],
        input,
        sourceText,
      })
    }
    let storyboardShots = parsedStoryboard.value
    const allStoryboardShots = storyboardShots
    publishStep(input, 'storyboard.parse', 'compile', 'complete', { data: { chainKey, count: storyboardShots.length } })


    if (input.run?.runIntent?.mode === 'fill_gaps') {
      const targets = new Set(input.run.runIntent.targetIds)
      storyboardShots = storyboardShots.filter((shot) => shot.shotId && (
        targets.has(shot.shotId) ||
        (storyboardDocument && targets.has(planItemIdentityKey({
          documentId: storyboardDocument.id,
          kind: 'shot',
          shotId: shot.shotId,
        })))
      ))
      if (storyboardShots.length === 0) {
        return {
          parts: [{
            text: locale === 'zh-Hans' ? '没有找到要补齐或重写的镜头。' : 'No matching shots were found to fill or rewrite.',
            type: 'text',
          }],
          status: 'sent',
        }
      }
    }

    const generationProfile = shotCompilationProfile(requireGenerationProfile(context), Boolean(input.run?.budgetDelegation))
    // Shot continuity (docs/design/agent-plaza/36): while it is off, a continuation line is not compiled.
    const continuityOn = generationProfile.shotContinuity !== false
    const system = await assembleSystemForChain(deps, input, chainKey, prompts)
    const texts = compileTexts(locale)

    const capability = createVideoCapabilityProbe(deps.modelRegistry, generationProfile)
    const budgetText = referenceBudgetText(capability, locale)
    // A model that reads image 1 only as the first frame: the body cannot move a continuation's opening.
    const firstFrameOnly = continuationFirstFrameOnly(capability)
    // Byte-identical for every shot of this run, so it is built once and
    // sent as the shared prefix rather than folded into each shot's own
    // message: same words, one place, and a cacheable prefix.
    const runContextText = [
      visualContextText,
      budgetText,
      wholeStoryContextText(context.documents.episodeScript?.content, storyboardDocument?.content ?? sourceText, locale),
      sourceText === userText || !userText
        ? undefined
        : shotInstructionText(userText, locale),
    ].filter(Boolean).join('\n\n')
    const contextSettings = await deps.contextSettingsService.resolve(input.accountId, locale)
    const assetContextLimit = contextSettings.defaults.assetContextLimit
    const shotTexts = allStoryboardShots.map((entry) => entry.body)
    const runText = shotTexts.join('\n\n')
    // Whatever the storyboard names is compiled with, recorded for the episode or not.
    const scopedAssets = episodeScopedAssets(context, runText)
    // Semantic recall only earns its call when the library exceeds the
    // budget and literal matching has not already filled it; otherwise
    // the deterministic ladder decides everything and recall would be
    // paying for nothing. A failed pass is not fatal — it leaves the
    // ladder exactly as it was.
    const deterministicPool = selectAssetContext({
      assets: scopedAssets,
      focusText: runText,
      limit: scopedAssets.length,
      locale,
      mode: 'index',
    })
    const semanticRefKeys = shouldRunSemanticRecall({
      assetCount: scopedAssets.length,
      deterministicPoolSize: deterministicPool.matchedCount,
      limit: assetContextLimit,
    })
      ? await recallAssetsSemantically(deps, {
          assets: scopedAssets,
          input,
          locale,
          runText,
        }).catch(() => [])
      : []
    const allAssetContexts = selectShotAssetContexts({
      assets: scopedAssets,
      limit: assetContextLimit,
      locale,
      semanticRefKeys,
      shotTexts,
      uploads: context.uploads,
    })
    const assetContexts = storyboardShots.map(shot => allAssetContexts[allStoryboardShots.indexOf(shot)]!)
    // One hydration for the run: the union of every shot's selection is
    // bounded by shots x limit, so it stays small however large the
    // scope is.
    const sourceRefs = new Set(extractReferences(runText).map(reference => reference.refKey))
    const explicitlyReferencedAssetIds = scopedAssets
      .filter(asset => [asset.refKey, ...asset.variantRefKeys, ...asset.imageRefKeys, ...asset.voiceRefKeys].some(ref => sourceRefs.has(ref)))
      .map(asset => asset.id)
    const hydrated = await context.hydrateAssets([
      ...new Set([...assetContexts.flatMap((entry) => entry.assets.map((asset) => asset.id)), ...explicitlyReferencedAssetIds]),
    ])
    const hydratedById = new Map(hydrated.map((asset) => [asset.id, asset]))
    const shotAssets = assetContexts.map((entry) =>
      entry.assets.map((asset) => hydratedById.get(asset.id)).filter((asset): asset is StoryAsset => Boolean(asset)))

    const fanOutLimit = storyboardFanOutLimit(storyboardShots.length)
    const fallbackNodeByRefKey = new Map<string, string>()
    // Failures that stayed with their own shot, kept so a run in which nothing
    // survived can still report the provider's failure rather than a list of shots.
    const shotErrors: unknown[] = []
    const compileOne = async (shot: typeof storyboardShots[number], index: number): Promise<GeneratedPlanItem> => {
      const selectedAssets = shotAssets[index] ?? []
      const originalIndex = allStoryboardShots.indexOf(shot)
      const existing = storyboardDocument && shot.shotId
        ? boundShotVideoNode(context.canvasNodes ?? [], context.canvasShotBindings ?? {}, { documentId: storyboardDocument.id, shotId: shot.shotId })
        : undefined
      const task = existing?.data.nodeType === 'video_generation' ? existing.data.config.task : undefined
      const shotProfile = task ? { ...generationProfile, videoDefaults: {
        ...generationProfile.videoDefaults, providerName: task.provider, model: task.model, params: task.params,
        aspectRatio: typeof (task.params.ratio ?? task.params.aspectRatio) === 'string' ? String(task.params.ratio ?? task.params.aspectRatio) : generationProfile.videoDefaults.aspectRatio,
        resolution: typeof task.params.resolution === 'string' ? task.params.resolution : generationProfile.videoDefaults.resolution,
        defaultDurationSeconds: typeof task.params.durationSeconds === 'number' && task.params.durationSeconds > 0 ? task.params.durationSeconds : generationProfile.videoDefaults.defaultDurationSeconds,
      } } : generationProfile
      // The reference shots this shot follows: their camera as text, and (when the person allowed it
      // and the video model takes reference videos) a clip of them the prompt may bind.
      const followed = context.reference ? referenceShotsOf(shot.body) : []
      const clip = followed.length && context.reference?.allowMediaReference && context.reference.focus.includes('camera') && deps.referenceVideos
        && createVideoCapabilityProbe(deps.modelRegistry, shotProfile).maxVideos > 0
        ? await deps.referenceVideos.clipFor(input.accountId, context.reference.id, followed, input.control?.signal).catch(() => undefined) : undefined
      const clipUpload = clip ? { kind: 'video' as const, label: `reference ${followed.length > 1 ? `R${followed[0]}-R${followed[followed.length - 1]}` : `R${followed[0]}`}`,
        mediaObjectId: clip.mediaObjectId, refKey: `upload_ref-r${followed[0]}-r${followed[followed.length - 1]}` } : undefined
      const shotUploads = clipUpload ? [...context.uploads, clipUpload] : context.uploads
      const referenceText = context.reference ? referenceShotText(context.reference, followed, locale, clipUpload?.refKey) : ''
      const baseRunContext = referenceText ? [runContextText, referenceText].join('\n\n') : runContextText
      const shotRunContext = task ? [baseRunContext, 'Use this shot\'s existing model and settings:',
        videoGenerationContextText(shotProfile.videoDefaults, locale),
        referenceBudgetText(createVideoCapabilityProbe(deps.modelRegistry, shotProfile), locale)].join('\n\n') : baseRunContext
      const source: ShotSource = {
        assets: scopedAssets,
        episodeUsagesByAssetId: context.episodeUsagesByAssetId,
        videoModel: shotProfile.videoDefaults.model,
        defaultDurationSeconds: shotProfile.videoDefaults.defaultDurationSeconds,
        locale,
        neighbors: allStoryboardShots.filter((_, candidate) => Math.abs(candidate - originalIndex) === 1),
        shot,
        uploadRefKeys: (shotUploads ?? []).map(upload => upload.refKey),
      }
      const failShot = (raw: string, errors: string[], repairAttempts = 0, unanswered = false,
        cause?: { code: string; messageKey: string }): GeneratedPlanItem => {
        const failed = failedPlanItem(input, shot, raw, errors.join('; ').slice(0, 1_000), unanswered)
        if (cause) failed.item.report.issues[0]!.code = cause.code
        failed.item.report.issues[0]!.params = { shot: shot.index, repairAttempts, ...(cause ? { messageKey: cause.messageKey } : {}) }
        if (storyboardDocument && shot.shotId) {
          failed.item = withShotRef(failed.item, { documentId: storyboardDocument.id, shotId: shot.shotId })
        }
        return failed
      }
      const timingErrors = shotTimingErrors(shot, shotProfile.videoDefaults.model, locale, shotProfile.videoDefaults.defaultDurationSeconds)
      if (timingErrors.length) {
        publishStep(input, `item.${shot.index}.timing`, 'compile', 'failed', {
          data: { chainKey, validationErrorCount: timingErrors.length, validationPaths: 'shot.duration' },
        })
        return failShot('', timingErrors)
      }
      // Only what is specific to this shot: everything the run shares
      // already arrived in the prefix.
      const assetManifestText = renderAssetManifest(selectedAssets, locale, context.uploads, {
        episodeUsagesByAssetId: context.episodeUsagesByAssetId,
        styleRevision: assetStyleRevision(context.styleProfile?.image),
        shotEvidence: assetContexts[index]?.evidence,
      })
      const previous = continuityOn && shot.continues ? allStoryboardShots.find(entry => entry.shotId === shot.continues!.shotId) : undefined
      const previousLabel = previous ? (locale === 'zh-Hans' ? `第${previous.index}镜` : `shot ${previous.index}`) : ''
      const continuationText = previous ? [
        continuationShotText(locale, { previousLabel, previousShotId: previous.shotId!, basis: shot.continues!.basis, ...(firstFrameOnly ? { firstFrameOnly } : {}) }),
        continuationKeyframeFact(locale),
      ].join('\n') : undefined
      const identityKey = storyboardDocument && shot.shotId
        ? planItemIdentityKey({ documentId: storyboardDocument.id, kind: 'shot', shotId: shot.shotId })
        : undefined
      const prior = identityKey ? context.priorPlan?.byIdentity.get(identityKey) : undefined
      const neighborWindow = [
        buildNeighborWindow(allStoryboardShots, originalIndex),
        ...allStoryboardShots.filter((_, candidate) => Math.abs(candidate - originalIndex) === 1).flatMap(neighbor => {
          const prompt = storyboardDocument && neighbor.shotId ? context.priorPlan?.byIdentity.get(planItemIdentityKey({ kind: 'shot', documentId: storyboardDocument.id, shotId: neighbor.shotId }))?.compiledPrompt : undefined
          return prompt ? [`Continuity-only video prompt for neighboring shot ${neighbor.index}; do not copy its dialogue or actions:\n${prompt}`] : []
        }),
        prior ? priorItemText(prior, locale) : undefined,
        continuationText,
      ].filter(Boolean).join('\n\n')
      const stepData = {
        chainKey,
        concurrency: Math.min(fanOutLimit, storyboardShots.length),
        index: index + 1,
        total: storyboardShots.length,
      }
      // Same-run checkpoints exclude that run's partial plan from their inputs.
      // Revalidate and recompile cached text against current assets/capabilities.
      const compilationFingerprint = createHash('sha256').update(JSON.stringify({
        version: 1, runId: input.run?.id, accountId: input.accountId, workflowId: input.thread?.workflowId,
        intent: input.run?.runIntent, documentId: storyboardDocument?.id,
        documentVersion: storyboardDocument?.version, documentTarget: input.run?.documentTarget,
        shot, continuity: continuityOn, neighbors: source.neighbors, assets: hydrated, assetManifestText, runContextText,
        requiredStates: [...(context.episodeUsagesByAssetId ?? new Map())],
        profile: shotProfile, style: context.styleProfile, system, locale, userText,
        history: input.history.filter(message => message.id !== input.run?.assistantMessageId).map(message => ({ role: message.role, parts: message.parts })),
        task, modelConfig: deps.modelFactory.configurationHash?.(), provider: deps.modelFactory.providerName(),
        credential: deps.credentialBinding,
      })).digest('hex')
      const savedIndex = savedPlan?.planGraph?.items.findIndex(item => item.key === `shot-${shot.index}`) ?? -1
      const savedItem = savedPlan?.planGraph?.items[savedIndex]
      const savedText = savedPlan?.items.find(item => item.itemIndex === savedIndex)?.generatedText
      const reused = savedItem?.status === 'planned' && savedItem.compilationFingerprint === compilationFingerprint
        && savedText && shotProductionParser(false, source)(savedText).ok ? savedText : undefined
      if (reused) publishStep(input, `item.${shot.index}.generate`, 'llm', 'complete', { data: { ...stepData, reused: true } })
      let parsedShot: Awaited<ReturnType<typeof parseShotProductionWithRepair>>
      try {
        const generatedText = reused ?? await generateShotProduction(deps, {
          assetManifestText,
          chainKey,
          historyMessages,
          includeAttachments: false,
          input,
          neighborWindow,
          // An answer this thread already paid for is taken as it stands when the same shot is
          // asked the same way again: a retry redoes only what is missing.
          reuse: shotProductionParser(false, source),
          runContextText: shotRunContext,
          stepData,
          stepId: `item.${shot.index}.generate`,
          shotText: shot.body,
          source,
          system,
        })
        parsedShot = await parseShotProductionWithRepair(deps, {
          assetManifestText,
          chainKey,
          generatedText,
          historyMessages,
          input,
          neighborWindow,
          requirePlan: false,
          runContextText: shotRunContext,
          shotText: shot.body,
          source,
          stepData,
          stepId: `item.${shot.index}.repair`,
          system,
        })
      } catch (error) {
        if (failureScope(error, input) === 'run') throw error
        shotErrors.push(error)
        const { message, messageKey } = (error as ClassifiedChatAssistantError).classification
        return failShot('', [message], 0, false, { code: 'model_call_failed', messageKey })
      }
      if (!parsedShot.value) {
        return failShot(parsedShot.raw, parsedShot.errors, parsedShot.repairAttempts, Boolean(parsedShot.unanswered))
      }
      publishStep(input, `item.${shot.index}.compile`, 'compile', 'start', { data: stepData })
      // The model may pick any asset of the episode by meaning, not only those its manifest
      // listed; the compiler must be able to resolve whatever it chose.
      const chosenRefs = new Set(extractReferences([parsedShot.value.body, parsedShot.value.keyframe?.prompt ?? ''].join('\n')).map(reference => reference.refKey))
      const missingIds = scopedAssets.filter(asset => !hydratedById.has(asset.id)
        && [asset.refKey, ...asset.variantRefKeys, ...asset.imageRefKeys, ...asset.voiceRefKeys].some(ref => chosenRefs.has(ref))).map(asset => asset.id)
      const compileAssets = missingIds.length ? [...hydrated, ...await context.hydrateAssets(missingIds)] : hydrated
      // Refs still unknown after the advisory repair are dropped and reported by the compiler.
      const warnings = stateSubstitutionWarnings(parsedShot.value, source)
      // Compiling is deterministic: whatever it rejects is about this shot's own text and
      // settings, and says nothing about the shots beside it.
      const compiled = (() => { try { return compileShot({
        chainKey,
        envelope: mergeStoryboardDuration(parsedShot.value, shot),
        episodeUsagesByAssetId: context.episodeUsagesByAssetId,
        ...(shot.shotId ? { shotId: shot.shotId } : {}),
        fallbackNodeByRefKey,
        generationProfile: shotProfile,
        itemKey: `shot-${shot.index}`,
        ...(context.styleProfile ? { styleProfile: context.styleProfile } : {}),
        locale,
        modelRegistry: deps.modelRegistry,
        sourceText: shot.body,
        // The model receives a bounded per-shot manifest, but the deterministic compiler resolves
        // explicit @refs against the complete episode scope. A valid source ref must not become an
        // unknown reference merely because semantic recall omitted its asset from the model context.
        storyAssets: compileAssets,
        title: shot.title
          ? `${shot.index}-${shot.title}`
          : texts.shotTitle({ index: shot.index }),
        uploads: shotUploads,
        ...(warnings.length ? { warnings } : {}),
        sourceShot: shot,
        ...(previous?.shotId ? { continuation: { shotId: previous.shotId, label: previousLabel } } : {}),
      }) } catch (error) { return error instanceof Error ? error : new Error(String(error)) } })()
      if (compiled instanceof Error) {
        publishStep(input, `item.${shot.index}.compile`, 'compile', 'failed', { data: stepData })
        return failShot(parsedShot.raw, [compiled.message], parsedShot.repairAttempts, false,
          { code: 'compile_failed', messageKey: 'chat_video_shot_compile_failed' })
      }
      publishStep(input, `item.${shot.index}.compile`, 'compile', 'complete', { data: { ...stepData, status: compiled.item.status } })
      const item = storyboardDocument && shot.shotId
        ? withShotRef(compiled.item, { documentId: storyboardDocument.id, shotId: shot.shotId })
        : compiled.item
      item.compilationFingerprint = compilationFingerprint
      // What the shot took from the reference, so a later change of it marks the shot out of date.
      const followedDigest = referenceFollowDigest(context.reference, followed)
      if (followedDigest && item.compileInputs) item.compileInputs = { ...item.compileInputs, referenceVideo: followedDigest }
      for (const issue of item.report.issues.filter(issue => issue.severity === 'error')) {
        issue.params = { ...issue.params, shot: shot.index, repairAttempts: parsedShot.repairAttempts }
      }
      return { generatedText: parsedShot.raw, item, sourceText: shot.body }
    }
    // A run that ends before it has a result keeps the shots it finished: they are saved into the
    // run's plan once, as it ends, with every other shot still pending. A run that completes saves
    // once too, as its result, so progress is never written more often than the run has outcomes.
    const finished = new Map<number, GeneratedPlanItem>()
    const pendingShot = (shot: typeof storyboardShots[number]): GeneratedPlanItem => {
      const pending = failedPlanItem(input, shot, '', 'pending')
      pending.item.report.issues[0]!.code = PLAN_ITEM_PENDING
      if (storyboardDocument && shot.shotId) pending.item = withShotRef(pending.item, { documentId: storyboardDocument.id, shotId: shot.shotId })
      return pending
    }
    // Every shot shares a long prefix (the prompt pack, the script, the storyboard, the assets). The
    // first shot goes alone until its answer starts (or ends, or WARM_UP_MAX_MS passes), so the
    // upstream has that prefix cached when the rest arrive together instead of reading it again each.
    const warmUp = storyboardShots.length > 1 ? warmUpGate(input) : undefined
    if (warmUp) input = warmUp.input
    let generated: GeneratedPlanItem[]
    try {
      generated = await mapWithConcurrency(storyboardShots, fanOutLimit, async (shot, index) => {
        if (warmUp && index > 0) await warmUp.opened
        const entry = await (warmUp && index === 0 ? compileOne(shot, index).finally(warmUp.open) : compileOne(shot, index))
        if (entry.item.status !== 'failed') finished.set(index, entry)
        return entry
      })
      // A revision that rewrites the storyboard with its prompts lands whole or not at all, and a
      // run in which no shot survived has nothing to land: both report the failure itself.
      if (shotErrors.length && (documentOverride || finished.size === 0)) throw shotErrors[0]
    } catch (error) {
      if (finished.size) await checkpointPlan(deps, { chainKey, input, sourceText,
        generated: storyboardShots.map((shot, at) => finished.get(at) ?? pendingShot(shot)) })
      throw error
    }
    // Blocks of the storyboard that could not be read are reported on the plan; the shots that
    // could be read were compiled regardless.
    const storyboardProblems = parsedStoryboard.warnings ?? []
    const reportOn = generated.find(entry => entry.item.status !== 'failed') ?? generated[0]
    if (storyboardProblems.length && reportOn) reportOn.item.report.issues.push({
      code: 'storyboard_format', severity: 'warning',
      message: (locale === 'zh-Hans' ? `分镜表有 ${storyboardProblems.length} 处没读懂，能读的镜头已照常编译：` : `${storyboardProblems.length} parts of the storyboard could not be read; the readable shots were compiled: `)
        + storyboardProblems.slice(0, 5).join('; ').slice(0, 800),
      params: { count: storyboardProblems.length },
    })
    const landed = generated.flatMap((entry, index) => entry.item.status === 'failed' ? [] : [{ entry, shot: storyboardShots[index]! }])
    const result = await persistPlanResult(deps, {
      chainKey,
      refreshExisting: true,
      generated,
      input,
      sourceText,
    })
    const reviewTargets = generated.flatMap((entry, index) => entry.item.status !== 'failed' && storyboardShots[index]?.shotId
      // Advice on a compiled prompt stays applicable while the shot it was compiled from is unchanged.
      ? [{ id: storyboardShots[index]!.shotId!, label: String(storyboardShots[index]!.index), text: entry.generatedText,
        fingerprintText: reviewShotText(storyboardShots[index]!) }] : [])
    const reviewedIds = new Set(reviewTargets.map(target => target.id))
    const reviewSnapshot: QualityReviewSnapshot = {
      subject: 'video_prompts', scope: reviewTargets.length < allStoryboardShots.length ? 'selection' : 'full',
      targets: reviewTargets,
      references: allStoryboardShots.filter((shot, index) => reviewedIds.has(shot.shotId ?? '')
        || reviewedIds.has(allStoryboardShots[index - 1]?.shotId ?? '') || reviewedIds.has(allStoryboardShots[index + 1]?.shotId ?? ''))
        .map(shot => ({ id: `source:${shot.shotId ?? shot.index}`, label: String(shot.index), text: reviewShotText(shot) })),
    }
    // The outer writing chain reviews its combined result once, after synchronization.
    const reviewResult = (value: typeof result) => documentOverride ? Promise.resolve(value)
      : appendQualityReview(deps, input, value, reviewSnapshot)
    if (!documentOverride && storyboardDocument && input.run?.documentTarget && input.thread?.workflowId) {
      const failures = generated.flatMap((entry, index) => {
        if (entry.item.status !== 'failed') return []
        const issue = entry.item.report.issues[0]
        const shot = storyboardShots[index]!
        return [{
          shot: shot.index,
          ...(shot.shotId ? { shotId: shot.shotId } : {}),
          reason: entry.item.report.issues.filter(issue => issue.severity === 'error').map(issue => issue.message ?? issue.code).join('; ').slice(0, 1_000),
          repairAttempts: Number(issue?.params.repairAttempts ?? 0),
          ...(issue?.code === 'model_unanswered' ? { unanswered: true as const } : {}),
          ...(typeof issue?.params.messageKey === 'string' ? { messageKey: issue.params.messageKey } : {}),
        }]
      })
      if (failures.length && !landed.length) throw new ClassifiedChatAssistantError({
        ...toClassification('CHAT_ASSISTANT_RESPONSE_FAILED', failures.map(failure => `Shot ${failure.shot}: ${failure.reason}`).join('\n'), { failures: JSON.stringify(failures) }),
        messageKey: 'chat_error_video_compilation_validation',
        origin: 'application',
        retryable: true, automaticRetryable: false,
      })
      // The shots that compiled land now; the ones that did not stay as they were on the canvas
      // and are named in the reply, where each can be run again on its own.
      const landedShotIds = landed.map(({ shot }) => shot.shotId!)
      const planPart = result.parts.find(part => part.type === 'plan')!
      return reviewResult({ status: 'sent', parts: [{ type: 'document', protocol: 'storyboard', text: storyboardDocument.content,
        videoSync: { documentId: storyboardDocument.id, workflowId: input.thread.workflowId,
          baseVersion: input.run.documentTarget.baseVersion ?? storyboardDocument.version,
          planId: planPart.planId, items: landed.map(({ entry }) => entry.item), perShot: true,
          expectedAuxiliaryBindings: storyboardAuxiliaryBindings(context.canvasNodes ?? [], storyboardDocument.id, landedShotIds),
          expectedBindings: landedShotIds.map(shotId => {
            const node = boundShotVideoNode(context.canvasNodes ?? [], context.canvasShotBindings ?? {}, { documentId: storyboardDocument.id, shotId })
            return { shotId, ...(node ? { nodeId: node.id, fingerprint: storyboardNodeFingerprint(node) } : {}) }
          }),
        },
        ...(failures.length ? { videoFailures: failures } : {}),
      }] })
    }
    return reviewResult(result)
}

export const storyboardToVideoChain: ChainModule = { definition, prompts, createExecutor: deps => createStoryboardVideoExecutor(deps) }
