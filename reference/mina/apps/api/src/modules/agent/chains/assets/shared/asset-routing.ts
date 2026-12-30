import { episodeAssetStateIds } from '@mina/contracts/modules/series/episode-asset'
import { assetReferenceRequirements, assetReferenceCoverage, assetStyleRevision } from '@mina/contracts/modules/story-assets'
import type { GenerateAssistantMessageInput, GenerateAssistantMessageResult, StreamAssistantMessageDelta } from '../../../../chat/assistant-responder'
import type { ChainRuntimeDeps } from '../../../core/chain-module'
import { buildChainContext } from '../../../core/context/chain-context'
import { classifyAssetIntent, type AssetIntent } from '../../../core/context/asset-intent'
import { uploadReferences } from '../../../core/context/uploads'
import { configuredChainModelMessages, latestUserMessage, latestUserText } from '../../../core/runtime/messages'
import { streamChainText } from '../../../core/runtime/llm-stream'
import { publishStep } from '../../../core/runtime/step-events'
import { confirmedAssetMergeOperations } from './merge-confirmation'

type RoutedAssets = { kind: 'result'; result: GenerateAssistantMessageResult }
  | { kind: 'execute'; chainKey: 'assets.extract' | 'assets.curation'; input: GenerateAssistantMessageInput }

