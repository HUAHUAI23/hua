import { assetStyleRevision, type AssetImageOutdatedReason } from '@mina/contracts/modules/story-assets'
import { extractReferences } from '@mina/contracts/modules/agent/reference'
import type {
  CompileReport,
  PlanGraph,
  PlanItem,
  ProductionPlanMode,
} from '@mina/contracts/modules/agent/plan-graph'

import { createVideoCapabilityProbe } from './capability'
import { addAdjustment, addIssue, createCompileReport } from './compile-report'
import { compileTexts } from './compile-text'
import type { CompileShotInput, ParsedDuration, ResolvedPromptReference } from './compiler-types'
import { buildPlanItem, type GeneratedImageNodeSpec, type KeyframeNodeSpec } from './plan-graph-builder'
import { resolveReferences, unknownReferenceKeys } from './reference-resolver'
import { characterSheetLayout } from './image-frame'
import { applyStyleToPrompt } from './style-injection'
import { packReferenceSlots } from './slot-packer'
import { renderPromptTokens } from './token-renderer'
import { omittedVisualReferences } from './shot-fidelity'
import { NO_IMAGE_MEDIA, shotTextDigest, styleDigest } from '@mina/contracts/modules/series/shot-compile-inputs'

export interface CompileShotOutput {
  graph: PlanGraph
  item: PlanItem
  report: CompileReport
}

const fallbackChain: ProductionPlanMode[] = ['reference_images', 'first_frame', 'text_to_video']

const deriveMode = (
  input: CompileShotInput,
  visualCount: number,
): ProductionPlanMode => {
  // An opening still is only useful as an image the video reads.
  if (input.chainKey === 'production.single_shot' && input.envelope.plan && !input.envelope.keyframe) {
    return input.envelope.plan
  }
  return visualCount > 0 ? 'reference_images' : 'text_to_video'
}

/** Image inputs the video task itself consumes for a candidate mode. */
const videoImageCount = (mode: ProductionPlanMode, visualCount: number): number => {
  if (mode === 'text_to_video') {
    return 0
  }
  if (mode === 'first_frame') {
    return Math.min(visualCount, 1)
  }
  if (mode === 'first_last_frame') {
    return Math.min(visualCount, 2)
  }
  return visualCount
}

const resolveMode = (input: {
  audioCount: number
  capability: ReturnType<typeof createVideoCapabilityProbe>
  /** The length the shot asks for, when it names one. */
  duration?: ParsedDuration
  durationSeconds: number
  preferredMode: ProductionPlanMode
  report: CompileReport
  visualCount: number
}): ProductionPlanMode => {
  const candidates = input.preferredMode === 'reference_images'
    ? fallbackChain
    : input.preferredMode === 'first_last_frame'
      ? ['first_last_frame', 'first_frame', 'text_to_video'] satisfies ProductionPlanMode[]
      : input.preferredMode === 'first_frame'
        ? ['first_frame', 'text_to_video'] satisfies ProductionPlanMode[]
        : ['text_to_video'] satisfies ProductionPlanMode[]

  for (const candidate of candidates) {
    if (candidate !== 'text_to_video' && input.visualCount === 0) {
      continue
    }
    if (input.capability.canPrepareVideo({
      audioCount: input.audioCount,
      // The length the video will actually have in this mode: a requested length the model does
      // not offer is moved to the nearest one it does, so it must not rule the mode out here.
      durationSeconds: input.duration?.kind === 'seconds'
        ? input.capability.resolveDuration({ duration: input.duration, mode: candidate }).seconds
        : input.durationSeconds,
      imageCount: videoImageCount(candidate, input.visualCount),
      mode: candidate,
    })) {
      if (candidate !== input.preferredMode) {
        addAdjustment(input.report, 'mode_fallback', {
          from: input.preferredMode,
          to: candidate,
        })
      }
      return candidate
    }
  }

  addIssue(input.report, {
    code: 'no_supported_video_mode',
    message: 'No supported video input mode was available for this item.',
    params: {},
    severity: 'error',
  })
  return 'text_to_video'
}

