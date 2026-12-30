import type { ChatAssetChangesPart } from '@mina/contracts/modules/chat'

import { compileTexts } from '../../../compiler/compile-text'
import type { ChainModule } from '../../../core/chain-module'
import { buildChainContext, requireChainScope, styleContextText } from '../../../core/context/chain-context'
import { ASSET_INDEX_LIMIT, selectAssetContext } from '../../../core/context/select-asset-context'
import { assembleSystemForChain } from '../../../core/prompting/assemble-prompt'
import { curationPrompts as prompts } from './prompt'
import { configuredChainModelMessages, latestUserAttachmentContent, latestUserText, runLocale } from '../../../core/runtime/messages'
import { chainRunId, withStep } from '../../../core/runtime/step-events'
import { protocolOutputFailure, runProtocolCompletion } from '../../../core/runtime/protocol-completion'
import { parseCurationPlan } from './schema'
import {
  assetMergeConfirmationPart,
  confirmedAssetMergeOperations,
  splitAssetMergeOperations,
} from '../shared/merge-confirmation'

import { assertAssetWriteIntent } from '../shared/asset-routing'
import { assetRefsInIntent, scopeAssetOperations } from '../shared/operation-scope'

const chainKey = 'assets.curation' as const

const definition: ChainModule['definition'] = {
  contextNeeds: {
    attachments: true,
    generationProfile: false,
    history: false,
    storyAssets: true,
    styleProfile: false,
  },
  descriptionMessageKey: 'agent_chain_assets_curation_description',
  family: 'assets',
  key: chainKey,
  resultKind: 'asset_changes',
  titleMessageKey: 'agent_chain_assets_curation_title',
}

