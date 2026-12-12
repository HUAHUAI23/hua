import { continuationFirstFrameOnly, createVideoCapabilityProbe } from '../../../compiler/capability'
import { taskKnowledgeFacts, withTargetKnowledge, knowledgeTargetKey } from '../../../core/runtime/knowledge-context'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { ChatDocumentPart } from '@mina/contracts/modules/chat'
import { boundShotVideoNode, documentShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'
import { ClassifiedChatAssistantError, toClassification } from '../../../../chat/chat-error-classifier'
import { assertModelOutputSize } from '../../../../../lib/ai/model-errors'
import { ensureStoryboardShotIds, mergeStoryboardByShotId, parseStoryboardProtocol as parseStoryboardDraft } from '@mina/contracts/modules/series/storyboard-protocol'
import { spliceDocumentSelection } from '@mina/contracts/modules/diff/splice'
import { repairStoryboardShotIds } from '@mina/contracts/modules/series/storyboard-edit'

import { compileTexts } from '../../../compiler/compile-text'
import { parseStoryboardProtocol } from '../../../compiler/envelope-parser'
import type { ChainExecutor, ChainModule, ChainRuntimeDeps, WorkflowCanvasView } from '../../../core/chain-module'
import { storyboardAuxiliaryBindings, storyboardNodeFingerprint } from '@mina/contracts/modules/series/storyboard-video-sync'
import { createStoryboardVideoExecutor } from '../../production/storyboard-to-video/chain'
import { referenceBriefFor } from '../../../core/context/reference-brief'
import {
  buildChainContext,
  episodeScopedAssets,
  styleContextText,
} from '../../../core/context/chain-context'
import { buildDocumentRunFrame } from '../../../core/context/document-run-frame'
import { videoGenerationContextText } from '../../../core/context/video-generation-context'
import { ASSET_INDEX_LIMIT, renderAssetCatalog, selectAssetContext } from '../../../core/context/select-asset-context'
import { assetStyleRevision } from '@mina/contracts/modules/story-assets'
import { assembleSystemForChain } from '../../../core/prompting/assemble-prompt'
import { MAX_DOCUMENT_TEXT_CHARS, streamChainText } from '../../../core/runtime/llm-stream'
import { configuredChainModelMessages, latestUserText, runLocale } from '../../../core/runtime/messages'
import { parseWithRepair } from '../../../core/runtime/protocol-completion'
import { storyboardWritingPrompts as prompts } from './prompt'
import { createStoryboardRepair } from './storyboard-repair'
import { appendQualityReview } from '../../../core/runtime/quality-review'
import { storyboardReviewSnapshot } from '../../../core/runtime/quality-review-snapshots'
import { storyboardImageMessages, storyboardRequestImages } from '../../shared/storyboard-images'
import { storyboardContinuityText } from '@mina/contracts/modules/series/shot-continuity-facts'

/**
 * How a storyboard follows a reference: its shots stay generation units that may hold several
 * compositions, and each one names the reference shots it follows, which the compiler reads.
 */
const referenceStoryboardStandard = {
  zh: [
    '按参考片写分镜时：参考片的镜头是机位镜头，本分镜的每个 #shot 仍是一个生成单元，可以按参考片的切镜节奏包含多个构图并以硬切相接；单元的总时长服从模型范围。每个 #shot 正文的第一行写「参考镜头: R起–R止」，列出该单元复刻的参考镜头（不复刻任何参考镜头的单元不写这一行）。参考镜头里观察到的机位、焦段与景深、光、动作、表情与身体、群像、视线与时长比例，是对应构图的事实来源；人选择跟随的层和用户原话说明哪些沿用、哪些改，本片的内容、人物与台词来自文案与资产，参考片的出场按上面的替换关系处理。',
    '标着「接上一镜，同一连续镜头」的参考片段，在原片里与上一片段是同一个不间断的镜头，中间没有剪辑点；机位从哪里出发、经过什么、停在哪里，是这个镜头的事实。',
    '标着「后期图形画面，新片不生成」的参考片段（字卡、界面页、片尾卡、黑场）和参考片的画面文字不写进分镜：本片只生成拍摄画面，剪辑包装由用户后期添加。图形里交代的信息，文案用得上时已在台词或画面里，不另做画面；标着「画面静止」的拍摄画面按一个不动或极慢的构图写。图形里的人像不写成出场人物。',
    '目标时长是要接近的目标；参考片里图形占的时长不靠生成画面来填，内容装完后实际总时长与目标的差距在回复里说明。',
  ].join('\n'),
  en: [
    'When the storyboard follows a reference: the reference\'s shots are camera shots, while each #shot here stays a generation unit that may hold several compositions joined by hard cuts at the reference\'s cutting rhythm; a unit\'s length stays within the model\'s range. The first line of each #shot body is "Reference shots: Rfirst–Rlast", naming the reference shots that unit follows (a unit that follows none has no such line). What was observed in a reference shot (camera position, lens and focus, light, action, faces and bodies, crowd, eyelines, share of time) is the source of fact for its composition; the layers the person chose and their own words say what is kept and what changes, this video\'s content, people and lines come from its script and assets, and the reference\'s cast is replaced as stated above.',
    'Reference pieces marked "continues the shot before" are, in the original, one unbroken shot with the piece before, with no cut between them; where the camera starts, what it passes and where it stops are facts of that shot.',
    'Reference pieces marked "graphic added in the edit, not made in the new video" (cards, interface pages, end cards, black) and the reference\'s on-screen words are left out of the storyboard: this video makes filmed picture only, and the person adds the edit\'s graphics later. What a graphic told is already in the lines or the picture when the script needs it, and gets no picture of its own; a filmed piece marked "picture stands still" is written as one composition that does not move, or barely. The faces in a graphic never become cast.',
    'The target length is a target to approach; time the reference spends on graphics is not filled with generated picture, and once the content is in, the reply states how far the total is from the target.',
  ].join('\n'),
} as const

const chainKey = 'writing.storyboard' as const

const definition: ChainModule['definition'] = {
    contextNeeds: {
      canvasNodes: true,
      attachments: true,
      // The episode script is the storyboard's source; the current
      // storyboard rides in implicitly whenever the run targets it,
      // which is what makes conversational refinement iterate.
      documents: { episodeScript: true },
      generationProfile: true,
      // Scoped to this chain's own turns below: what matters on a
      // re-run is what the user said about the last storyboard, not
      // what was said while extracting assets.
      history: true,
      storyAssets: true,
      styleProfile: true,
      reference: true,
    },
    descriptionMessageKey: 'agent_chain_writing_storyboard_description',
    family: 'writing',
    key: 'writing.storyboard',
    resultKind: 'text',
    titleMessageKey: 'agent_chain_writing_storyboard_title',
}

/** Assets shown with states and images; lower-ranked ones fall back to the name index. */
const STORYBOARD_CATALOG_LIMIT = 60

/** A model the registry does not know (a custom one) simply has no stated range. */
const videoDurationRange = (deps: ChainRuntimeDeps, profile: Parameters<typeof createVideoCapabilityProbe>[1]): { min: number; max: number } | undefined => {
  try { return createVideoCapabilityProbe(deps.modelRegistry, profile).durationRange() } catch { return undefined }
}
/** Whether the video model takes any image, so a continuation can open on the last frame it continues; unknown for a custom model. */
const videoTakesImages = (deps: ChainRuntimeDeps, profile: Parameters<typeof createVideoCapabilityProbe>[1]): boolean | undefined => {
  try { return createVideoCapabilityProbe(deps.modelRegistry, profile).maxImages > 0 } catch { return undefined }
}
const videoFirstFrameOnly = (deps: ChainRuntimeDeps, profile: Parameters<typeof createVideoCapabilityProbe>[1]): boolean | undefined => {
  try { return continuationFirstFrameOnly(createVideoCapabilityProbe(deps.modelRegistry, profile)) } catch { return undefined }
}

export const createStoryboardWritingExecutor = (deps: ChainRuntimeDeps, forceVideo = false, initialCanvas?: WorkflowCanvasView, historyChainKey: ChainKey = chainKey): ChainExecutor => async (input, onDelta) => {
    const locale = runLocale(input)
    const texts = compileTexts(locale)
    const system = await assembleSystemForChain(deps, input, chainKey, prompts)
    const messages = await configuredChainModelMessages(deps, input, {
      chainKey: historyChainKey,
      defaultHistoryEnabled: storyboardWritingChain.definition.contextNeeds.history,
      // The current storyboard is injected as a labelled document
      // below; history keeps the instructions, not the drafts.
      documentParts: 'reference',
      includeAttachments: !storyboardRequestImages(input).length,
      scopeToChain: true,
    })
    messages.push(...await storyboardImageMessages(deps, input))
    // The asset context is what makes the reference grammar usable here:
    // the chain is told it may emit @refs, and this is the only place it
    // learns which ones exist.
    const context = await buildChainContext(deps, input, storyboardWritingChain.definition.contextNeeds)
    // Keep the selection-time binding baseline across the writing/production hops.
    // A node deleted or rebound between them must conflict, never be recreated.
    if (initialCanvas) { context.canvasNodes = initialCanvas.nodes; context.canvasShotBindings = initialCanvas.shotBindings }
    if (forceVideo) {
      const imageIds = new Set(storyboardRequestImages(input).map(image => image.mediaObjectId))
      context.uploads = context.uploads.filter(upload => !imageIds.has(upload.mediaObjectId))
    }
    const assetContext = selectAssetContext({
      // This episode's cast, not the whole series: a storyboard that
      // can name every character of every episode invents crossovers.
      assets: episodeScopedAssets(context, `${latestUserText(input.history)}\n\n${context.documents.storyboard?.content ?? ''}`),
      focusText: latestUserText(input.history),
      limit: ASSET_INDEX_LIMIT,
      locale,
      mode: 'index',
      uploads: context.uploads,
    })
    // The best-ranked assets are shown with their states and image
    // descriptions, so a shot can choose the right state and the right
    // image (angle, close-up, keyframe) instead of a bare name.
    const catalogIds = assetContext.assets.slice(0, STORYBOARD_CATALOG_LIMIT).map(asset => asset.id)
    const catalogAssets = await context.hydrateAssets(catalogIds)
    const assetText = renderAssetCatalog(assetContext.assets, catalogAssets, locale, context.uploads, {
      episodeUsagesByAssetId: context.episodeUsagesByAssetId,
      styleRevision: assetStyleRevision(context.styleProfile?.image),
    })
    const documentFrame = buildDocumentRunFrame(context.documents, input, locale, context.revisionBase)
    const intent = input.run?.runIntent
    // A revision that starts from an earlier version merges into that version; the result is still
    // written as the next version of the current one.
    const draftSource = context.revisionBase?.content ?? documentFrame.targetDocument?.content
    const currentDraft = documentFrame.targetDocument && draftSource !== undefined
      ? parseStoryboardDraft(draftSource)
      : undefined
    const fullRevision = intent?.mode === 'revise' && documentFrame.writeScope.kind === 'full'
    const targetIds = intent?.mode === 'revise' ? intent.targetIds : undefined
    // The caller declared a re-division: the earlier shots are not kept for their own sake.
    const redivide = (intent?.mode === 'write_episode_storyboard' || intent?.mode === 'generate') && intent.redivide === true
    const storyboardError = (reason: string, repairAttempts = 0) => new ClassifiedChatAssistantError({
      ...toClassification('CHAT_ASSISTANT_RESPONSE_FAILED', reason),
      origin: 'application',
      message: reason,
      messageKey: 'chat_error_storyboard_validation',
      params: { reason: reason.slice(0, 800), ...(repairAttempts ? { repairAttempts } : {}) },
      retryable: true,
      automaticRetryable: false,
    })
    const differentialRevision = fullRevision && currentDraft?.ok === true
    const recoveringDraft = documentFrame.writeScope.kind === 'full' && currentDraft?.ok === false
    // A scoped row action must never become a whole-document recovery.
    if (fullRevision && targetIds && !differentialRevision) {
      throw storyboardError(locale === 'zh-Hans'
        ? '当前分镜格式不完整，无法只修改指定镜头。请先修复分镜格式，再补写这一镜。'
        : 'The storyboard is incomplete. Repair its format before revising an individual shot.')
    }
    const recoveryIds = recoveringDraft
      ? [...new Set((draftSource ?? documentFrame.targetDocument!.content).match(/\bsh_[a-z0-9]{4,8}\b/g) ?? [])]
      : []
    const documentsText = documentFrame.contextText
    const styleText = styleContextText(context.styleProfile, locale, 'video')
    const videoContext = context.generationProfile
      ? videoGenerationContextText(context.generationProfile.videoDefaults, locale, videoDurationRange(deps, context.generationProfile))
      : undefined
    const referenceText = context.reference ? referenceBriefFor(context.reference, locale) : ''
    // Shot continuity (docs/design/agent-plaza/36): facts and the format, only while it is on.
    const continuityText = context.generationProfile && context.generationProfile.shotContinuity !== false
      ? storyboardContinuityText(locale, { maxSeconds: videoDurationRange(deps, context.generationProfile)?.max, reference: Boolean(context.reference),
        takesImages: videoTakesImages(deps, context.generationProfile), firstFrameOnly: videoFirstFrameOnly(deps, context.generationProfile) })
      : undefined
    // The episode's length is the producer's fact; what to do about a gap is the writer's judgement.
    const targetSeconds = context.episode?.durationTargetSeconds
    const targetText = targetSeconds
      ? locale === 'zh-Hans' ? `本集目标时长：${targetSeconds} 秒。` : `This episode's target length: ${targetSeconds} seconds.`
      : undefined
    const contextMessages = [
      ...(documentsText ? [{ content: documentsText, role: 'user' as const }] : []),
      ...(targetText ? [{ content: targetText, role: 'user' as const }] : []),
      ...(styleText ? [{ content: styleText, role: 'user' as const }] : []),
      ...(referenceText ? [{ content: `${referenceText}\n\n${referenceStoryboardStandard[locale === 'zh-Hans' ? 'zh' : 'en']}`, role: 'user' as const }] : []),
      ...(videoContext ? [{ content: videoContext, role: 'user' as const }] : []),
      ...(continuityText ? [{ content: continuityText, role: 'user' as const }] : []),
      ...(assetText ? [{ content: assetText, role: 'user' as const }] : []),
      ...(context.canvasNodes?.length ? [{ role: 'user' as const, content: [
        'Existing video prompts by stable shot ID. Target prompts describe the current state; neighboring prompts are continuity references only. Do not copy neighboring dialogue or change unselected shots.',
        JSON.stringify(documentFrame.targetDocument ? [...documentShotBindings(context.canvasShotBindings ?? {}, documentFrame.targetDocument.id).keys()]
          .flatMap(shotId => {
            const node = boundShotVideoNode(context.canvasNodes ?? [], context.canvasShotBindings ?? {}, { documentId: documentFrame.targetDocument!.id, shotId })
            return node ? [{ shotId, prompt: node.data.config.task?.prompt }] : []
          }) : []),
      ].join('\n') }] : []),
      ...(differentialRevision
        ? [{
            content: locale === 'zh-Hans'
              ? '这是差量修订。只返回实际改动的 #shot 块，必须原样保留每块已有的 [sh_xxxx]；不要返回未改镜头或解释。返回的每一块是这一镜修订后的完整正文：没改的部分照原样写出，不用“其他保持不变”之类的说明代替。'
              : 'This is a differential revision. Return only changed #shot blocks, preserving each existing [sh_xxxx] exactly. Do not return unchanged shots or commentary. Each block returned is the whole revised shot: what did not change is written out as it was, never replaced by a note that the rest stays the same.',
            role: 'user' as const,
          }]
        : []),
      ...(targetIds ? [{ role: 'user' as const, content: locale === 'zh-Hans'
        ? `仅修改这些镜头：${targetIds.join(', ')}。保留目标 ID；台词过长时允许在目标块紧后拆出续镜，续镜使用新的 [sh_xxxx]。不得修改其他镜头。镜号只使用整数，不得用 3a、3.1 等形式，最终顺序由系统重排。`
        : `Revise only these shots: ${targetIds.join(', ')}. Keep target IDs. If timing requires splitting, place continuations with fresh [sh_xxxx] IDs immediately after the target. Do not change other shots. Use integer shot numbers, never 3a or 3.1; the system renumbers them.` }] : []),
      ...(documentFrame.writeScope.kind === 'full' && !differentialRevision
        ? [{
            content: recoveringDraft && draftSource?.trim()
              ? locale === 'zh-Hans'
                ? '当前分镜草稿格式损坏，不能进行差量合并。结合本集剧本与用户要求修复草稿，返回完整分镜表，包括未改动的镜头；保留现有内容、顺序及可识别的 [sh_xxxx]，不得只返回改动块或丢弃格式损坏的片段。'
                : 'The current storyboard draft is malformed and cannot be merged differentially. Repair it using the episode script and user request. Return the complete storyboard, including unchanged shots. Preserve existing content, order and identifiable [sh_xxxx] IDs; do not return only changed blocks or discard malformed passages.'
              : locale === 'zh-Hans'
                ? redivide
                  ? '这是重新划分：根据本集剧本与用户要求，按新的划分重写完整分镜表，返回所有 #shot 块。旧版的镜头数量和时长不作依据；延续旧镜头内容的单元沿用其中一个 [sh_xxxx]，被合并或删去的旧镜头不再出现。'
                  : '根据本集剧本与用户要求生成完整分镜表，返回所有 #shot 块，不要只返回差量。当前分镜为空或本次要求完整生成，不依赖旧分镜格式。对应原有镜头时沿用其 [sh_xxxx]。'
                : redivide
                  ? 'This is a re-division: rewrite the complete storyboard on the new division from the episode script and user request, returning all #shot blocks. The old count and lengths are not a basis; a unit that continues earlier shots keeps one of their [sh_xxxx] IDs, and earlier shots merged away or dropped do not appear.'
                  : 'Generate the complete storyboard from the episode script and user request. Return all #shot blocks, not a differential. The current draft is empty or this run requests full generation; do not depend on its format. Keep existing [sh_xxxx] IDs for corresponding shots.',
            role: 'user' as const,
          }]
        : []),
    ]
    // The storyboard protocol is human-readable prose, so tokens
    // stream into the message like any writing chain; the finished
    // text is then promoted to a document part.
    const knowledgeSource = context.documents.episodeScript?.content ?? documentFrame.contextText ?? latestUserText(input.history)
    const storyboardDeps = await withTargetKnowledge(deps, input, taskKnowledgeFacts(input, { stage: 'storyboard', targetKey: knowledgeTargetKey('scene', `${context.documents.episodeScript?.id ?? 'source'}:${knowledgeSource}:${targetIds?.join(',') ?? 'initial'}`), sourceText: knowledgeSource, chainKey,
      ...(context.generationProfile?.videoDefaults.model ? { modelId: context.generationProfile.videoDefaults.model } : {}),
      ...(targetIds ? { allowedFields: targetIds.map(id => `shot:${id}`) } : {}),
    }), system + JSON.stringify([...contextMessages, ...messages]))
    const generated = await streamChainText(storyboardDeps, input, {
      data: { chainKey },
      messages: [...contextMessages, ...messages],
      onText: (delta, streamedText) => onDelta({ delta, text: streamedText }),
      purpose: 'generate',
      stepId: 'chain.generate',
      system,
    })
    // Deterministic id backfill: a model that forgot stable shot ids
    // never breaks the pipeline, and preserved ids are what keep canvas
    // bindings alive across conversational re-edits.
    let fallback = generated
    let overlong: Array<{ shotId?: string; index: number; message: string }> = []
    const mergeDraft = (raw: string) => differentialRevision && documentFrame.targetDocument
      ? mergeStoryboardByShotId(draftSource ?? documentFrame.targetDocument.content, raw, targetIds, { allowTargetedSplits: true })
      : undefined
    if (documentFrame.writeScope.kind !== 'selection') {
      // Ids a repair must not lose. A whole rewrite keeps every earlier shot, so a shot the model
      // dropped by accident is restored; a re-division the caller declared (`redivide`) may merge
      // earlier shots away instead (docs/design/agent-plaza/15), their canvas videos left unbound.
      const initialIds = [...new Set([
        ...(targetIds ?? parseStoryboardProtocol(generated).value?.flatMap(shot => shot.shotId ? [shot.shotId] : []) ?? []),
        ...(!differentialRevision && !redivide ? currentDraft?.value?.flatMap(shot => shot.shotId ? [shot.shotId] : []) ?? [] : []),
        ...recoveryIds,
      ])]
      const repair = createStoryboardRepair({
        raw: generated, locale,
        model: context.generationProfile?.videoDefaults.model ?? '',
        defaultDurationSeconds: context.generationProfile?.videoDefaults.defaultDurationSeconds,
        requiredIds: initialIds,
        reservedIds: currentDraft?.value?.flatMap(shot => shot.shotId ? [shot.shotId] : []) ?? [],
        recoveryDraft: recoveringDraft ? draftSource ?? documentFrame.targetDocument!.content : undefined,
        validateDraft: raw => {
          const merge = mergeDraft(raw)
          return merge?.outcome === 'invalid' ? merge.errors.map(error => `shot.merge: ${error.message}`) : []
        },
      })
      const checked = await parseWithRepair(storyboardDeps, { input, stepId: 'storyboard.timing.repair', data: { chainKey } }, {
        raw: generated, system, historyMessages: [...contextMessages, ...messages],
        parse: repair.parse, buildRepairPrompt: repair.buildRepairPrompt,
      })
      if (checked.value) fallback = checked.value
      else {
        const best = repair.bestDraft
        if (!best) throw storyboardError(checked.errors.join('; ').slice(0, 1_000), repair.attempts)
        // The writing is kept; only the shots still over the model's limit are named.
        fallback = best.content
        overlong = best.overlong
      }
    }
    const differential = mergeDraft(fallback)
    if (differential?.outcome === 'invalid') {
      throw storyboardError(differential.errors.map((error) => error.message).join(' '))
    }
    const withIds = documentFrame.writeScope.kind === 'selection'
      ? fallback
      : differential?.outcome === 'merged'
        ? differential.content
        : ensureStoryboardShotIds(fallback)
    assertModelOutputSize(withIds, MAX_DOCUMENT_TEXT_CHARS)
    const documentPart: ChatDocumentPart = {
      ...(differential?.outcome === 'merged' ? { changes: differential.changes } : {}),
      protocol: 'storyboard',
      text: withIds,
      type: 'document',
    }
    const currentDocument = documentFrame.targetDocument
    let reviewContent = withIds
    if (input.run?.documentTarget?.selection && currentDocument) {
      const spliced = spliceDocumentSelection({ currentContent: currentDocument.content, currentVersion: currentDocument.version,
        replacement: withIds, selection: input.run.documentTarget.selection })
      if (spliced.outcome === 'replaced') reviewContent = repairStoryboardShotIds(currentDocument.content, spliced.content).content
    }
    const canvas: WorkflowCanvasView = { nodes: context.canvasNodes ?? [], shotBindings: context.canvasShotBindings ?? {} }
    const canvasNodes = canvas.nodes
    const hasBoundVideos = currentDocument ? [...documentShotBindings(canvas.shotBindings, currentDocument.id).keys()]
      .some(shotId => boundShotVideoNode(canvasNodes, canvas.shotBindings, { documentId: currentDocument.id, shotId })) : false
    const intentNow = input.run?.runIntent
    const documentOnly = Boolean(intentNow && 'documentOnly' in intentNow && intentNow.documentOnly === true)
    if (currentDocument && input.thread?.workflowId && !documentOnly && (forceVideo || hasBoundVideos)) {
      let synchronizedText = withIds
      if (input.run?.documentTarget?.selection) {
        const spliced = spliceDocumentSelection({ currentContent: currentDocument.content, currentVersion: currentDocument.version,
          replacement: withIds, selection: input.run.documentTarget.selection })
        if (spliced.outcome !== 'replaced') throw storyboardError('The selected storyboard text changed. Reload and retry.')
        synchronizedText = repairStoryboardShotIds(currentDocument.content, spliced.content).content
      }
      const before = parseStoryboardDraft(currentDocument.content).value
      const after = parseStoryboardDraft(synchronizedText).value
      const changedIds = after.flatMap(shot => {
        const old = before.find(entry => entry.shotId === shot.shotId)
        const explicitlySelected = targetIds?.includes(shot.shotId ?? '')
        // A shot still longer than the model allows cannot be compiled yet; it is left for a split.
        if (overlong.some(entry => entry.shotId === shot.shotId)) return []
        return shot.shotId && (explicitlySelected || !old || old.body !== shot.body || old.title !== shot.title || JSON.stringify(old.duration) !== JSON.stringify(shot.duration) || old.continues?.shotId !== shot.continues?.shotId) ? [shot.shotId] : []
      })
      if (changedIds.length) {
        const result = await createStoryboardVideoExecutor(deps, { ...currentDocument, content: synchronizedText }, canvas, historyChainKey)({ ...input, run: {
          ...input.run!, chainKey: 'production.storyboard_to_video', runIntent: { mode: 'fill_gaps', targetIds: changedIds },
        } }, () => {})
        const planPart = result.parts.find(part => part.type === 'plan')
        if (!planPart || planPart.failedCount) throw storyboardError(locale === 'zh-Hans'
          ? '视频提示词未能全部生成，本次分镜和节点均未修改。请重试。'
          : 'Video prompt generation failed. Neither the storyboard nor its nodes were changed. Retry this revision.')
        const plan = await deps.agentPlansService.getPlan(input.accountId, planPart.planId)
        if (!plan.planGraph?.items.length) throw storyboardError('The video plan is empty.')
        documentPart.videoSync = {
          documentId: currentDocument.id, workflowId: input.thread.workflowId,
          baseVersion: input.run?.documentTarget?.baseVersion ?? currentDocument.version,
          planId: plan.id, items: plan.planGraph.items,
          expectedAuxiliaryBindings: storyboardAuxiliaryBindings(canvasNodes, currentDocument.id, changedIds),
          expectedBindings: changedIds.map(shotId => {
            const node = boundShotVideoNode(canvasNodes, canvas.shotBindings, { documentId: currentDocument.id, shotId })
            return { shotId, ...(node ? { nodeId: node.id, fingerprint: storyboardNodeFingerprint(node) } : {}) }
          }),
        }
      }
    }
    return appendQualityReview(deps, input, {
      parts: [
        documentPart,
        {
          type: 'text' as const,
          text: documentPart.videoSync ? (locale === 'zh-Hans' ? '已同步更新所选镜头的分镜正文和视频提示词。已有视频保留，重新生成后生效。' : 'Updated the selected storyboard shots and video prompts. Existing videos are retained until regenerated.') : texts.storyboardDocumentNote(),
        },
        ...(overlong.length ? [{
          type: 'text' as const,
          text: (locale === 'zh-Hans'
            ? `分镜已保存。这些镜头仍超过当前视频模型的单镜时长上限，生成视频前需要拆分：`
            : 'The storyboard was saved. These shots are still longer than the video model allows and need splitting before their videos are made: ')
            + overlong.map(entry => `#${entry.index}${entry.shotId ? ` [${entry.shotId}]` : ''}`).join(locale === 'zh-Hans' ? '、' : ', '),
        }] : []),
      ],
      status: 'sent' as const,
    }, storyboardReviewSnapshot({ content: reviewContent, before: currentDocument?.content,
      script: context.documents.episodeScript?.content ?? '',
      selection: Boolean(currentDocument && (intent?.mode === 'revise' || input.run?.documentTarget?.selection)),
      targetIds,
      prompts: documentPart.videoSync ? JSON.stringify(documentPart.videoSync.items) : undefined,
    }))
}

export const storyboardWritingChain: ChainModule = { definition, prompts, createExecutor: deps => createStoryboardWritingExecutor(deps) }
