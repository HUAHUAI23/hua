/**
 * Editing one asset state's image from given pictures (docs/design/agent-plaza/12): a base picture
 * that is edited, and references that lend what their note says. The caller has decided what is
 * wanted, so nothing here classifies the request: the prompt writer sees every picture, writes the
 * edit, and the plan carries the pictures as the image model's inputs, base first.
 */
import { assetAnchorRenderKey, assetReferenceRequirements, type StoryAsset } from '@mina/contracts/modules/story-assets'

import type { GenerateAssistantMessageInput, GenerateAssistantMessageResult } from '../../../../chat/assistant-responder'
import { applicationFailure } from '../../../../chat/chat-error-classifier'
import { createVideoCapabilityProbe } from '../../../compiler/capability'
import { compileAssetImagePlan, currentReferenceImage } from '../../../compiler/compile-asset-image-plan'
import { compileTexts } from '../../../compiler/compile-text'
import { characterSheetLayout } from '../../../compiler/image-frame'
import type { ChainRuntimeDeps } from '../../../core/chain-module'
import { buildChainContext, requireChainScope, requireGenerationProfile, styleContextText } from '../../../core/context/chain-context'
import { assemblePrompt } from '../../../core/prompting/assemble-prompt'
import { latestUserText, runLocale } from '../../../core/runtime/messages'
import { callerContextText } from '../../../core/context/caller-context'
import { protocolOutputFailure, runProtocolCompletion } from '../../../core/runtime/protocol-completion'
import { chainRunId } from '../../../core/runtime/step-events'
import { persistPlanResult } from '../../shared/plan-result'
import { assetDescriptor } from '../extract/chain'
import { normalizeImagePlan } from '../extract/image-prompt-rules'
import { imagePromptPrompts } from '../extract/prompt'
import { parseAssetImagePlan } from '../extract/schema'

const chainKey = 'assets.extract' as const
/** Our own ceiling on pictures per edit, under whatever the image model takes. */
export const MAX_EDIT_INPUTS = 6

type EditIntent = Extract<NonNullable<NonNullable<GenerateAssistantMessageInput['run']>['runIntent']>, { mode: 'edit_asset_image' }>

const findTarget = (assets: readonly StoryAsset[], target: string) => {
  const asset = assets.find(item => item.refKey === target || item.variants.some(variant => variant.refKey === target) || item.images.some(image => image.refKey === target))
  if (!asset) return undefined
  const variant = asset.variants.find(item => item.refKey === target)
    ?? asset.variants.find(item => item.id === asset.images.find(image => image.refKey === target)?.variantId)
    ?? asset.variants.find(item => item.isDefault) ?? asset.variants[0]
  return variant ? { asset, variant } : undefined
}

/** A picture named by an image or state ref anywhere in the library: that image, or that state's main one. */
const libraryImage = (assets: readonly StoryAsset[], ref: string): { mediaObjectId: string; name: string } | undefined => {
  for (const asset of assets) {
    const image = asset.images.find(item => item.refKey === ref)
    if (image) return { mediaObjectId: image.mediaObjectId, name: asset.name }
    const variant = asset.variants.find(item => item.refKey === ref) ?? (asset.refKey === ref ? asset.variants.find(item => item.isDefault) : undefined)
    if (variant) {
      const main = asset.images.find(item => item.variantId === variant.id && item.isPrimary) ?? asset.images.find(item => item.variantId === variant.id)
      if (main) return { mediaObjectId: main.mediaObjectId, name: `${asset.name} · ${variant.title}` }
    }
  }
  return undefined
}