interface GenerativeFallbackResult {
  generatedImageNodes: GeneratedImageNodeSpec[]
  refs: ResolvedPromptReference[]
}

/** Agent renders have separate, per-batch image authorization. Only a studio
 * compilation can add a new asset render to the video graph. */
export function shotCompilationProfile(profile: CompileShotInput['generationProfile'], delegated: boolean) {
  return delegated && profile.videoDefaults.characterImageFallback
    ? { ...profile, videoDefaults: { ...profile.videoDefaults, characterImageFallback: false } }
    : profile
}

/**
 * Each imageless asset gets one run-scoped image node; every shot that
 * needs the same ref points at that shared output.
 */
export const applyGenerativeAssetFallback = (
  refs: ResolvedPromptReference[],
  input: CompileShotInput,
  report: CompileReport,
  capability: Pick<ReturnType<typeof createVideoCapabilityProbe>, 'imageFrameRatio'>,
): GenerativeFallbackResult => {
  if (!input.generationProfile.videoDefaults.characterImageFallback) {
    return { generatedImageNodes: [], refs }
  }
  const texts = compileTexts(input.locale)
  const generatedImageNodes: GeneratedImageNodeSpec[] = []
  const fallbackRefs = new Set<string>()
  const fallbackNodeByRefKey = input.fallbackNodeByRefKey ?? new Map<string, string>()
  const mapped = refs.map((ref) => {
    if (ref.kind !== 'visual' || ref.source.type !== 'placeholder' || !ref.asset) {
      return ref
    }
    // A mismatched/missing view of an existing asset needs an explicit reference plan.
    if (ref.asset.images.length || ref.asset.variants.some(variant => !variant.isDefault && variant.refKey === ref.refKey)) return ref
    const existingNodeKey = fallbackNodeByRefKey.get(ref.refKey)
    const nodeKey = existingNodeKey ?? `fallback-image-${ref.refKey}`
    fallbackNodeByRefKey.set(ref.refKey, nodeKey)
    fallbackRefs.add(ref.refKey)
    const promptInput = {
      context: input.sourceText,
      ...(ref.asset.description ? { description: ref.asset.description } : {}),
      name: ref.asset.name,
    }
    const variant = ref.asset.variants.find((item) => item.refKey === ref.refKey)
      ?? ref.asset.variants.find((item) => item.isDefault)
    if (!existingNodeKey) {
      generatedImageNodes.push({
        ...(variant ? {
          assetBinding: {
            isPrimary: true,
            profile: { tags: ['generative-fallback'] },
            refKey: ref.asset.refKey,
            storyAssetId: ref.asset.id,
            variantId: variant.id,
          },
        } : {}),
        nodeKey,
        prompt: ref.asset.assetType === 'character'
          ? texts.characterImagePrompt({ ...promptInput, layout: characterSheetLayout(capability.imageFrameRatio) })
          : ref.asset.assetType === 'scene' ? texts.sceneImagePrompt(promptInput) : texts.propImagePrompt(promptInput),
        title: texts.imageNodeTitle({ title: ref.asset.name }),
      })
    }
    return {
      ...ref,
      source: {
        nodeKey,
        type: 'generated' as const,
      },
    }
  })
  if (fallbackRefs.size > 0) {
    report.blockedRefs = report.blockedRefs.filter((blocked) => !blocked.refKey || !fallbackRefs.has(blocked.refKey))
    for (const refKey of fallbackRefs) {
      addAdjustment(report, 'implicit_reference_added', { refKey })
    }
  }
  return { generatedImageNodes, refs: mapped }
}

const KEYFRAME_REF = 'keyframe'
const CONTINUATION_REF = 'prev'

const escapePattern = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * A reference whose asset has no image yet takes no image slot: the shot is compiled from the
 * images that exist, and the asset is carried by the prompt's words (its name stays, the token
 * goes). A placeholder slot would be dropped when the node lands on the canvas and leave every
 * later "image N" pointing at the wrong picture. The shot stays runnable and says what it lacks;
 * the ref is recorded so the shot reads as out of date once the image exists.
 */