export const assetCurationChain: ChainModule = {
  definition,
  prompts,
  createExecutor: (deps) => async (input) => {
    assertAssetWriteIntent(input)
    const context = await buildChainContext(deps, input, definition.contextNeeds)
    const scope = requireChainScope(context, chainKey)
    const locale = runLocale(input)
    const texts = compileTexts(locale)
    // A delegated revision belongs to its episode. Record membership while applying
    // the original chain, never from a later job probe or completion callback.
    const recordUsage = async (changes: ChatAssetChangesPart['applied']) => {
      if (!input.run?.budgetDelegation || !context.episode || !changes.length) return
      const refs = new Set(changes.flatMap(change => [change.assetRef, change.variantRef].filter(Boolean)))
      const assets = await deps.storyAssetsRepository.listAssets({ accountId: input.accountId, scope })
      for (const asset of assets) {
        if (refs.has(asset.refKey) || asset.variants.some(v => refs.has(v.refKey))) {
          await deps.episodeAssetsService.addManualLink(input.accountId, context.episode.id, asset.id)
        }
      }
      return assets
    }
    const confirmedMerges = confirmedAssetMergeOperations(input.run?.runIntent)
    if (confirmedMerges) {
      const confirmedOutcome = await withStep(input, 'curation.merge_confirmed', 'apply', { chainKey }, () =>
        deps.storyAssetsService.applyCurationOperations({
          accountId: input.accountId,
          operations: confirmedMerges,
          ...(context.episode ? { originEpisodeId: context.episode.id } : {}),
          scope,
          uploads: [],
          userId: input.userId,
        }))
      await recordUsage(confirmedOutcome.applied)
      return {
        parts: [
          {
            applied: confirmedOutcome.applied,
            ...(confirmedOutcome.refRewrites.length > 0 ? { refRewrites: confirmedOutcome.refRewrites } : {}),
            rejected: confirmedOutcome.rejected,
            type: 'asset_changes',
          },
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
    const system = await assembleSystemForChain(deps, input, chainKey, prompts)
    const historyMessages = await configuredChainModelMessages(deps, input, {
      chainKey,
      defaultHistoryEnabled: definition.contextNeeds.history,
      excludeLatestUser: true,
      includeAttachments: false,
    })
    const requestText = latestUserText(input.history)
    const assetContext = selectAssetContext({
      assets: context.storyAssets,
      focusText: requestText,
      limit: ASSET_INDEX_LIMIT,
      locale,
      mode: 'identity',
      episode: { ...(context.episode ? { currentEpisodeId: context.episode.id } : {}), usagesByAssetId: context.episodeUsagesByAssetId },
      uploads: context.uploads,
    })
    const allowedAssetRefs = assetRefsInIntent(input.assetIntent, context.storyAssets)
    const userText = [
      assetContext.text,
      `Resolved request: ${JSON.stringify(input.assetIntent)}`,
      `Current target details: ${JSON.stringify(await context.hydrateAssets(context.storyAssets.filter(asset =>
        !allowedAssetRefs || allowedAssetRefs.has(asset.refKey))
        .map(asset => asset.id)))}`,
      styleContextText(context.styleProfile, locale),
      `User request:\n${requestText}`,
    ].filter(Boolean).join('\n\n')

    const attachmentContent = await latestUserAttachmentContent(deps, input)
    const completion = await runProtocolCompletion(deps, {
      data: { chainKey },
      input,
      stepId: 'curation',
    }, {
      buildRepairPrompt: (raw, errors) => [
        userText,
        `Invalid output:\n${raw}`,
        `Parser errors:\n${errors.map(error => `- ${error}`).join('\n')}`,
        'Rewrite the invalid output so it is exactly the JSON operations object required by the output protocol: correct what the errors name and keep every other operation as it is. No commentary.',
      ].join('\n\n'),
      content: [{ type: 'text' as const, text: userText }, ...attachmentContent],
      historyMessages,
      parse: parseCurationPlan,
      system,
    })
    if (!completion.value) {
      throw protocolOutputFailure(completion, 'The model did not return a valid asset curation operation list.',
        { chainKey, runId: chainRunId(input) })
    }

    const plan = completion.value
    const scoped = scopeAssetOperations(plan.operations, input.assetIntent, context.storyAssets,
      input.run?.runIntent?.mode === 'revise' ? input.run.runIntent.assetEdits : undefined)
    const splitOperations = splitAssetMergeOperations(scoped.allowed, context.storyAssets)
    const outcome = await withStep(input, 'curation.apply', 'apply', { chainKey }, () =>
      deps.storyAssetsService.applyCurationOperations({
        accountId: input.accountId,
        operations: splitOperations.safeOperations,
        ...(context.episode ? { originEpisodeId: context.episode.id } : {}),
        scope,
        uploads: context.uploads.map((upload) => ({ kind: upload.kind, mediaObjectId: upload.mediaObjectId })),
        userId: input.userId,
      }))
    outcome.rejected.push(...scoped.rejected.map(operation => ({ op: operation.op, status: 'rejected' as const,
      reason: 'Operation exceeds the explicitly requested asset scope.' })))

    const assetChangesPart: ChatAssetChangesPart = {
      applied: outcome.applied,
      ...(outcome.refRewrites.length > 0 ? { refRewrites: outcome.refRewrites } : {}),
      rejected: outcome.rejected,
      type: 'asset_changes',
    }
    const mergeConfirmation = splitOperations.proposals.length > 0
      ? assetMergeConfirmationPart({ chainKey, locale, proposals: splitOperations.proposals })
      : undefined
    const linkedAssets = await recordUsage(outcome.applied)
    const changedRefs = [...new Set(outcome.applied.flatMap(summary => summary.variantRef ? [summary.variantRef] : summary.assetRef ? [summary.assetRef] : []))]
    const revisedVisualRefs = outcome.applied.filter(item => ['update_description', 'update_variant'].includes(item.op))
      .flatMap(item => item.variantRef ? [item.variantRef] : item.assetRef ? [item.assetRef] : [])
    if (input.assetIntent && (input.assetIntent.planImages || revisedVisualRefs.length) && changedRefs.length && input.run) {
      const assets = linkedAssets ?? await deps.storyAssetsRepository.listAssets({ accountId: input.accountId, scope })
      const variantRefs = assets.flatMap(asset => asset.variants.filter(variant => changedRefs.includes(variant.refKey) ||
        changedRefs.includes(asset.refKey) && variant.isDefault).map(variant => variant.refKey))
      if (variantRefs.length) {
        const { assetExtractChain } = await import('../extract/chain')
        const planned = await assetExtractChain.createExecutor(deps)({ ...input,
          assetIntent: { ...input.assetIntent, planImages: true, operation: revisedVisualRefs.length ? 'remake' : 'plan_images', basis: input.assetIntent.basis ?? 'new', targetRefs: variantRefs, scope: 'selected', source: 'none' },
          run: { ...input.run, chainKey: 'assets.extract', runIntent: { mode: 'fill_gaps', targetIds: variantRefs,
            ...(input.run.runIntent?.mode === 'revise' && input.run.runIntent.priorImagePlanId ? { priorImagePlanId: input.run.runIntent.priorImagePlanId } : {}) } },
        }, () => undefined)
        return { ...planned, parts: [assetChangesPart, ...(mergeConfirmation ? [mergeConfirmation] : []), ...planned.parts] }
      }
    }
    return {
      parts: [
        assetChangesPart,
        ...(mergeConfirmation ? [mergeConfirmation] : []),
        {
          text: texts.curationSummary({
            applied: outcome.applied.length,
            rejected: outcome.rejected.length,
          }),
          type: 'text',
        },
      ],
      status: 'sent',
    }
  },
}
