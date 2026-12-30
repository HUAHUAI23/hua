/** Host 按链读取一次声明的资源。异步附件处理和修复均沿用同一份材料。 */
import { createAssistantMessage, type LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import { assertNever, deepFreeze, snapshotJsonValue } from '@deepseek-ai/dsh-util-values'
import type { ReferenceSnapshot, ShotCapabilities } from '@hua/compiler'
import { DocumentError, type Documents } from '@hua/documents'
import type { GenerationService, ModelCapabilities } from '@hua/generation'
import type { MediaObjectId } from '@hua/ids'
import { assemblePromptSnapshot, getPromptPack, type PromptPacks } from '@hua/prompt-packs'
import type { AssetId, AssetType, RemoteAssetManifest, StoryAssets, VariantId } from '@hua/story-assets'
import type { StyleProfile, StyleProfiles } from '@hua/style-profiles'
import { shotAssets, videoTiming } from './chains/shots-compile/snapshot.ts'
import type { Chains } from './contract.ts'
import { fingerprint, type ExtractionBasis } from './stored-input.ts'
import { ChainError } from './errors.ts'
import { reviewMaterials, type ReviewMaterial } from './production/review/evidence.ts'
import { preflightWatchModalities, validateWatchSegments } from './production/watch/preflight.ts'
import { writingProtocols } from './writing/screenplay/modules.ts'
import { chainDefinitions, type ChainExecution } from './registry.ts'
import { chainUserMessage, freezeChainInput, type ChainAttachmentBlock, type ChainInputSnapshot, type ChainModelRequest } from './replay.ts'
import type { ChainIntents, ChainRequest, ChainScope, DocumentSource, StyleSource, WatchSegment } from './requests.ts'

/** 在异步读取媒体前一次取得包身份和正文，包括允许留空的个人包。 */
function capturePrompt(service: ChainInputServices['promptPacks'], input: ChainRequest, registered: ChainExecution['protocols']) {
  const { chain, locale } = input
  const protocols = writingProtocols(input, registered)
  if (chain === 'screenplay' && input.intent.step) {
    return { prompt: { protocols, modules: [] }, system: assemblePromptSnapshot(locale, [], protocols), packageVersion: fingerprint(protocols) }
  }
  const key = chainDefinitions.find(item => item.key === chain)?.promptKey
  if (!key) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  const { pack, modules } = service.capture(key, locale)
  const builtin = getPromptPack(key, locale)
  if (pack.builtin && (modules.length !== builtin.order.length || modules.some((item, index) => item.key !== builtin.order[index]))) {
    throw new ChainError('HUA_CHAIN_PACK_INVALID')
  }
  const source = { id: pack.id, name: pack.name, rev: pack.rev }
  return {
    packageVersion: pack.builtin ? builtin.digest : fingerprint({ source, key, locale, modules }),
    prompt: { source, protocols, modules: modules.filter(item => item.isEnabled) },
    system: assemblePromptSnapshot(locale, modules, protocols),
  }
}

/** 整份上传或一段已授权的看片区间。 */
export type ChainMediaSource = { readonly mediaId: MediaObjectId } | WatchSegment

/** 仅由 Host 提供。媒体读取器须按域和区间检查权限，返回已持久化的附件块。 */
export interface ChainInputServices {
  readonly documents: Pick<Documents, 'read'>
  readonly storyAssets: Pick<StoryAssets, 'manifest' | 'get'>
  readonly styleProfiles: Pick<StyleProfiles, 'read'>
  readonly promptPacks: Pick<PromptPacks, 'capture'>
  readonly generation: Pick<GenerationService, 'spec'>
  /** Host 按当前域给出的声音、分集绑定及可选的模型组合限制。 */
  readonly shotResources?: (scope: ChainScope, intent: ChainIntents['shots_compile']) =>
    Pick<ReferenceSnapshot, 'voices' | 'episodeVariantBindings'> & {
      readonly capabilities?: ShotCapabilities
      readonly uploadKinds?: readonly ReferenceSnapshot['uploads'][number]['kind'][]
    }
  readonly chains: Pick<Chains, 'get' | 'outcome'>
  readonly readMedia: (
    scope: ChainScope, source: ChainMediaSource, modalities: LlmResolvedModelInfo['inputModalities'], signal: AbortSignal,
  ) => Promise<readonly ChainAttachmentBlock[]>
}

/** 冻结清单中的单个资产状态摘要，供 `assets_extract` 比对状态差异与继承目标。 */
export interface AssetInventoryVariant {
  readonly id: VariantId
  readonly stateKey: string
  readonly title: string
  readonly refKey: string
  readonly inheritsFromVariantId?: VariantId
}

/** 冻结清单中的单个资产摘要，保留真实标识、名称、描述与状态集合。 */
export interface AssetInventoryEntry {
  readonly id: AssetId
  readonly type: AssetType
  readonly refKey: string
  readonly name: string
  readonly description: string | null
  readonly variants: readonly AssetInventoryVariant[]
}

/** 除模型消息外，保留 DOC 版本与区间、资产索引和风格修订号供后续校验使用。 */
export interface ChainContext {
  readonly documents: readonly (DocumentSource & { readonly content: string })[]
  readonly assets?: RemoteAssetManifest
  /** AST 没有修订号，按清单内资产分别记录更新前的内容指纹。 */
  readonly assetFingerprints?: Readonly<Record<string, string>>
  /** `assets_extract` 冻结的清单内资产摘要，用于差异对比与真实 ID 绑定。 */
  readonly assetInventory?: readonly AssetInventoryEntry[]
  readonly shotReferences?: ReferenceSnapshot
  readonly shotCapabilities?: ShotCapabilities
  readonly timing?: ReturnType<typeof videoTiming>
  readonly video?: ModelCapabilities
  readonly firstFrame?: ModelCapabilities
  readonly profile?: StyleProfile
  readonly review?: ReviewMaterial
  readonly media: readonly ChainMediaSource[]
}

function checkScope(actual: ChainScope, expected: ChainScope): void {
  if (actual.kind !== expected.kind || actual.id !== expected.id) throw new ChainError('HUA_CHAIN_FORBIDDEN')
}

type Readers = Pick<ChainInputServices, 'documents' | 'storyAssets' | 'styleProfiles' | 'generation' | 'chains' | 'shotResources'>

function readDocument(services: Readers, scope: ChainScope, { documentId, version, range }: DocumentSource) {
  const { document, content } = services.documents.read(documentId, { version, ...(range && { range }) })
  checkScope(document.scope, scope)
  return { documentId, version, ...(range && { range }), content }
}

function readProfile(services: Readers, scope: ChainScope, source: StyleSource) {
  const profile = services.styleProfiles.read(scope)
  if (!profile || profile.id !== source.id || profile.rev !== source.rev) throw new ChainError('HUA_CHAIN_STALE_INPUT')
  checkScope(profile.scope, scope)
  return profile
}

/** 提取后 AST 会随逐项确认改变，只有剧本与引用的风格是所有候选共用的上游依据。 */
export function extractionSourceHash({ documents, profile }: ChainContext): string {
  return fingerprint({ documents, profile })
}

/** 复核提取依据，保留报价时的目标指纹供 revalidate 检查所选项。 */
export function extractionContext(
  { scope, intent }: ChainRequest<'assets_extract'>, services: Readers,
  extraction: ExtractionBasis,
): ChainContext {
  const context = {
    documents: [readDocument(services, scope, intent.script)],
    ...(intent.style && { profile: readProfile(services, scope, intent.style) }),
    media: [], assetFingerprints: extraction.fingerprints,
  }
  if (extractionSourceHash(context) !== extraction.sourceHash) throw new ChainError('HUA_CHAIN_STALE_INPUT')
  return context
}

/** 内存执行器与模型请求共用同一份资源读取规则。 */
export function resolveContext(input: ChainRequest, services: Readers) {
  const { scope } = input
  const documents: (DocumentSource & { content: string })[] = []
  let assets: RemoteAssetManifest | undefined
  let assetFingerprints: Record<string, string> | undefined
  let assetInventory: AssetInventoryEntry[] | undefined
  let shotReferences: ReferenceSnapshot | undefined
  let shotCapabilities: ShotCapabilities | undefined
  let timing: ReturnType<typeof videoTiming> | undefined
  let profile: StyleProfile | undefined
  let media: readonly ChainMediaSource[] = []

  function read(source: DocumentSource) {
    const document = readDocument(services, scope, source)
    documents.push(document)
    return document.content
  }

  function style(source: StyleSource) {
    profile = readProfile(services, scope, source)
    const { summary, image, video, referenceNotes, sourceText } = profile
    return { summary, image, video, referenceNotes, sourceText }
  }

  function manifest(intent: ChainIntents['assets_extract' | 'storyboard' | 'shots_compile']) {
    const manifest = services.storyAssets.manifest(scope, intent.assets)
    const { text, refs } = manifest
    if (input.chain === 'shots_compile') {
      const extra = services.shotResources?.(scope, input.intent)
      shotCapabilities = extra?.capabilities
      shotReferences = {
        assets: shotAssets(scope, manifest, services.storyAssets), voices: extra?.voices ?? [],
        ...(extra?.episodeVariantBindings && { episodeVariantBindings: extra.episodeVariantBindings }),
        uploads: media.flatMap(({ mediaId }, index) => {
          const kind = extra?.uploadKinds?.[index]
          return kind ? [{ refKey: `upload_${index + 1}`, mediaId, kind, authorized: true }] : []
        }),
      }
    }
    assets = { text, refs: Object.fromEntries(refs) }
    if (input.chain === 'assets_extract') {
      assetFingerprints = {}
      assetInventory = []
      for (const ref of refs.values()) {
        if (ref.kind === 'asset') {
          const detail = services.storyAssets.get(ref.assetId)
          assetFingerprints[ref.assetId] = fingerprint(detail)
          assetInventory.push({
            id: detail.id,
            type: detail.type,
            refKey: detail.refKey,
            name: detail.name,
            description: detail.description,
            variants: detail.variants.map(({ id, stateKey, title, refKey, inheritsFromVariantId }) => ({
              id,
              stateKey,
              title,
              refKey,
              ...(inheritsFromVariantId !== undefined && { inheritsFromVariantId }),
            })),
          })
        }
      }
    }
    return { assets: text, style: intent.style && style(intent.style) }
  }

  const capabilities: { video?: ModelCapabilities; firstFrame?: ModelCapabilities } = {}
  function model(slot: 'video' | 'firstFrame', { model, params }: ChainIntents['shots_compile']['video']) {
    const spec = services.generation.spec(model)
    if (slot === 'video') timing = videoTiming(spec, params)
    capabilities[slot] = spec.capabilities
    return { model, params, capabilities: capabilities[slot] }
  }

  function fields() {
    const { chain, intent } = input
    switch (chain) {
      case 'screenplay': {
        const { step, authorRequest, creativeNotes } = intent
        const requests = {
          ...(creativeNotes && { creativeNotes }),
          ...(authorRequest !== undefined && { authorRequest }),
        }
        if (step) {
          const { continuity = [] } = intent
          if (intent.draft || (step.references && step.references.length !== continuity.length)) {
            throw new ChainError('HUA_CHAIN_INVALID_INPUT')
          }
          const previousRequests = [...step.current?.previousRequests ?? [], ...step.written?.requests ?? []]
          // 规则按这些字段名引用数据，改名时同步修改 writing/screenplay/rules.ts。
          return {
            work: step.work,
            source: intent.source && read(intent.source),
            references: continuity.map((ref, index) => ({ ...step.references?.[index], content: read(ref) })),
            title: step.title, stageInstruction: step.stageInstruction, episode: step.episode, result: step.result,
            instruction: intent.instruction, modules: step.modules,
            ...(step.current && {
              currentText: step.current.text,
              ...(step.current.authorEdits.length && { authorEdits: step.current.authorEdits }),
            }),
            ...(step.written && { writtenText: step.written.text }),
            ...(previousRequests.length && { previousRequests }),
            ...requests,
          }
        }
        return {
          instruction: intent.instruction, source: intent.source && read(intent.source),
          draft: intent.draft && read(intent.draft), continuity: intent.continuity?.map(read),
          ...requests,
        }
      }
      case 'style':
        if (!intent.current && services.styleProfiles.read(scope)) throw new ChainError('HUA_CHAIN_STALE_INPUT')
        return {
          description: intent.description, script: intent.script && read(intent.script),
          current: intent.current && style(intent.current),
        }
      case 'assets_extract':
        return { script: read(intent.script), ...manifest(intent) }
      case 'storyboard': {
        if (intent.video) model('video', intent.video)
        if (capabilities.video && capabilities.video.outputKind !== 'video') throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE')
        return {
          instruction: intent.instruction, script: read(intent.script), draft: intent.draft && read(intent.draft),
          ...manifest(intent),
          ...(timing?.seconds.length && {
            videoTiming: {
              seconds: timing.seconds, referenceImageSeconds: timing.reference ?? timing.seconds,
            },
          }),
        }
      }
      case 'shots_compile':
        media = intent.uploads?.map(mediaId => ({ mediaId })) ?? []
        return {
          storyboard: read(intent.storyboard), shotIds: intent.shotIds, script: intent.script && read(intent.script),
          edits: intent.edits,
          ...manifest(intent), voices: shotReferences?.voices.filter(item => item.authorized).map(item => item.refKey),
          video: model('video', intent.video), firstFrame: intent.firstFrame && model('firstFrame', intent.firstFrame),
        }
      case 'review': {
        const { runId, kind } = intent.subject
        const run = services.chains.get(runId)
        checkScope(run.scope, scope)
        const outcome = services.chains.outcome(runId)
        const expected = kind === 'watch' ? 'watch' : 'shots_compile'
        if (run.chain !== expected || outcome?.status !== 'succeeded' || outcome.candidate.chain !== expected) {
          throw new ChainError('HUA_CHAIN_INVALID_INPUT')
        }
        return { shots: reviewMaterials(intent, read(intent.storyboard), outcome.candidate) }
      }
      case 'watch':
        validateWatchSegments(intent.segments)
        media = intent.segments
        return { segments: intent.segments.map(({ fromMs, toMs }) => ({ fromMs, toMs })), referenceText: intent.referenceText }
      default:
        return assertNever(input)
    }
  }

  const data = fields()
  const context: ChainContext = {
    documents,
    media,
    ...capabilities,
    ...(timing && { timing }),
    ...(shotReferences && { shotReferences }),
    ...(shotCapabilities && { shotCapabilities }),
    ...(assets && { assets }),
    ...(assetFingerprints && { assetFingerprints }),
    ...(assetInventory && { assetInventory }),
    ...(profile && { profile }),
  }
  return { context, data }
}

/**
 * @param input - 已通过 Host 授权的运行意图。
 * @param execution - 注册表协议、运行身份、取消信号与可选的工具所有者。
 * @param services - 绑定到当前用户的 Host 读取入口。
 * @param session - 工具所有者或 UI 绑定的会话。
 * @param model - 已解析的 LLM 路由与能力。
 * @param options - 本次运行的生成参数。
 * @returns 首次调用的完整快照，包含已组装的协议和有序附件。
 */
export async function prepareChainInput(
  input: ChainRequest,
  execution: Pick<ChainExecution, 'runId' | 'protocols' | 'signal' | 'owner'>,
  services: ChainInputServices,
  session: Session,
  model: LlmResolvedModelInfo,
  options: Pick<ChainModelRequest, 'temperature' | 'maxTokens' | 'stop' | 'reasoningEffort'> = {},
): Promise<ChainInputSnapshot> {
  const captured = captureChainPrompt(input, execution, services, session)
  const [material] = await prepareChainMaterials(input, captured, services, session, model, options, false)
  if (!material) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  return freezeChainInput({ ...material, runId: execution.runId })
}

/**
 * 为无媒体附件的 `screenplay` 请求同步装配首个工作项快照，并在保存模式下校验目标文档归属与类型。
 * @param input - 已授权的 `screenplay` 请求。
 * @param execution - 注册表协议与可选的 Agent 所有者。
 * @param services - Host 同步读取入口。
 * @param session - 绑定的会话。
 * @param model - 当前选定的模型标识与模态。
 * @param options - 本次运行的生成参数。
 * @returns 不含运行标识的冻结工作项快照。
 */
export function prepareScreenplayMaterial(
  input: ChainRequest<'screenplay'>,
  execution: Pick<ChainExecution, 'protocols' | 'owner'>,
  services: Pick<ChainInputServices, 'documents' | 'storyAssets' | 'styleProfiles' | 'promptPacks' | 'generation' | 'chains'>,
  session: Session,
  model: LlmResolvedModelInfo,
  options: Pick<ChainModelRequest, 'temperature' | 'maxTokens' | 'stop' | 'reasoningEffort'>,
): Omit<ChainInputSnapshot, 'runId'> {
  const { protocols, owner } = execution
  if (owner && owner.session !== session) throw new ChainError('HUA_CHAIN_FORBIDDEN')
  const { chain, locale, scope, intent } = input
  if (intent.target.kind === 'save') {
    let targetDoc: ReturnType<typeof services.documents.read>
    try {
      targetDoc = services.documents.read(intent.target.documentId)
    } catch (cause) {
      if (cause instanceof DocumentError && cause.code === 'HUA_DOC_NOT_FOUND') {
        throw new ChainError('HUA_CHAIN_FORBIDDEN', { cause })
      }
      throw cause
    }
    checkScope(targetDoc.document.scope, scope)
    if (targetDoc.document.kind !== 'script') throw new ChainError('HUA_CHAIN_INVALID_INPUT')
    if (targetDoc.document.currentVersion !== intent.target.expectedVersion) {
      throw new ChainError('HUA_CHAIN_WRITE_CONFLICT')
    }
  }
  const { packageVersion, prompt, system } = capturePrompt(services.promptPacks, input, protocols)
  const { context, data } = resolveContext(input, services)
  const {
    temperature, maxTokens = model.defaultMaxTokens, stop, reasoningEffort = model.reasoning?.defaultEffort,
  } = options
  const snapshot = snapshotJsonValue({
    scope, chain, locale, packageVersion, model, context, prompt,
    request: {
      sessionId: session.id, provider: model.provider, model: model.id, system,
      ...(temperature !== undefined && { temperature }),
      ...(maxTokens !== undefined && { maxTokens }),
      ...(stop !== undefined && { stop }),
      ...(reasoningEffort !== undefined && { reasoningEffort }),
    },
  })
  if (!snapshot) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  const { scope: _boundScope, ...base } = deepFreeze(snapshot)
  const messages = [chainUserMessage(JSON.stringify(data), [], locale)]
  return deepFreeze({ ...base, attempt: 1, request: { ...base.request, messages } })
}

/**
 * 在拆分工作项前校验调用方并固定整次请求的提示词。
 * @param input - 完整链请求。
 * @param execution - 协议、取消信号和工具所有者。
 * @param services - Host 读取入口。
 * @param session - 已绑定的会话。
 * @returns 所有工作项共用的提示词、包摘要和取消信号。
 */
export function captureChainPrompt(
  input: ChainRequest,
  execution: Pick<ChainExecution, 'protocols' | 'signal' | 'owner'>,
  services: ChainInputServices,
  session: Session,
) {
  const { protocols, signal, owner } = execution
  signal.throwIfAborted()
  if (owner && owner.session !== session) throw new ChainError('HUA_CHAIN_FORBIDDEN')
  return { ...capturePrompt(services.promptPacks, input, protocols), signal }
}

/** 报价先于 job 登记，此时还没有运行 ID。 */
export async function prepareChainMaterials(
  input: ChainRequest,
  captured: ReturnType<typeof captureChainPrompt>,
  services: ChainInputServices,
  session: Session,
  model: LlmResolvedModelInfo,
  options: Pick<ChainModelRequest, 'temperature' | 'maxTokens' | 'stop' | 'reasoningEffort'>,
  splitShots: boolean,
): Promise<readonly Omit<ChainInputSnapshot, 'runId'>[]> {
  const { packageVersion, prompt, system, signal } = captured
  signal.throwIfAborted()
  const { chain, locale, scope } = input
  const { context, data } = resolveContext(input, services)
  const reviews = splitShots && 'shots' in data ? data.shots : undefined
  const texts = splitShots && input.chain === 'shots_compile'
    ? input.intent.shotIds.map(shotId => JSON.stringify({
        ...data, shotIds: [shotId], edits: input.intent.edits?.filter(item => item.shotId === shotId),
      }))
    : reviews?.map(review => JSON.stringify(review)) ?? [JSON.stringify(data)]
  const {
    temperature, maxTokens = model.defaultMaxTokens, stop, reasoningEffort = model.reasoning?.defaultEffort,
  } = options
  const snapshot = snapshotJsonValue({
    scope, chain, locale, packageVersion, model, context, prompt,
    request: {
      sessionId: session.id, provider: model.provider, model: model.id, system,
      ...(temperature !== undefined && { temperature }),
      ...(maxTokens !== undefined && { maxTokens }),
      ...(stop && { stop }),
      ...(reasoningEffort !== undefined && { reasoningEffort }),
    },
  })
  if (!snapshot) throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  const { scope: boundScope, ...base } = deepFreeze(snapshot)
  if (chain === 'watch') preflightWatchModalities(base.model.inputModalities)
  const attachments: (readonly ChainAttachmentBlock[])[] = []
  for (const source of base.context.media) {
    const blocks = await services.readMedia(boundScope, source, base.model.inputModalities, signal)
    signal.throwIfAborted()
    if (!blocks.length) throw new ChainError('HUA_CHAIN_MEDIA_UNAVAILABLE')
    if (chain === 'watch' && !blocks.some(block => block.type === 'image')) {
      throw new ChainError('HUA_CHAIN_MEDIA_UNAVAILABLE', {
        diagnostics: [{ code: 'MISSING_VISUAL_ATTACHMENT', message: '未获取到可发送给模型的画面帧，无法看片。' }],
      })
    }
    attachments.push(structuredClone(blocks))
  }
  const refs = base.context.shotReferences
  const resolved = refs && !refs.uploads.length ? {
    ...base.context,
    shotReferences: {
      ...refs,
      uploads: base.context.media.flatMap(({ mediaId }, index) => attachments[index]?.some(block => block.type === 'image')
        ? [{ refKey: `upload_${index + 1}`, mediaId, kind: 'image' as const, authorized: true }] : []),
    },
  } : base.context
  return texts.map((text, index) => {
    const review = reviews?.[index]
    const messages = [chainUserMessage(text, attachments, locale)]
    const unitContext = review ? { ...resolved, review } : resolved
    return deepFreeze({ ...base, context: unitContext, attempt: 1, request: { ...base.request, messages } })
  })
}

/**
 * @param previous - 上次调用的冻结输入。
 * @param output - 待修复的原始模型输出。
 * @param diagnostic - 含定位信息的校验错误和修复要求。
 * @returns 仅追加错误轮次的下一次请求，仍须经 callLoggedChainModel 记录。
 */
export function prepareChainRepair(previous: ChainInputSnapshot, output: string, diagnostic: string): ChainInputSnapshot {
  const { request } = previous
  const assistant = createAssistantMessage({
    source: { provider: request.provider, model: request.model }, content: [{ type: 'text', text: output }],
  })
  const messages = [...request.messages, assistant, chainUserMessage(diagnostic, [], previous.locale)]
  return freezeChainInput({ ...previous, attempt: previous.attempt + 1, request: { ...request, messages } })
}