const withoutImagelessReferences = (
  refs: ResolvedPromptReference[],
  text: string,
  input: Pick<CompileShotInput, 'locale'>,
  report: CompileReport,
): { refs: ResolvedPromptReference[]; text: string; imageless: string[] } => {
  const imageless = refs.filter(ref => ref.kind === 'visual' && ref.source.type === 'placeholder')
  if (!imageless.length) return { refs, text, imageless: [] }
  const keys = new Set(imageless.map(ref => ref.refKey))
  let rendered = text
  for (const ref of imageless) {
    const name = ref.asset?.name ?? ref.label
    const token = escapePattern(ref.refKey)
    rendered = rendered.replace(new RegExp(`${escapePattern(name)}\\s*@${token}\\b`, 'g'), name)
      .replace(new RegExp(`@${token}\\b`, 'g'), name)
    // Chinese has no spaces between words; the one left behind by the token goes with it.
    if (input.locale === 'zh-Hans') rendered = rendered.replace(new RegExp(`${escapePattern(name)}[ \\t]+(?=[\\u4e00-\\u9fff])`, 'g'), name)
    if (!report.issues.some(issue => issue.code === 'reference_without_image' && issue.params.refKey === ref.refKey)) addIssue(report, {
      code: 'reference_without_image', severity: 'warning', params: { refKey: ref.refKey },
      message: input.locale === 'zh-Hans'
        ? `${name} 还没有参考图，本镜按文字生成；出图后重新编译即可锁定外观。`
        : `${name} has no reference image yet, so this shot is rendered from its words; recompile once the image exists to lock its look.`,
    })
  }
  report.blockedRefs = report.blockedRefs.filter(blocked => blocked.expectedKind !== 'image' || !blocked.refKey || !keys.has(blocked.refKey))
  return { refs: refs.filter(ref => !keys.has(ref.refKey) || ref.source.type !== 'placeholder'), text: rendered, imageless: [...keys] }
}

const outdatedWords: Record<'zh-Hans' | 'en', Record<AssetImageOutdatedReason, string>> = {
  'zh-Hans': { style: '风格', description: '描述', population: '人物/人群设定', view: '视角' },
  en: { style: 'style', description: 'description', population: 'population', view: 'view' },
}

/**
 * A bound image older than its state (an earlier style or description) stays bound: it still shows
 * who or what the state is. What is older about it is said, so the writer, the agent and the
 * person decide whether a new image is worth making (docs/design/agent-plaza/35).
 */
const reportOutdatedImages = (refs: ResolvedPromptReference[], input: Pick<CompileShotInput, 'locale'>, report: CompileReport): void => {
  for (const ref of refs) {
    if (ref.kind !== 'visual' || ref.source.type !== 'media_object' || !ref.imageOutdated?.length) continue
    if (report.issues.some(issue => issue.code === 'reference_image_outdated' && issue.params.refKey === ref.refKey)) continue
    const zh = input.locale === 'zh-Hans'
    const words = ref.imageOutdated.map(reason => outdatedWords[zh ? 'zh-Hans' : 'en'][reason]).join(zh ? '、' : ', ')
    addIssue(report, {
      code: 'reference_image_outdated', severity: 'warning',
      params: { refKey: ref.refKey, mediaObjectId: ref.source.mediaObjectId, reasons: ref.imageOutdated.join(',') },
      message: zh
        ? `${ref.label}（@${ref.refKey}）绑定的图是在${words}改动之前生成的；本镜仍使用这张图。`
        : `${ref.label} (@${ref.refKey}) is bound to an image made before its ${words} changed; this shot still uses it.`,
    })
  }
}

/**
 * The shot's opening still, when the production model wrote one: its own still-frame prompt,
 * whose @refs (the pure scene, the people) become the image node's inputs. The video then reads
 * the still as image 1. Whether a shot needs one is the model's call; nothing here second-guesses it.
 */