/** The only asset chat dispatch gate. The read-only branch never enters a write executor. */
export async function routeAssetRequest(deps: ChainRuntimeDeps, input: GenerateAssistantMessageInput,
  onDelta: (delta: StreamAssistantMessageDelta) => void | Promise<void>): Promise<RoutedAssets> {
  const originalChain = input.run?.chainKey === 'assets.curation' ? 'assets.curation' : 'assets.extract'
  if (confirmedAssetMergeOperations(input.run?.runIntent)) return { kind: 'execute', chainKey: originalChain, input }
  const context = await buildChainContext(deps, input, { attachments: false, canvasNodes: true,
    documents: { episodeScript: true }, generationProfile: false, history: false, storyAssets: true, styleProfile: true })
  const assets = await context.hydrateAssets(context.storyAssets.map(asset => asset.id))
  const userText = latestUserText(input.history)
  const latest = latestUserMessage(input.history)
  const zh = input.locale === 'zh-Hans'
  const result = (text: string): RoutedAssets => ({ kind: 'result', result: { status: 'sent', parts: [{ type: 'text', text }] } })
  const catalogRefs = new Set(assets.flatMap(asset => [asset.refKey, ...asset.variants.map(variant => variant.refKey), ...asset.images.map(image => image.refKey)]))
  // A failed plan item knows its state by id (its retry action sends that); the
  // asset library sends ref keys. Both name the same state, optionally `#renderKey`.
  const variantRefById = new Map(assets.flatMap(asset => asset.variants.map(variant => [variant.id, variant.refKey] as const)))
  const explicitTargets = input.run?.runIntent?.mode === 'fill_gaps' ? input.run.runIntent.targetIds.map(target => {
    const [ref, ...renderKey] = target.split('#')
    return [variantRefById.get(ref!) ?? ref, ...renderKey].join('#')
  }) : undefined
  const extractEpisode = originalChain === 'assets.extract' && input.run?.runIntent?.mode === 'extract_episode_assets'
  // Only explicit, bounded description/state edits can skip the semantic route.
  const editRefs = originalChain === 'assets.curation' && input.run?.runIntent?.mode === 'revise' ? input.run.runIntent.assetEdits : undefined
  const unknown = editRefs?.some(ref => !assets.some(asset => asset.refKey === ref || asset.variants.some(variant => variant.refKey === ref)))
  const decision: AssetIntent = editRefs?.length && !unknown ? {
    operation: 'revise', scope: 'selected', targetRefs: [...new Set(editRefs)], source: 'none', planImages: false,
    certainty: 'clear', question: '', requirements: [],
  } : explicitTargets ? {
    operation: 'plan_images', scope: 'selected', targetRefs: explicitTargets.map(ref => ref.split('#')[0]!), source: 'none', planImages: true,
    certainty: 'clear', question: '', requirements: explicitTargets.flatMap(target => {
      const [ref, renderKey] = target.split('#')
      const asset = assets.find(asset => asset.variants.some(variant => variant.refKey === ref))
      const variant = asset?.variants.find(variant => variant.refKey === ref)
      if (!asset || !variant || !renderKey) return []
      return [{ kind: 'reference' as const, title: renderKey, description: '', evidence: '', assetRef: asset.refKey, stateKey: variant.stateKey, renderKey }]
    }),
  } : extractEpisode ? {
    operation: 'extract', scope: 'episode', targetRefs: [], source: 'episode_script', planImages: true,
    certainty: 'clear', question: '', requirements: [],
  } : await classifyAssetIntent(deps, input, {
    request: userText, episodeScriptAvailable: Boolean(context.documents.episodeScript?.content.trim()),
    attachments: uploadReferences(input.history).map((upload, index) => ({ ordinal: index + 1, ref: upload.refKey, kind: upload.kind,
      ...(upload.label !== upload.refKey ? { name: upload.label } : {}) })),
    assets: assets.map(asset => ({ refKey: asset.refKey, name: asset.name, aliases: asset.aliases,
      variants: asset.variants.map(variant => ({ refKey: variant.refKey, stateKey: variant.stateKey, title: variant.title })),
      imageRefs: asset.images.map(image => image.refKey) })),
    recentConversation: input.history.filter(message => message.id !== latest?.id && message.role !== 'system').slice(-6)
      .map(message => ({ role: message.role, text: message.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n').slice(0, 2_000) })),
  })
  await input.control?.assertActive()
  publishStep(input, 'assets.intent.route', 'compile', 'complete', { data: { chainKey: originalChain,
    operation: decision.operation, scope: decision.scope, source: decision.source, targetCount: decision.targetRefs.length,
    ...(decision.rationale ? { rationale: decision.rationale.slice(0, 300) } : {}),
    readOnly: decision.operation === 'audit' || decision.operation === 'discuss' } })

  if (decision.operation === 'audit' || decision.operation === 'discuss') {
    const plans = input.thread ? await deps.agentPlansService.listPlansForScope({ accountId: input.accountId,
      threadId: input.thread.id, ...(input.thread.workflowId ? { workflowId: input.thread.workflowId } : {}) }) : []
    const runtime = input.thread?.workflowId && deps.workflowSnapshotReader?.snapshotRuntime
      ? await deps.workflowSnapshotReader.snapshotRuntime(input.accountId, input.thread.workflowId) : undefined
    const history = await configuredChainModelMessages(deps, input, { chainKey: originalChain,
      defaultHistoryEnabled: true, scopeToChain: true, excludeLatestUser: true, includeAttachments: false })
    const facts = {
      requirements: decision.requirements,
      episode: context.episode ? { id: context.episode.id, assetIds: context.episodeAssetIds,
        usages: Object.fromEntries(context.episodeUsagesByAssetId) } : null,
      assets,
      referenceCoverage: assets.map(asset => ({ assetRef: asset.refKey, states: asset.variants.map(variant => ({
        stateKey: variant.stateKey, references: assetReferenceCoverage(asset, variant, undefined, assetStyleRevision(context.styleProfile?.image)).map(row => ({
          requirement: row.requirement, outdated: row.outdated, matchingImageRefs: row.images.map(image => image.refKey),
          candidateImageRefs: asset.images.filter(image => image.variantId === variant.id).map(image => ({ refKey: image.refKey, metadata: image.profile ?? null })),
        })),
      })) })),
      canvas: context.canvasNodes ?? null, taskRuntime: runtime ?? null,
      // A historical plan is evidence of planning, never evidence of a live node or a successful image.
      historicalPlans: plans.filter(plan => plan.chainKey === 'assets.extract').map(plan => ({
        id: plan.id, createdAt: plan.createdAt, status: plan.status, graph: plan.planGraph ?? null,
      })),
      sourceDocument: context.documents.episodeScript ?? null,
    }
    publishStep(input, 'assets.inventory.read', 'compile', 'complete', { data: {
      chainKey: originalChain, assetCount: assets.length, historicalPlanCount: plans.length,
      canvasKnown: context.canvasNodes !== undefined, taskRuntimeKnown: runtime !== undefined,
    } })
    const text = await streamChainText(deps, input, { stepId: 'assets.inventory.answer', purpose: 'generate',
      data: { chainKey: originalChain }, maxCharacters: 40_000,
      system: `Answer the user's asset question using ONLY the supplied authoritative inventory and source evidence. This is READ-ONLY: no assets, states, episode links, recipes, plans or rendering tasks were changed. Never claim to have applied a fix.
For inventory requests report EVERY requested item, distinguishing identity registered, state registered, required reference view, historical plan, current canvas node, actual image and version suitability. A missing item in the latest plan does not prove absence. null means unavailable/unknown, not empty. A canvas node is not a generated image; a historical plan may be superseded or deleted from the canvas. Missing population metadata is unknown, not empty.
Compare requested details against descriptions, not names alone. Identify missing details, contradictory age/clothing, unrecorded reference views and unresolved evidence. Only a missing default image is a gap. Additional views are optional unless specifically requested. Same-place views are references; reusable seated classmates may be a scene state; waking/laughing are shot actions. Do not invent group activities or ages. Never infer visual image contents from metadata alone. Keep unknown or unverified facts explicit. For discussion give practical explanations and recommendations grounded in this inventory. Answer in the requested locale.`,
      messages: [...history, { role: 'user', content: JSON.stringify({ userRequest: userText, inventory: facts }) }],
      onText: (delta, text) => onDelta({ delta, text }),
    })
    return result(text)
  }
  if (decision.operation === 'clarify' || decision.certainty !== 'clear') return result(decision.question || (zh
    ? '请明确本次要盘点、修改资产，还是补参考图，以及对应的资产范围。'
    : 'Specify whether to review assets, edit them, or plan references, and which assets to target.'))
  // Classification can clarify or answer a question, but a missing structured target
  // cannot silently become a write against another, better-matching asset.
  if (unknown || decision.targetRefs.some(ref => !catalogRefs.has(ref)) || (decision.scope === 'selected'
    && !decision.targetRefs.length && !decision.requirements.some(item => !item.assetRef && item.kind !== 'unclear'))) {
    return result(zh ? '指定的资产或状态无法在当前资产库中匹配，请明确目标。本次没有修改。'
      : 'The requested asset or state could not be matched in this scope. Specify the target. Nothing was changed.')
  }
  if (explicitTargets?.some(target => {
    const [ref, key] = target.split('#')
    if (!key) return false
    const asset = assets.find(asset => asset.variants.some(variant => variant.refKey === ref))
    const variant = asset?.variants.find(variant => variant.refKey === ref)
    return !asset || !variant || !assetReferenceRequirements(asset, variant).some(requirement => requirement.renderKey === key)
  })) return result(zh ? '指定视角已变更或不存在，请刷新资产列表后重试。本次没有修改。' : 'The requested view changed or no longer exists. Refresh the asset list. Nothing was changed.')
  if (decision.scope === 'none') return result(zh ? '请明确要修改的资产范围。' : 'Specify the asset scope to change.')
  if (decision.source === 'episode_script' && !context.documents.episodeScript?.content.trim()) return result(zh
    ? '当前没有可用的本集剧本，请先提供源文本。' : 'No episode script is available. Provide the source text first.')
  if (decision.operation === 'plan_images' || decision.operation === 'remake') {
    const selected = assets.filter(asset => decision.scope === 'project' || decision.targetRefs.some(ref =>
      [asset.refKey, ...asset.variants.map(variant => variant.refKey), ...asset.images.map(image => image.refKey)].includes(ref)) ||
      decision.requirements.some(item => item.assetRef === asset.refKey) ||
      (decision.scope === 'episode' && context.episodeAssetIds.includes(asset.id)))
    const variants = selected.flatMap(asset => {
      const exact = asset.variants.filter(variant => decision.targetRefs.includes(variant.refKey) ||
        asset.images.some(image => image.variantId === variant.id && decision.targetRefs.includes(image.refKey)) ||
        decision.requirements.some(item => item.assetRef === asset.refKey && item.stateKey === variant.stateKey))
      const stateIds = episodeAssetStateIds(asset, context.episodeUsagesByAssetId.get(asset.id))
      return exact.length ? exact : asset.variants.filter(variant => stateIds.includes(variant.id))
    })
    if (!variants.length) return result(zh ? '没有匹配到可补图的资产状态。请先登记缺少的资产或明确目标状态。'
      : 'No reference target matched. Register missing assets or specify the target state first.')
    return { kind: 'execute', chainKey: 'assets.extract', input: { ...input, assetIntent: decision,
      ...(input.run ? { run: { ...input.run, chainKey: 'assets.extract', runIntent: { mode: 'fill_gaps', targetIds: variants.map(variant => variant.refKey),
        ...(input.run.runIntent?.mode === 'revise' && input.run.runIntent.priorImagePlanId ? { priorImagePlanId: input.run.runIntent.priorImagePlanId } : {}),
        ...(input.run.runIntent?.mode === 'fill_gaps' && input.run.runIntent.retryPlanId ? { retryPlanId: input.run.runIntent.retryPlanId } : {}) } } } : {}) } }
  }
  const chainKey = decision.operation === 'revise' ? 'assets.curation' : 'assets.extract'
  return { kind: 'execute', chainKey, input: { ...input, assetIntent: decision,
    ...(input.run ? { run: { ...input.run, chainKey } } : {}) } }
}

/** Defense in depth for direct executor calls as well as the normal dispatcher. */
export function assertAssetWriteIntent(input: GenerateAssistantMessageInput) {
  if (confirmedAssetMergeOperations(input.run?.runIntent)) return
  if (!input.assetIntent || ['audit', 'discuss', 'clarify'].includes(input.assetIntent.operation)
    || input.assetIntent.certainty !== 'clear') throw new Error('Asset writes require a resolved mutation intent.')
}