export const executeAssetImageEdit = async (deps: ChainRuntimeDeps, input: GenerateAssistantMessageInput): Promise<GenerateAssistantMessageResult> => {
  const intent = input.run?.runIntent as EditIntent | undefined
  if (intent?.mode !== 'edit_asset_image') throw applicationFailure('CHAT_ASSISTANT_RESPONSE_FAILED', 'An asset image edit needs its target and pictures.', { chainKey })
  const locale = runLocale(input)
  const zh = locale === 'zh-Hans'
  const fail = (message: string) => applicationFailure('CHAT_ASSISTANT_RESPONSE_FAILED', message, { chainKey })
  const context = await buildChainContext(deps, input, { attachments: false, canvasNodes: false, generationProfile: true, history: false, storyAssets: true, styleProfile: true })
  const scope = requireChainScope(context, chainKey)
  const assets = await deps.storyAssetsRepository.listAssets({ accountId: input.accountId, scope })
  const found = findTarget(assets, intent.target)
  if (!found) throw fail(`No asset or state ${intent.target} in this library.`)
  const { asset, variant } = found
  const renderKey = intent.renderKey ?? assetAnchorRenderKey(asset.assetType)
  const reference = assetReferenceRequirements(asset, variant).find(item => item.renderKey === renderKey)
  if (!reference) throw fail(`${asset.name} (${variant.refKey}) has no reference image ${renderKey}.`)

  // The pictures, base first, each with the label the prompt and the model read it by.
  const ordered = [...intent.sources.filter(source => source.role === 'base'), ...intent.sources.filter(source => source.role === 'reference')]
  const inputs: Array<{ mediaObjectId: string; label: string; role: 'base' | 'reference'; note?: string | undefined }> = []
  for (const source of ordered) {
    const picture = source.kind === 'current' ? currentReferenceImage(asset, variant, renderKey)
      : source.kind === 'asset_image' && source.ref ? libraryImage(assets, source.ref)
        : source.kind === 'media' && source.ref ? { mediaObjectId: source.ref } : undefined
    if (!picture) throw fail(source.kind === 'current' ? `${asset.name} has no current image to edit.` : `The picture ${source.ref ?? ''} could not be found.`)
    if (inputs.some(item => item.mediaObjectId === picture.mediaObjectId)) continue
    const index = inputs.length + 1
    const what = source.role === 'base' ? (zh ? '底图，在它上面修改' : 'the base, edited') : (zh ? '参考' : 'a reference')
    inputs.push({ mediaObjectId: picture.mediaObjectId, role: source.role, ...(source.note ? { note: source.note } : {}),
      label: `${zh ? `图${index}` : `Image ${index}`}：${what}${source.note ? `（${source.note}）` : ''}` })
  }
  if (!inputs.length) throw fail('An edit needs at least one picture.')
  const generationProfile = requireGenerationProfile(context)
  const capability = createVideoCapabilityProbe(deps.modelRegistry, generationProfile)
  if (capability.maxImageInputs <= 0) throw fail(`The image model ${generationProfile.imageDefaults.model} does not take input images; choose an image model that edits pictures.`)
  const used = inputs.slice(0, Math.min(MAX_EDIT_INPUTS, capability.maxImageInputs))

  const modules = await deps.promptModulesService.listActiveModules(input.accountId, chainKey, locale)
  const system = assemblePrompt({ locale, modules: modules.items, prompts: imagePromptPrompts })
  const texts = compileTexts(locale)
  const layout = asset.assetType === 'character' && renderKey === assetAnchorRenderKey(asset.assetType) ? characterSheetLayout(capability.imageFrameRatio) : undefined
  const layoutLine = layout ? texts.characterSheetLayout(layout) : undefined
  const request = latestUserText(input.history)
  const hasBase = used.some(item => item.role === 'base')
  const editLines = [
    zh ? '## 本次是改图：依据给出的图片生成这张参考图' : '## This is an edit: the reference image is made from the pictures given',
    ...used.map(item => item.label),
    hasBase
      ? (zh ? '提示词写成对图1的修改：写清改什么，其余保持图1原样；其他图只取它说明里的那部分，不带入它的其他内容。用「图1」「图2」这样的称呼指代各图。'
        : 'Write the prompt as an edit of image 1: say what changes and keep everything else as image 1 has it; take from each other picture only what its note says, nothing else of it. Name the pictures "image 1", "image 2".')
      : (zh ? '没有底图：依据资产描述画出这张参考图，各图只取它说明里的那部分。用「图1」「图2」这样的称呼指代各图。'
        : 'There is no base: draw the reference from the asset description, taking from each picture only what its note says. Name the pictures "image 1", "image 2".'),
    request ? `${zh ? '用户的要求' : 'What the person asked'}:\n${request}` : '',
  ].filter(Boolean).join('\n')
  // Everything the person said and the brief, with their sources, beside this edit's words (docs/design/agent-plaza/34 §5.7).
  const promptContext = [styleContextText(context.styleProfile, locale, 'image'), assetDescriptor(asset, variant, undefined, reference, layoutLine), callerContextText(input), editLines].filter(Boolean).join('\n\n')
  const pictures = await deps.attachmentReader.labeledImagesToUserContent(input.accountId, used.map(item => ({ label: item.label, mediaObjectId: item.mediaObjectId })), locale)
  const completion = await runProtocolCompletion(deps, { data: { chainKey, mode: 'edit_asset_image', inputs: used.length }, input, stepId: 'asset.edit.prompt' }, {
    buildRepairPrompt: (raw, errors) => [promptContext, `Invalid output:\n${raw}`, `Parser errors:\n${errors.map(error => `- ${error}`).join('\n')}`,
      'Rewrite the invalid output so it is exactly the JSON image plan required by the output protocol. No commentary.'].join('\n\n'),
    content: [{ type: 'text' as const, text: promptContext }, ...pictures],
    parse: parseAssetImagePlan,
    system,
  })
  if (!completion.value) throw protocolOutputFailure(completion, 'The model did not return a valid image plan for the edit.', { chainKey })
  const variants = normalizeImagePlan(asset.assetType, completion.value, { renderKey })
    .map(item => layout ? { ...item, framing: layout, tags: [...new Set([...item.tags, layout])] } : item)
  const item = compileAssetImagePlan({
    asset, capability, reference, revision: chainRunId(input), force: true, locale, targetVariant: variant, variants,
    inputs: used.map(entry => ({ mediaObjectId: entry.mediaObjectId, label: entry.label })),
    replacePrimary: intent.replace,
    ...(layoutLine ? { layoutLine } : {}),
    ...(context.styleProfile?.image ? { imageStyle: context.styleProfile.image } : {}),
  })
  if (inputs.length > used.length) item.report.issues.push({ code: 'image_inputs_truncated', severity: 'warning', params: { kept: used.length, given: inputs.length },
    message: `${inputs.length - used.length} pictures were left out: an edit takes at most ${used.length}.` })
  const planResult = await persistPlanResult(deps, { chainKey, generated: [{ generatedText: completion.raw, item, sourceText: promptContext }], input, sourceText: promptContext })
  const summary = zh
    ? `已规划「${asset.name} · ${variant.title}」的改图：${used.length} 张图片作为输入${hasBase ? '，以图1为底图' : ''}；${intent.replace ? '生成后替换当前主图（原图保留，可切回）' : '生成后作为候选，由你决定是否采用'}。`
    : `Planned an edit of "${asset.name} · ${variant.title}" from ${used.length} pictures${hasBase ? ', image 1 as the base' : ''}; ${intent.replace ? 'the result replaces the main image (the old one is kept)' : 'the result waits as a candidate for you to adopt'}.`
  return { ...planResult, parts: [...planResult.parts, { type: 'text', text: summary }] }
}