const compileKeyframe = (
  input: CompileShotInput,
  capability: ReturnType<typeof createVideoCapabilityProbe>,
  report: CompileReport,
): KeyframeNodeSpec | undefined => {
  const keyframe = input.envelope.keyframe
  if (!keyframe) return undefined
  const texts = compileTexts(input.locale)
  const resolved = resolveReferences({
    report,
    styleRevision: assetStyleRevision(input.styleProfile?.image),
    ...(input.shotId ? { shotId: input.shotId } : {}),
    ...(input.episodeUsagesByAssetId ? { episodeUsagesByAssetId: input.episodeUsagesByAssetId } : {}),
    storyAssets: input.storyAssets,
    text: keyframe.prompt,
    ...(input.uploads ? { uploads: input.uploads } : {}),
  })
  const generated = applyGenerativeAssetFallback(resolved.promptRefs, input, report, capability)
  const described = withoutImagelessReferences(generated.refs, resolved.text, input, report)
  const fallback = { ...generated, refs: described.refs }
  reportOutdatedImages(fallback.refs, input, report)
  const packed = packReferenceSlots(fallback.refs.filter(ref => ref.kind === 'visual'), {
    maxAudios: 0,
    maxImages: capability.maxImageInputs,
    maxVideos: 0,
  }, report)
  if (resolved.promptRefs.length > 0 && capability.maxImageInputs === 0) {
    addIssue(report, { code: 'keyframe_image_inputs_unsupported', severity: 'warning', params: {},
      message: 'The image model takes no image inputs, so the keyframe is drawn from its prompt alone.' })
  }
  const rendered = renderPromptTokens(described.text, packed, input.locale)
  const framed = capability.videoAspectRatio && !capability.imageDrawsVideoFrame
    ? `${rendered.prompt}\n\n${texts.keyframeFrameLine({ aspectRatio: capability.videoAspectRatio })}`
    : rendered.prompt
  report.keyframe = keyframe.reason ? { reason: keyframe.reason.slice(0, 1_000) } : {}
  return {
    generatedImageNodes: fallback.generatedImageNodes,
    key: `${input.itemKey}-keyframe`,
    packed,
    prompt: applyStyleToPrompt(framed, input.styleProfile?.image, report, 'image'),
    promptMentions: rendered.mentions,
    title: texts.keyframeNodeTitle({ title: input.title }),
  }
}

