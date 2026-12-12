import { createVideoCapabilityProbe } from '../../../compiler/capability'
import { compileShot } from '../../../compiler/compile-shot'
import { compileTexts } from '../../../compiler/compile-text'
import type { ChainModule } from '../../../core/chain-module'
import { buildUploadsListing } from '../../../core/context/asset-manifest'
import { referenceBudgetText } from '../../../core/context/reference-budget'
import { buildChainContext, requireGenerationProfile, styleContextText } from '../../../core/context/chain-context'
import { videoGenerationContextText } from '../../../core/context/video-generation-context'
import { assembleSystemForChain } from '../../../core/prompting/assemble-prompt'
import { configuredChainModelMessages, latestUserText, runLocale } from '../../../core/runtime/messages'
import { publishStep } from '../../../core/runtime/step-events'
import { persistPlanResult, type GeneratedPlanItem } from '../../shared/plan-result'
import { failedPlanItem, generateShotProduction, parseShotProductionWithRepair } from '../shared/shot-generation'
import { singleShotPrompts as prompts } from './prompt'

const chainKey = 'production.single_shot' as const

/**
 * The shot and its assets come from the current input and uploads.
 * A bound scope style supplies the visual baseline without exposing
 * project assets; history remains available for conversational edits.
 */
const definition: ChainModule['definition'] = {
  contextNeeds: {
    attachments: true,
    generationProfile: true,
    history: true,
    storyAssets: false,
    styleProfile: true,
  },
  descriptionMessageKey: 'agent_chain_production_single_shot_description',
  family: 'production',
  key: chainKey,
  resultKind: 'plan',
  titleMessageKey: 'agent_chain_production_single_shot_title',
}

export const singleShotProductionChain: ChainModule = {
  definition,
  prompts,
  createExecutor: (deps) => async (input) => {
    const sourceText = latestUserText(input.history)
    const context = await buildChainContext(deps, input, definition.contextNeeds)
    const locale = runLocale(input)
    const system = await assembleSystemForChain(deps, input, chainKey, prompts)
    const generationProfile = requireGenerationProfile(context)
    const runContextText = [
      styleContextText(context.styleProfile, locale, 'video'),
      videoGenerationContextText(generationProfile.videoDefaults, locale),
    ].filter(Boolean).join('\n\n')
    const assetManifestText = [
      buildUploadsListing(context.uploads, locale),
      referenceBudgetText(createVideoCapabilityProbe(deps.modelRegistry, generationProfile), locale),
    ].filter(Boolean).join('\n\n')
    const historyMessages = await configuredChainModelMessages(deps, input, {
      chainKey,
      defaultHistoryEnabled: definition.contextNeeds.history,
      excludeLatestUser: true,
      includeAttachments: false,
    })
    const generatedText = await generateShotProduction(deps, {
      assetManifestText,
      chainKey,
      historyMessages,
      includeAttachments: true,
      input,
      neighborWindow: '',
      runContextText,
      shotText: sourceText,
      targetModelId: generationProfile.videoDefaults.model,
      referenceAvailable: context.uploads.length > 0,
      stepId: 'item.1.generate',
      system,
    })
    const parsedShot = await parseShotProductionWithRepair(deps, {
      assetManifestText,
      chainKey,
      generatedText,
      historyMessages,
      input,
      neighborWindow: '',
      requirePlan: true,
      runContextText,
      shotText: sourceText,
      targetModelId: generationProfile.videoDefaults.model,
      referenceAvailable: context.uploads.length > 0,
      stepId: 'item.1.repair',
      system,
    })
    const generated: GeneratedPlanItem[] = []
    if (!parsedShot.value) {
      generated.push(failedPlanItem(input, { body: sourceText, index: 1 }, parsedShot.raw, parsedShot.errors.join('; '), Boolean(parsedShot.unanswered)))
    } else {
      publishStep(input, 'item.1.compile', 'compile', 'start', { data: { chainKey } })
      const compiled = compileShot({
        chainKey,
        envelope: parsedShot.value,
        generationProfile,
        ...(context.styleProfile ? { styleProfile: context.styleProfile } : {}),
        itemKey: 'single',
        locale,
        modelRegistry: deps.modelRegistry,
        sourceText,
        storyAssets: [],
        title: compileTexts(locale).singleShotTitle(),
        uploads: context.uploads,
      })
      publishStep(input, 'item.1.compile', 'compile', 'complete', { data: { chainKey, status: compiled.item.status } })
      generated.push({ generatedText: parsedShot.raw, item: compiled.item, sourceText })
    }
    return persistPlanResult(deps, {
      chainKey,
      generated,
      input,
      sourceText,
    })
  },
}