export const compileShot = (input: CompileShotInput): CompileShotOutput => {
  const report = createCompileReport()
  const capability = createVideoCapabilityProbe(input.modelRegistry, input.generationProfile)
  const texts = compileTexts(input.locale)
  const unknownSourceRefs = new Set(unknownReferenceKeys(input.sourceText, input.storyAssets, input.uploads))
  // A stale ref in the storyboard (a renamed or removed asset) is reported, never fatal: the
  // generated prompt is what runs, and the model was told to choose by meaning instead.
  for (const refKey of unknownSourceRefs) {
    addIssue(report, {
      code: 'source_reference_stale',
      message: input.locale === 'zh-Hans'
        ? `源分镜引用 @${refKey} 已不在资产清单中（可能已改名或删除）。`
        : `The storyboard ref @${refKey} no longer exists in the asset scope (it may have been renamed or removed).`,
      params: { refKey },
      severity: 'warning',
    })
  }
  // A ref written with its type prefix twice is read as the key it names; the reading is a fact, not a warning.
  for (const reference of extractReferences(input.sourceText)) {
    if (!reference.written || unknownSourceRefs.has(reference.refKey)) continue
    addIssue(report, {
      code: 'source_reference_normalized',
      message: input.locale === 'zh-Hans'
        ? `分镜写的 ${reference.written} 已按 ${reference.token} 解析。`
        : `The storyboard's ${reference.written} was read as ${reference.token}.`,
      params: { written: reference.written, refKey: reference.refKey },
      severity: 'info',
    })
  }
  for (const warning of input.warnings ?? []) addIssue(report, warning)
  for (const refKey of omittedVisualReferences(input.envelope, input.sourceText, input.storyAssets).filter(ref => !unknownSourceRefs.has(ref))) {
    addIssue(report, {
      code: 'source_reference_omitted',
      message: input.locale === 'zh-Hans'
        ? `原分镜引用 ${refKey} 未在生成提示词中重复出现；本次未自动猜测替代素材。`
        : `The source reference ${refKey} was omitted from the generated prompt; no replacement was inferred.`,
      params: { refKey },
      severity: 'warning',
    })
  }
  const keyframe = compileKeyframe(input, capability, report)
  // @keyframe names the still; without one the token means nothing and is dropped. @prev, the last
  // frame of the unit this one continues, likewise.
  const continuation = input.continuation
  const roleLine = [
    continuation && !/@prev\b/.test(input.envelope.body) ? texts.continuationRoleLine() : '',
    keyframe && !/@keyframe\b/.test(input.envelope.body) ? texts.keyframeRoleLine() : '',
  ].filter(Boolean).map(line => `${line}\n\n`).join('')
  let body = `${roleLine}${input.envelope.body}`
  if (!keyframe) body = body.replace(/\s*@keyframe\b/g, '')
  if (!continuation) body = body.replace(/\s*@prev\b/g, '')
  const resolved = resolveReferences({
    report,
    styleRevision: assetStyleRevision(input.styleProfile?.image),
    ...(input.shotId ? { shotId: input.shotId } : {}),
    ...(input.episodeUsagesByAssetId ? { episodeUsagesByAssetId: input.episodeUsagesByAssetId } : {}),
    storyAssets: input.storyAssets,
    text: body,
    ...(input.uploads ? { uploads: input.uploads } : {}),
  })
  const generated = applyGenerativeAssetFallback(resolved.promptRefs, input, report, capability)
  const described = withoutImagelessReferences(generated.refs, resolved.text, input, report)
  const fallback = { ...generated, refs: described.refs }
  reportOutdatedImages(fallback.refs, input, report)
  // A continuation is image 1, the keyframe next, then the shot's own references.
  const refs: ResolvedPromptReference[] = [
    ...(continuation ? [{ firstStart: -2, kind: 'visual' as const, label: texts.continuationLabel({ label: continuation.label }), refKey: CONTINUATION_REF,
      source: { type: 'shot_output' as const, shotId: continuation.shotId } }] : []),
    ...(keyframe ? [{ firstStart: -1, kind: 'visual' as const, label: keyframe.title, refKey: KEYFRAME_REF, source: { type: 'generated' as const, nodeKey: keyframe.key } }] : []),
    ...fallback.refs,
  ]
  const packed = packReferenceSlots(refs, {
    maxAudios: capability.maxAudios,
    maxImages: capability.maxImages,
    maxVideos: capability.maxVideos,
  }, report)
  const initialMode = deriveMode(input, packed.visuals.length)
  const requestedDurationSeconds = input.envelope.duration?.kind === 'seconds'
    ? input.envelope.duration.seconds
    : capability.defaultDurationSeconds
  const mode = resolveMode({
    audioCount: packed.audios.length,
    capability,
    ...(input.envelope.duration ? { duration: input.envelope.duration } : {}),
    durationSeconds: requestedDurationSeconds,
    preferredMode: initialMode,
    report,
    visualCount: packed.visuals.length,
  })
  if (mode !== 'reference_images') {
    // After a fallback the video consumes fewer images than were packed
    // (e.g. reference_images -> first_frame); drop the overflow so slot
    // names stay unique and strip their prompt tokens. A keyframe, being
    // image 1, is what a first-frame model keeps.
    const videoVisualCap = videoImageCount(mode, packed.visuals.length)
    if (packed.visuals.length > videoVisualCap) {
      const removed = packed.visuals.splice(videoVisualCap)
      for (const ref of removed) {
        addAdjustment(report, 'reference_cap_truncated', { refKey: ref.refKey })
        packed.truncatedRefs.push({
          ...(ref.asset ? { asset: ref.asset } : {}),
          firstStart: ref.firstStart,
          kind: 'visual',
          label: ref.label,
          ...(ref.mediaObjectId ? { mediaObjectId: ref.mediaObjectId } : {}),
          refKey: ref.refKey,
          source: ref.source,
        })
      }
    }
  }
  const duration = capability.resolveDuration({
    ...(input.envelope.duration ? { duration: input.envelope.duration } : {}),
    mode,
  })
  if (duration.adjusted && input.envelope.duration?.kind === 'seconds') {
    addAdjustment(report, 'duration_clamped', {
      from: input.envelope.duration.seconds,
      to: duration.seconds,
    })
  }
  report.durationSeconds = duration.seconds
  report.mode = mode

  // A video that ends up reading no image (a text-only fallback) has no use for the still.
  const keyframeUsed = Boolean(keyframe && packed.visuals.some(ref => ref.refKey === KEYFRAME_REF))
  if (keyframe && !keyframeUsed) {
    delete report.keyframe
    addIssue(report, { code: 'keyframe_unused', severity: 'warning', params: { mode },
      message: 'The video model takes no image in this mode, so the keyframe was not planned.' })
  }
  const continued = Boolean(continuation && packed.visuals.some(ref => ref.refKey === CONTINUATION_REF))
  if (continuation && !continued) addIssue(report, { code: 'continuation_unused', severity: 'warning', params: { mode, shotId: continuation.shotId },
    message: 'The video model takes no image in this mode, so the previous shot\'s last frame is not an input; the shot renders as a cut.' })
  const keptRoles = [
    continued && !/@prev\b/.test(input.envelope.body) ? texts.continuationRoleLine() : '',
    keyframeUsed && !/@keyframe\b/.test(input.envelope.body) ? texts.keyframeRoleLine() : '',
  ].filter(Boolean).map(line => `${line}\n\n`).join('')
  let promptText = `${keptRoles}${described.text.slice(roleLine.length)}`
  if (!continued) promptText = promptText.replace(/\s*@prev\b/g, '')
  if (!keyframeUsed) promptText = promptText.replace(/\s*@keyframe\b/g, '')
  const rendered = renderPromptTokens(promptText, packed, input.locale)
  const prompt = applyStyleToPrompt(rendered.prompt, input.styleProfile?.video, report, 'video')
  const imageStyle = input.styleProfile?.image
  const fallbackNodes = [...fallback.generatedImageNodes, ...(keyframeUsed ? keyframe?.generatedImageNodes ?? [] : [])]
    .filter((node, index, nodes) => nodes.findIndex(other => other.nodeKey === node.nodeKey) === index)
  const generatedImageNodes = imageStyle
    ? fallbackNodes.map((node) => ({
        ...node,
        prompt: applyStyleToPrompt(node.prompt, imageStyle, report, 'image'),
      }))
    : fallbackNodes
  const fixedOwner = (ref: typeof resolved.promptRefs[number]) => {
    const picture = ref.asset?.images.find(image => image.refKey === ref.refKey)
    return picture && ref.asset ? { assetId: ref.asset.id, variantId: picture.variantId } : {}
  }
  const compileRefs = [...new Map([
    ...resolved.promptRefs.flatMap(ref => ref.mediaObjectId && ref.kind === 'visual'
      ? [[`${ref.refKey}:${ref.mediaObjectId}`, { ref: ref.refKey, media: ref.mediaObjectId, ...fixedOwner(ref) }] as const] : []),
    // Compiled without an image: once one exists, the shot reads as out of date.
    ...described.imageless.map(refKey => [`${refKey}:${NO_IMAGE_MEDIA}`, { ref: refKey, media: NO_IMAGE_MEDIA }] as const),
  ]).values()].slice(0, 64)
  const item = buildPlanItem({
    capability,
    durationSeconds: duration.seconds,
    generatedImageNodes,
    groupTitle: input.title,
    itemKey: input.itemKey,
    ...(keyframe && keyframeUsed ? { keyframe } : {}),
    locale: input.locale,
    mode,
    packed,
    prompt,
    promptMentions: rendered.mentions,
    report,
    title: input.title,
  })

  if (input.sourceShot) {
    const style = styleDigest(input.styleProfile)
    item.compileInputs = { shot: shotTextDigest(input.sourceShot), refs: compileRefs, ...(style ? { style } : {}),
      ...(continued ? { continues: continuation!.shotId } : {}) }
  }

  return {
    graph: {
      items: [item],
    },
    item,
    report,
  }
}
