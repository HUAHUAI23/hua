import { shotTextDigest } from '@mina/contracts/modules/series/shot-compile-inputs'
import { describe, expect, test } from 'bun:test'
import { APICallError, type LanguageModel } from 'ai'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { GenerationProfile } from '@mina/contracts/modules/agent/generation-profile'
import { assetReferenceRevision, type StoryAsset } from '@mina/contracts/modules/story-assets'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { planItemIdentityKey, type PlanItem } from '@mina/contracts/modules/agent/plan-graph'

import type { AiChatModelBindingResolver, AiChatModelFactory } from '../chat/ai-chat-provider'
import { ChatAttachmentReader } from '../chat/chat-attachment-reader'
import type { GenerateAssistantMessageInput } from '../chat/assistant-responder'
import { ModelRegistry } from '../tasks/models/model-registry'
import { registerTaskModels } from '../tasks/models/register-models'
import { GenerationProfileService } from './services/generation-profile.service'
import { AgentResponder } from './agent-responder'
import { ClassifiedChatAssistantError, toClassification } from '../chat/chat-error-classifier'
import { KnowledgeRetrievalAccountingError, type KnowledgeRuntimePort } from '../knowledge/knowledge-runtime.port'
import type { StoryboardIntentClassifier, StoryboardIntent } from './core/context/storyboard-intent'
import type { AssetIntentClassifier, AssetIntent, AssetIntentState } from './core/context/asset-intent'
import { storyboardWritingChain } from './chains/writing/storyboard/chain'
import { assetExtractChain } from './chains/assets/extract/chain'
import { routeAssetRequest } from './chains/assets/shared/asset-routing'
import { resolveQualityReviewRepair } from './core/runtime/quality-review-repair'
import { assetReviewTargets, reviewShotText } from './core/runtime/quality-review-snapshots'
import { createHash } from 'node:crypto'
import { parseStoryboardProtocol } from '@mina/contracts/modules/series/storyboard-protocol'
import type { ChatQualityReviewPart } from '@mina/contracts/modules/chat'
import { AgentPlansService } from './services/agent-plans.service'
import { PromptModulesService } from './services/prompt-modules.service'
import { AgentContextSettingsService } from './services/context-settings.service'
import { EpisodeAssetsService } from '../series/episode-assets.service'
import { EpisodesService } from '../series/episodes.service'
import { StoryDocumentsService } from '../series/story-documents.service'
import { FakeSeriesRepository } from '../../test/doubles/series/fake-series.repository'
import { FakeAgentPlansRepository } from '../../test/doubles/agent/fake-agent-plans.repository'
import { FakeGenerationProfilesRepository } from '../../test/doubles/agent/fake-generation-profiles.repository'
import { FakePromptModulesRepository } from '../../test/doubles/agent/fake-prompt-modules.repository'
import { FakeAgentContextSettingsRepository } from '../../test/doubles/agent/fake-context-settings.repository'
import { FakeStyleProfilesRepository } from '../../test/doubles/agent/fake-style-profiles.repository'
import { FakeAgentLlmCallsRepository } from '../../test/doubles/agent/fake-llm-calls.repository'
import { LlmTraceService } from './services/llm-trace.service'
import { bindShot, type ShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'
import type { WorkflowCanvasView } from './core/chain-module'

/** Fixtures name their shot by origin; the canvas binds the first such video per shot (or `boundTo`'s pick). */
const canvasView = (nodes: readonly WorkflowCanvasNode[], boundTo?: Record<string, string>): WorkflowCanvasView => {
  let shotBindings: ShotBindings = {}
  for (const node of nodes) {
    if (node.data.nodeType !== 'video_generation' || !node.data.config.origin) continue
    const { documentId, shotId } = node.data.config.origin
    const pick = boundTo?.[shotId]
    if (pick ? pick !== node.id : shotBindings[`${documentId}:${shotId}`]) continue
    shotBindings = bindShot(shotBindings, { documentId, shotId }, { video: node.id })
  }
  return { nodes: [...nodes], shotBindings }
}
import { FakeProjectRepository } from '../../test/doubles/projects/fake-project.repository'
import { FakeProductionLifecycleRepository } from '../../test/doubles/projects/fake-production-lifecycle.repository'
import { FakeStoryAssetsRepository } from '../../test/doubles/story-assets/fake-story-assets.repository'
import { StoryAssetsService } from '../story-assets/story-assets.service'
import { buildReadyMediaObject } from '../../test/builders/media-object-builder'
import { createMediaObjectTestScenario } from '../../test/scenarios/media-object-scenario'
import { FakeWorkflowDefinitionRepository } from '../../test/doubles/workflows/fake-workflow-definition.repository'

const finishReason = { raw: 'stop', unified: 'stop' } as const
const usage = {
  inputTokens: {
    cacheRead: undefined,
    cacheWrite: undefined,
    noCache: 1,
    total: 1,
  },
  outputTokens: {
    reasoning: undefined,
    text: 2,
    total: 2,
  },
}

class StaticModelFactory implements AiChatModelFactory {
  constructor(private readonly model: LanguageModel | undefined) {}

  isConfigured(): boolean {
    return Boolean(this.model)
  }

  providerName(): string {
    return 'test-provider'
  }

  createModel(): LanguageModel | undefined {
    return this.model
  }
}

const assistantInput = (chainKey?: ChainKey): GenerateAssistantMessageInput => ({
  accountId: 'account_1',
  history: [{
    accountId: 'account_1',
    createdAt: '2026-01-01T00:00:00.000Z',
    id: 'message_1',
    orderIndex: 0,
    parts: [{ type: 'text', text: 'Write it.' }],
    role: 'user',
    status: 'sent',
    threadId: 'thread_1',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }],
  locale: 'zh-Hans',
  ...(chainKey
    ? {
        run: {
          chainKey,
          id: 'run_1',
        },
      }
    : {}),
  userId: 'user_1',
})

const timestamp = '2026-01-01T00:00:00.000Z'

const generatedText = (text: string) => ({
  stream: simulateReadableStream({
    chunks: [
      { type: 'stream-start' as const, warnings: [] },
      { type: 'text-start' as const, id: 'text_1' },
      { type: 'text-delta' as const, id: 'text_1', delta: text },
      { type: 'text-end' as const, id: 'text_1' },
      { type: 'finish' as const, finishReason, usage },
    ],
    initialDelayInMs: null,
    chunkDelayInMs: null,
  }),
})

const devProfile = (overrides: Partial<GenerationProfile['videoDefaults']> = {}): GenerationProfile => ({
  imageDefaults: {
    providerName: 'dev',
    model: 'dev-image',
    params: {
      count: 1,
      size: '1024x1024',
    },
    size: '1024x1024',
  },
  videoDefaults: {
    providerName: 'dev',
    model: 'dev-video',
    resolution: '720p',
    defaultDurationSeconds: 5,
    characterImageFallback: false,
    params: {
      durationSeconds: 5,
      resolution: '720p',
    },
    ...overrides,
  },
})

const image = (
  storyAssetId: string,
  refKey: string,
  mediaObjectId: string,
  isPrimary = true,
): StoryAsset['images'][number] => ({
  createdAt: timestamp,
  id: `${refKey}_id`,
  isPrimary,
  mediaObjectId,
  refKey,
  sortOrder: 0,
  storyAssetId,
  updatedAt: timestamp,
  variantId: `${storyAssetId}_base`,
})

const voice = (
  storyAssetId: string,
  refKey: string,
  mediaObjectId: string,
  isPrimary = true,
): StoryAsset['voices'][number] => ({
  createdAt: timestamp,
  id: `${refKey}_id`,
  isPrimary,
  mediaObjectId,
  refKey,
  storyAssetId,
  updatedAt: timestamp,
})

const storyAsset = (input: {
  assetType: StoryAsset['assetType']
  id: string
  images?: StoryAsset['images']
  name: string
  refKey: StoryAsset['refKey']
  voices?: StoryAsset['voices']
}): StoryAsset => ({
  accountId: 'account_1',
  aliases: [],
  assetType: input.assetType,
  attributes: {},
  createdAt: timestamp,
  description: `${input.name} description.`,
  id: input.id,
  images: input.images ?? [],
  name: input.name,
  refKey: input.refKey,
  scope: { id: 'project_1', type: 'project' },
  updatedAt: timestamp,
  variants: [{
    accountId: 'account_1',
    createdAt: timestamp,
    id: `${input.id}_base`,
    isDefault: true,
    refKey: `var_${input.refKey.slice(input.refKey.indexOf('_') + 1)}-base`,
    sortOrder: 0,
    stateKey: 'base',
    storyAssetId: input.id,
    title: '默认造型',
    updatedAt: timestamp,
  }],
  voices: input.voices ?? [],
})

const productionDependencies = async (profile: GenerationProfile = devProfile()) => {
  const agentPlansRepository = new FakeAgentPlansRepository()
  const generationProfilesRepository = new FakeGenerationProfilesRepository()
  const workflowDefinitions = new FakeWorkflowDefinitionRepository()
  const projectRepository = new FakeProjectRepository(workflowDefinitions)
  const storyAssetsRepository = new FakeStoryAssetsRepository()
  const modelRegistry = registerTaskModels(new ModelRegistry())
  await workflowDefinitions.create({
    accountId: 'account_1',
    id: 'workflow_1',
    name: 'Agent canvas',
    timestamp,
    version: 1,
  })
  await projectRepository.create({
    accountId: 'account_1',
    id: 'project_1',
    name: 'Agent project',
    timestamp,
    workflowIds: ['workflow_1'],
  })
  await generationProfilesRepository.upsertLayer({
    accountId: 'account_1',
    id: 'profile_1',
    imageDefaults: profile.imageDefaults,
    scope: { id: 'project_1', type: 'project' },
    timestamp,
    videoDefaults: profile.videoDefaults,
  })
  const character = storyAsset({
    assetType: 'character',
    id: 'asset_lihua',
    images: [image('asset_lihua', 'img_lihua', 'media_lihua')],
    name: '李华',
    refKey: 'char_lihua',
    voices: [voice('asset_lihua', 'voice_lihua', 'media_voice_lihua')],
  })
  const prop = storyAsset({
    assetType: 'prop',
    id: 'asset_prop',
    images: [image('asset_prop', 'img_beans', 'media_beans')],
    name: '蚕豆袋',
    refKey: 'prop_beans',
  })
  const blockedCharacter = storyAsset({
    assetType: 'character',
    id: 'asset_missing',
    name: '阿明',
    refKey: 'char_aming',
  })
  await storyAssetsRepository.createAsset({
    accountId: character.accountId,
    assetType: character.assetType,
    attributes: character.attributes,
    defaultVariant: {
      id: character.variants[0]!.id,
      refKey: character.variants[0]!.refKey,
      stateKey: character.variants[0]!.stateKey,
      title: character.variants[0]!.title,
    },
    ...(character.description ? { description: character.description } : {}),
    id: character.id,
    name: character.name,
    refKey: character.refKey,
    scope: character.scope,
    timestamp,
  })
  await storyAssetsRepository.createImage({
    accountId: character.accountId,
    id: character.images[0]!.id,
    isPrimary: true,
    mediaObjectId: character.images[0]!.mediaObjectId,
    refKey: character.images[0]!.refKey,
    sortOrder: 0,
    storyAssetId: character.id,
    timestamp,
    variantId: character.variants[0]!.id,
  })
  await storyAssetsRepository.createVoice({
    accountId: character.accountId,
    id: character.voices[0]!.id,
    isPrimary: true,
    mediaObjectId: character.voices[0]!.mediaObjectId,
    refKey: character.voices[0]!.refKey,
    storyAssetId: character.id,
    timestamp,
  })
  await storyAssetsRepository.createAsset({
    accountId: prop.accountId,
    assetType: prop.assetType,
    attributes: prop.attributes,
    defaultVariant: {
      id: prop.variants[0]!.id,
      refKey: prop.variants[0]!.refKey,
      stateKey: prop.variants[0]!.stateKey,
      title: prop.variants[0]!.title,
    },
    ...(prop.description ? { description: prop.description } : {}),
    id: prop.id,
    name: prop.name,
    refKey: prop.refKey,
    scope: prop.scope,
    timestamp,
  })
  await storyAssetsRepository.createImage({
    accountId: prop.accountId,
    id: prop.images[0]!.id,
    isPrimary: true,
    mediaObjectId: prop.images[0]!.mediaObjectId,
    refKey: prop.images[0]!.refKey,
    sortOrder: 0,
    storyAssetId: prop.id,
    timestamp,
    variantId: prop.variants[0]!.id,
  })
  await storyAssetsRepository.createAsset({
    accountId: blockedCharacter.accountId,
    assetType: blockedCharacter.assetType,
    attributes: blockedCharacter.attributes,
    defaultVariant: {
      id: blockedCharacter.variants[0]!.id,
      refKey: blockedCharacter.variants[0]!.refKey,
      stateKey: blockedCharacter.variants[0]!.stateKey,
      title: blockedCharacter.variants[0]!.title,
    },
    ...(blockedCharacter.description ? { description: blockedCharacter.description } : {}),
    id: blockedCharacter.id,
    name: blockedCharacter.name,
    refKey: blockedCharacter.refKey,
    scope: blockedCharacter.scope,
    timestamp,
  })
  const mediaScenario = createMediaObjectTestScenario()
  const seriesRepository = new FakeSeriesRepository()
  const storyDocumentsService = new StoryDocumentsService(seriesRepository, projectRepository, workflowDefinitions)
  const productionLifecycle = new FakeProductionLifecycleRepository(
    projectRepository,
    workflowDefinitions,
    seriesRepository,
    storyAssetsRepository,
  )
  const episodesService = new EpisodesService(seriesRepository, projectRepository, storyDocumentsService, {
    createEpisodeCanvas: async () => {
      throw new Error('Episode canvas creation is not available in this test.')
    },
    renameEpisodeCanvas: async () => {},
  }, productionLifecycle)
  return {
    agentPlansRepository,
    seriesRepository,
    dependencies: {
      agentPlansService: new AgentPlansService(agentPlansRepository),
      episodeAssetsService: new EpisodeAssetsService(seriesRepository, storyAssetsRepository),
      episodesService,
      storyDocumentsService,
      contextSettingsService: new AgentContextSettingsService(new FakeAgentContextSettingsRepository()),
      generationProfileService: new GenerationProfileService(generationProfilesRepository, modelRegistry, projectRepository, workflowDefinitions, {
        listAvailableModelKeys: async () => new Set([
          'image_generation:dev:dev-image',
          'video_generation:dev:dev-video',
          'image_generation:google:gemini-3.1-flash-image-preview',
          'image_generation:volcengine:doubao-seedream-5-0-pro-260628',
          'video_generation:volcengine:doubao-seedance-2-0-260128',
        ]),
      }),
      modelRegistry,
      projectRepository,
      storyAssetsRepository,
      storyAssetsService: new StoryAssetsService(storyAssetsRepository, mediaScenario.service, projectRepository, workflowDefinitions),
      scriptBatchReader: {
        findFirstProjectScriptBatch: async () => ({
          content: '第1集\n首批剧本内容。',
          label: '第1批剧本',
          outline: [{ anchor: '第1集', level: 'episode' as const, title: '第一集' }],
        }),
      },
      styleProfilesRepository: new FakeStyleProfilesRepository(),
    },
    mediaRepository: mediaScenario.repository,
    storyAssetsRepository,
  }
}

const productionInput = (chainKey: ChainKey, text: string, parts?: ChatMessage['parts']): GenerateAssistantMessageInput => ({
  ...assistantInput(chainKey),
  history: [{
    accountId: 'account_1',
    createdAt: timestamp,
    id: 'message_1',
    orderIndex: 0,
    parts: parts ?? [{ type: 'text', text }],
    role: 'user',
    status: 'sent',
    threadId: 'thread_1',
    updatedAt: timestamp,
  }],
  run: {
    assistantMessageId: 'assistant_message_1',
    chainKey,
    id: 'run_1',
  },
  thread: {
    accountId: 'account_1',
    createdAt: timestamp,
    id: 'thread_1',
    status: 'active',
    updatedAt: timestamp,
    workflowId: 'workflow_1',
  },
  userId: 'user_1',
})

const seedDuplicateCharacter = (
  repository: FakeStoryAssetsRepository,
  input: { id: string; name: string; refKey: `char_${string}` },
) => repository.createAsset({
  accountId: 'account_1',
  aliases: [],
  assetType: 'character',
  attributes: {},
  createdByUserId: 'user_1',
  defaultVariant: {
    id: `${input.id}_base`,
    refKey: `var_${input.refKey.slice('char_'.length)}-base`,
    stateKey: 'base',
    title: '默认造型',
  },
  id: input.id,
  name: input.name,
  refKey: input.refKey,
  scope: { id: 'project_1', type: 'project' },
  timestamp,
})

// Executor regressions supply classified decisions explicitly; model-backed routing
// is tested separately below. This fixture is not a production intent resolver.
const executorIntentFixture: StoryboardIntentClassifier = async (state, input) => {
  const decision: StoryboardIntent = { operation: state.surface === 'video' ? 'plan_videos' : 'generate_storyboard',
    scope: 'all_storyboard', targetShotIds: [], referenceShotIds: [], episode: 'current', certainty: 'clear', question: '' }
  if (input.run?.runIntent?.mode === 'revise' && state.documentState !== 'empty') decision.operation = 'revise_storyboard'
  const selected = new Map([
    ['修订第一镜的节奏，保留台词。', 1], ['只修改第二镜。', 2], ['改写第二镜，增加一个反应。', 2], ['改写第2镜，增加一个反应。', 2],
    ['参考第一镜改写第二镜', 2], ['改写第二镜的视频提示词，增加光线细节。', 2],
    ['镜头1的生成提示词改成三分之二侧脸。', 1], ['镜头2 的生成提示词改成快步走出画面。', 2],
  ]).get(state.request)
  if (selected) {
    decision.operation = 'revise_storyboard'
    decision.scope = 'selected_shots'
    decision.targetShotIds = state.shots.filter(shot => shot.index === selected).map(shot => shot.shotId)
  }
  if (['改写第99镜', '第二镜不好', '第三镜不好', '改写这一镜', '人物不要总是正对镜头。'].includes(state.request)) {
    decision.operation = 'clarify'; decision.scope = 'selected_shots'; decision.certainty = 'uncertain'
  }
  if (state.request === '改写第二集的第一镜') decision.episode = 'other'
  if (state.request === '结合这张9宫格图对分镜视频节点全量做优化') decision.scope = 'all_bound_videos'
  if (state.request === '上面三张宫格图分别是本集的分镜宫格图，一个镜头 13-15秒，整体1-2分钟，完成生成完整分镜表') decision.operation = 'generate_storyboard'
  return decision
}

const runtimeDeps = async (
  model: LanguageModel | undefined,
  production?: Awaited<ReturnType<typeof productionDependencies>>['dependencies'],
) => {
  const base = production ?? (await productionDependencies()).dependencies
  return {
    ...base,
    storyboardIntentClassifier: executorIntentFixture,
    // These tests exercise execution after classification. The real classifier
    // and read-only dispatch are covered separately below.
    assetIntentClassifier: (async (state, input) => ({ operation: input.run?.chainKey === 'assets.curation' ? 'revise' : 'extract',
      scope: 'episode', targetRefs: [], source: state.episodeScriptAvailable ? 'episode_script' : 'request',
      planImages: input.run?.chainKey !== 'assets.curation', certainty: 'clear', question: '', requirements: [],
    })) satisfies AssetIntentClassifier,
    attachmentReader: new ChatAttachmentReader({
      readBody: async () => {
        throw new Error('Attachment bodies are not available in this test.')
      },
    }),
    llmTrace: new LlmTraceService(new FakeAgentLlmCallsRepository()),
    modelFactory: new StaticModelFactory(model),
    contextSettingsService: new AgentContextSettingsService(new FakeAgentContextSettingsRepository()),
    promptModulesService: new PromptModulesService(new FakePromptModulesRepository()),
    timeoutMs: 1_000,
  }
}

const bindVisualTestStyle = (dependencies: Awaited<ReturnType<typeof productionDependencies>>['dependencies']) =>
  dependencies.styleProfilesRepository.upsertByScope({
    accountId: 'account_1',
    id: 'style_visual_test',
    image: { prompt: 'painted fabric, readable silhouette', negativePrompt: 'plastic surface' },
    video: { prompt: 'painted fabric, continuous window illumination', negativePrompt: 'exposure pumping' },
    referenceNotes: [],
    scope: { id: 'project_1', type: 'project' },
    summary: 'Shared painted world.',
    timestamp,
  })

describe('asset request routing', () => {
  test('failed knowledge billing preserves assets and a failed plan with an actionable reason and no generated nodes', async () => {
    const production = await productionDependencies()
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: '阿莲穿着宽松外套走进夜市。', docType: 'episode_script', format: 'screenplay',
      scope: { type: 'project', id: 'project_1' }, title: '第一集',
    })
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(JSON.stringify({
      newEntities: [{ assetType: 'character', name: '阿莲', description: '染发街头风少女' }], mentions: [], updates: [], unresolved: [],
    })) })
    const failure = new ClassifiedChatAssistantError({
      ...toClassification('AI_BILLING_FAILED', 'private billing diagnostics', { reason: 'pricing_rule_not_found', provider: 'knowledge-platform', model: 'text-embedding-3-small' }),
      message: 'Knowledge retrieval pricing is not configured.', messageKey: 'chat_error_knowledge_pricing_missing',
    })
    const knowledgeRuntime: KnowledgeRuntimePort = {
      async bindRun() { return { id: 'binding', decision: 'enabled', releaseId: 'release', buildId: 'build', policyVersionId: 'policy' } },
      async prepareBatch({ facts }) { return facts.map(fact => ({ targetKey: fact.targetKey, stage: fact.stage, needs: [], baseKeys: [], avoid: [], unknownFacts: [], summary: '' })) },
      async resolveTarget() { throw new KnowledgeRetrievalAccountingError(failure) },
    }
    const input = productionInput('assets.extract', '从本集剧本抽取人物、场景与道具资产。')
    input.run = { ...input.run!, runIntent: { mode: 'extract_episode_assets' } }
    const result = await new AgentResponder({ ...await runtimeDeps(model, production.dependencies), knowledgeRuntime }).streamAssistantMessage(input, () => {})
    expect(model.doStreamCalls).toHaveLength(1)
    expect(result.parts.find(part => part.type === 'plan')).toMatchObject({ status: 'failed', itemCount: 1, failedCount: 1 })
    const plan = production.agentPlansRepository.plansForTest[0]!
    expect(plan.planGraph?.items[0]).toMatchObject({ status: 'failed', nodes: [], report: { issues: [{
      code: 'image_plan_generation_failed', message: failure.classification.message,
      params: { errorCode: 'AI_BILLING_FAILED', messageKey: 'chat_error_knowledge_pricing_missing', reason: 'pricing_rule_not_found' },
    }] } })
    expect(JSON.stringify(plan)).not.toContain('private billing diagnostics')
    const text = result.parts.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')
    expect(text).toContain('没有可插入画布的节点')
    expect(text).toContain('1 个参考图条目规划失败')
    expect(text).not.toContain('抽取完成')
    expect(result.parts.some(part => part.type === 'asset_changes' && part.applied.some(operation => operation.op === 'create_asset'))).toBe(true)
  })

  test('the episode extraction button deterministically extracts and plans images without a classifier decision', async () => {
    const production = await productionDependencies()
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: '阿莲跟着李华穿过夜市。她染着短发，穿着宽松街头风外套。', docType: 'episode_script', format: 'screenplay',
      scope: { type: 'project', id: 'project_1' }, title: '第一集',
    })
    const responses = [
      generatedText(JSON.stringify({ newEntities: [{ assetType: 'character', name: '阿莲', description: '染发街头风少女' }], mentions: [], updates: [], unresolved: [] })),
      generatedText(JSON.stringify({ prompt: '染发街头风少女', variants: [{ key: 'identity_anchor', prompt: '正侧背三视图，染发街头风少女', title: '三视图' }] })),
    ]
    const model = new MockLanguageModelV3({ doStream: async () => responses.shift()! })
    const deps = await runtimeDeps(model, production.dependencies)
    deps.assetIntentClassifier = async () => { throw new Error('The explicit extraction action must not be reclassified.') }
    const input = productionInput('assets.extract', '从本集剧本抽取人物、场景与道具资产。')
    input.run = { ...input.run!, runIntent: { mode: 'extract_episode_assets' } }
    const result = await new AgentResponder(deps).streamAssistantMessage(input, () => {})
    expect(result.parts.some(part => part.type === 'asset_changes' && part.applied.some(operation => operation.op === 'create_asset'))).toBe(true)
    expect(result.parts.find(part => part.type === 'plan')).toMatchObject({ type: 'plan', status: 'planned', itemCount: 1 })
    expect(model.doStreamCalls).toHaveLength(2)
  })

  test('on the person\'s own key, extraction judges an invalid reply on that key before repairing it', async () => {
    const production = await productionDependencies()
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: '阿莲跟着李华穿过夜市。她染着短发，穿着宽松街头风外套。', docType: 'episode_script', format: 'screenplay',
      scope: { type: 'project', id: 'project_1' }, title: '第一集',
    })
    const responses = [
      generatedText('not json'), generatedText('{"answered":true,"reason":"格式错误"}'),
      generatedText(JSON.stringify({ newEntities: [{ assetType: 'character', name: '阿莲', description: '染发街头风少女' }], mentions: [], updates: [], unresolved: [] })),
      generatedText(JSON.stringify({ prompt: '染发街头风少女', variants: [{ key: 'identity_anchor', prompt: '正侧背三视图，染发街头风少女', title: '三视图' }] })),
    ]
    const model = new MockLanguageModelV3({ doStream: async () => responses.shift()! })
    const traces: Array<{ stepId: string; credentialSource?: string | undefined }> = []
    const input = productionInput('assets.extract', '从本集剧本抽取人物、场景与道具资产。')
    input.run = { ...input.run!, runIntent: { mode: 'extract_episode_assets' } }
    const result = await new AgentResponder({ ...await runtimeDeps(model, production.dependencies), replyTriage: true,
      credentialBinding: { source: 'user' }, llmTrace: { record: async record => { traces.push(record) } },
    }).streamAssistantMessage(input, () => {})
    expect(result.parts.find(part => part.type === 'plan')).toMatchObject({ status: 'planned', itemCount: 1 })
    expect(traces.filter(trace => trace.stepId.startsWith('extract.')).map(trace => [trace.stepId, trace.credentialSource])).toEqual([
      ['extract.generate', 'user'], ['extract.repair.triage', 'user'], ['extract.repair', 'user']])
  })

  const auditDecision: AssetIntent = { operation: 'audit', scope: 'selected', targetRefs: ['char_lihua'], source: 'request',
    planImages: false, certainty: 'clear', question: '', requirements: [{ title: '李华的高中校服', kind: 'state',
      assetRef: 'char_lihua', stateKey: 'school-uniform', description: '核对校服状态与图片', evidence: '李华的高中校服都有吗' }] }

  test('explicit existing asset and state edits skip classification, unknown targets cannot become another write', async () => {
    const production = await productionDependencies()
    let classifications = 0
    const classify: AssetIntentClassifier = async () => {
      classifications++
      return { operation: 'revise', scope: 'selected', targetRefs: ['char_lihua'], source: 'none',
        planImages: false, certainty: 'clear', question: '', requirements: [] }
    }
    const deps = { ...await runtimeDeps(undefined, production.dependencies), assetIntentClassifier: classify }
    const route = (assetEdits?: string[]) => {
      const input = productionInput('assets.curation', '修改描述')
      input.run = { ...input.run!, runIntent: { mode: 'revise', ...(assetEdits ? { assetEdits } : {}) } }
      return routeAssetRequest(deps, input, () => undefined)
    }
    expect(await route(['char_lihua', 'var_beans-base', 'char_lihua'])).toMatchObject({
      kind: 'execute', chainKey: 'assets.curation', input: { assetIntent: {
        operation: 'revise', scope: 'selected', targetRefs: ['char_lihua', 'var_beans-base'], planImages: false,
      } },
    })
    expect(classifications).toBe(0)
    expect(await route(['char_lihua', 'unknown'])).toMatchObject({ kind: 'result' })
    expect(classifications).toBe(1)
    expect(await route()).toMatchObject({ kind: 'execute', chainKey: 'assets.curation' })
    expect(classifications).toBe(2)
    expect(production.agentPlansRepository.plansForTest).toHaveLength(0)
  })

  test.each(['assets.extract', 'assets.curation'] as const)('long inventory questions are read-only on %s, even with generate UI mode', async chainKey => {
    const production = await productionDependencies()
    const before = await production.storyAssetsRepository.listAssets({ accountId: 'account_1', scope: { type: 'project', id: 'project_1' } })
    const answers = [generatedText(JSON.stringify(auditDecision)), generatedText('李华已登记；校服状态尚未匹配。画布与任务状态未知，未执行修改。')]
    const model = new MockLanguageModelV3({ doStream: async () => answers.shift()! })
    const { assetIntentClassifier: _fixture, ...deps } = await runtimeDeps(model, production.dependencies)
    const rejectWrite = async () => { throw new Error('read-only inventory attempted a mutation') }
    deps.storyAssetsService.applyCurationOperations = rejectWrite
    deps.storyAssetsService.updateProductionRecipe = rejectWrite
    deps.episodeAssetsService.recordExtractedLinks = rejectWrite
    deps.episodeAssetsService.recordUsages = rejectWrite
    deps.agentPlansService.createCompiledPlan = rejectWrite
    const input = productionInput(chainKey, `${'需要课堂全景、讲台方向、校服与同班学生。'.repeat(40)}李华的高中校服都有吗`)
    input.run = { ...input.run!, runIntent: { mode: 'generate' } }
    const steps: string[] = []
    input.publishStep = step => { steps.push(step.stepId) }
    const result = await new AgentResponder(deps).streamAssistantMessage(input, () => {})
    expect(result.parts).toEqual([{ type: 'text', text: '李华已登记；校服状态尚未匹配。画布与任务状态未知，未执行修改。' }])
    expect(model.doStreamCalls).toHaveLength(2)
    expect(JSON.stringify(model.doStreamCalls[1]?.prompt)).toContain('school-uniform')
    expect(JSON.stringify(model.doStreamCalls[1]?.prompt)).toContain('historicalPlans')
    expect(steps).toContain('assets.inventory.read')
    expect(steps).not.toContain('extract.apply')
    expect(production.agentPlansRepository.plansForTest).toHaveLength(0)
    expect(await production.storyAssetsRepository.listAssets({ accountId: 'account_1', scope: { type: 'project', id: 'project_1' } })).toEqual(before)
  })

  test('a malformed operation cannot fall through to an extraction executor', async () => {
    const production = await productionDependencies()
    const model = new MockLanguageModelV3({ doStream: generatedText('{"operation":"invent_and_apply"}') })
    const { assetIntentClassifier: _fixture, ...deps } = await runtimeDeps(model, production.dependencies)
    deps.storyAssetsService.applyCurationOperations = async () => { throw new Error('must not write') }
    await expect(new AgentResponder(deps).streamAssistantMessage(productionInput('assets.extract', '是否有遗漏资产'), () => {})).rejects.toThrow()
    expect(model.doStreamCalls).toHaveLength(1)
    expect(production.agentPlansRepository.plansForTest).toHaveLength(0)
  })

  test('an explicit mixed audit-and-fill request executes while keeping request and source separate', async () => {
    const production = await productionDependencies()
    const answers = [generatedText(JSON.stringify({ ...auditDecision, operation: 'extract', scope: 'episode', targetRefs: [], requirements: [] })),
      generatedText(JSON.stringify({ newEntities: [{ assetType: 'scene', name: '教室', description: '成排课桌与讲台的教室。' }] }))]
    const model = new MockLanguageModelV3({ doStream: async () => answers.shift()! })
    const { assetIntentClassifier: _fixture, ...deps } = await runtimeDeps(model, production.dependencies)
    const request = '检查并补齐这段材料的资产：教室，成排课桌和讲台。只登记资产，先不出图。'
    const result = await new AgentResponder(deps).streamAssistantMessage(productionInput('assets.extract', request), () => {})
    expect(result.parts[0]).toMatchObject({ type: 'asset_changes', applied: [{ op: 'create_asset' }] })
    expect(production.agentPlansRepository.plansForTest).toHaveLength(0)
    const extractionPrompt = JSON.stringify(model.doStreamCalls[1]?.prompt)
    expect(extractionPrompt).toContain('User request (operation and scope)')
    expect(extractionPrompt).toContain('Source text:')
    expect(extractionPrompt).toContain(request)
  })
})

describe('asset production requirement propagation', () => {
  test('temporary crowd subjects resolve to newly created characters, the room image is drawn alone, and views keep their saved revision', async () => {
    const production = await productionDependencies()
    let calls = 0
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(JSON.stringify(calls++ === 0 ? {
      newEntities: [
        { tempRef: 'char_new-student', assetType: 'character', name: '新同学', aliases: [], description: '身穿高中校服的少年。' },
        { tempRef: 'new_room', assetType: 'scene', name: '群像教室', aliases: [], description: '成排课桌和黑板。',
          baseProductionContext: { population: { mode: 'subjects', subjects: [{ assetRef: 'char_new-student' }] } } },
      ],
      // A legacy composition request: named people are never image inputs to an asset image any more.
      referenceRequests: [{ refKey: 'new_room', stateKey: 'base', renderKey: 'space_anchor', kind: 'composition', title: '群像教室',
        description: '新同学坐在成排课桌间', population: { mode: 'subjects', subjects: [{ assetRef: 'char_new-student' }] } }],
      updates: [], stateChanges: [], identityLinks: [], mentions: [], unresolved: [],
    } : { prompt: '按输入资产要求绘制参考图。', variants: [
      { key: 'identity_anchor', title: '主图', prompt: '完整主体和空间参考。' },
      { key: 'detail_view', title: '细节视角', prompt: '保留主体身份，补充可复用的细节视角。' },
    ] })) })
    const deps = await runtimeDeps(model, production.dependencies)
    await new AgentResponder(deps).streamAssistantMessage(productionInput('assets.extract', '抽取并规划新同学和包含他的群像教室参考图。'), () => {})
    const assets = await production.storyAssetsRepository.listAssets({ accountId: 'account_1', scope: { type: 'project', id: 'project_1' } })
    const student = assets.find(item => item.name === '新同学')!
    const room = assets.find(item => item.name === '群像教室')!
    expect(room.variants[0]?.productionContext?.population?.subjects?.[0]?.assetRef).toBe(student.refKey)
    const graph = production.agentPlansRepository.plansForTest[0]!.planGraph!
    expect(graph.items.every(item => item.status === 'planned')).toBe(true)
    const imageNodes = graph.items.flatMap(item => item.nodes).filter(node => node.nodeType === 'image_generation')
    const studentNode = imageNodes.find(node => node.assetBinding?.storyAssetId === student.id)!
    const roomNode = imageNodes.find(node => node.assetBinding?.storyAssetId === room.id)!
    expect(roomNode.mediaSlots.some(slot => slot.source.type === 'plan_node_output' && slot.source.nodeKey === studentNode.key)).toBe(false)
    for (const node of imageNodes) {
      const asset = assets.find(item => item.id === node.assetBinding?.storyAssetId)!
      const variant = asset.variants.find(item => item.id === node.assetBinding?.variantId)!
      expect(node.assetBinding?.profile?.sourceRevision).toBe(assetReferenceRevision(asset, variant, node.assetBinding!.profile!.renderKey!))
    }
  })
  test('new classroom, occupied state and board view survive one extraction through compiled metadata', async () => {
    const production = await productionDependencies()
    const extraction = { newEntities: [{ tempRef: 'new_class', assetType: 'scene', name: '高三教室', aliases: [], description: '课桌、讲台与黑板',
      baseProductionContext: { population: { mode: 'extras', description: '同班学生按座位就坐' } } }],
      stateChanges: [{ refKey: 'new_class', action: 'create', stateKey: 'damaged', title: '玻璃破碎', description: '玻璃碎裂', inheritsFrom: 'base' }],
      referenceRequests: [{ refKey: 'new_class', stateKey: 'base', renderKey: 'blackboard', title: '黑板正面', description: '黑板和讲台正面，同班学生在座' }],
      mentions: [], updates: [], identityLinks: [], unresolved: [] }
    let calls = 0
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(JSON.stringify(calls++ === 0 ? extraction
      : { prompt: '教室坐满同班学生，黑板写着“倒计时30天”。', variants: [] })) })
    const deps = await runtimeDeps(model, production.dependencies)
    const result = await new AgentResponder(deps).streamAssistantMessage(productionInput('assets.extract',
      '抽取并规划参考图：高三教室主图坐满同班学生，补充黑板正面视角以及玻璃破碎状态。'), () => {})
    expect(result.status).toBe('sent')
    const created = (await production.storyAssetsRepository.listAssets({ accountId: 'account_1', scope: { type: 'project', id: 'project_1' } })).find(asset => asset.name === '高三教室')!
    expect(created.variants).toHaveLength(2)
    expect(created.variants.find(variant => variant.isDefault)?.productionContext?.references?.map(ref => ref.renderKey)).toEqual(['blackboard'])
    const graph = production.agentPlansRepository.plansForTest[0]!.planGraph!
    expect(graph.items.flatMap(item => item.nodes)).toHaveLength(3)
    const board = graph.items.find(item => item.identity?.kind === 'asset_variant' && item.identity.renderKey === 'blackboard')!
    expect(board.nodes[0]?.mediaSlots[0]?.source.type).toBe('plan_node_output')
    expect(JSON.stringify(model.doStreamCalls.map(call => call.prompt))).toContain('同班学生按座位就坐')
    expect(created.variants.find(variant => variant.isDefault)?.productionContext?.renderRecipes?.blackboard).toBeDefined()
  })

  test('structured per-view fill bypasses extraction and preserves existing images and requirement description', async () => {
    const production = await productionDependencies()
    const scene = await production.storyAssetsRepository.createAsset({ accountId: 'account_1', id: 'class', refKey: 'scene_class', name: '课堂', assetType: 'scene',
      scope: { type: 'project', id: 'project_1' }, timestamp,
      defaultVariant: { id: 'class_base', refKey: 'var_class-base', stateKey: 'base', title: '默认', productionContext: {
        references: [{ renderKey: 'blackboard', title: '黑板正面', description: '黑板和讲台正面' }],
      } } })
    await production.storyAssetsRepository.createImage({ accountId: 'account_1', id: 'class_image', storyAssetId: scene.id, variantId: 'class_base', refKey: 'img_class', mediaObjectId: 'media_class',
      isPrimary: true, sortOrder: 0, timestamp })
    const model = new MockLanguageModelV3({ doStream: generatedText(JSON.stringify({ prompt: '同一教室的黑板正面', variants: [] })) })
    const deps = await runtimeDeps(model, production.dependencies)
    deps.assetIntentClassifier = async () => { throw new Error('row actions already provide exact scope') }
    const input = productionInput('assets.extract', '补上黑板视角')
    input.run = { ...input.run!, runIntent: { mode: 'fill_gaps', targetIds: ['var_class-base#blackboard'] } }
    await new AgentResponder(deps).streamAssistantMessage(input, () => {})
    expect(model.doStreamCalls).toHaveLength(1)
    const item = production.agentPlansRepository.plansForTest[0]!.planGraph!.items[0]!
    expect(item.identity).toMatchObject({ kind: 'asset_variant', variantId: 'class_base', renderKey: 'blackboard' })
    expect(item.nodes[0]?.mediaSlots[0]?.source).toEqual({ type: 'media_object', mediaObjectId: 'media_class' })
    const updated = await production.storyAssetsRepository.findAssetById('account_1', scene.id)
    expect(updated?.images).toHaveLength(1)
    expect(updated?.variants[0]?.productionContext?.references?.[0]?.description).toBe('黑板和讲台正面')
  })
})

describe('AgentResponder', () => {
  test('local breakdown never resolves a model or a prompt package', async () => {
    const deps = await runtimeDeps(undefined)
    deps.promptModulesService.captureRuntimePackage = async () => { throw new Error('Prompt lookup must not run') }
    const responder = new AgentResponder(deps, { resolve: async () => { throw new Error('Model lookup must not run') } } as unknown as AiChatModelBindingResolver)
    await expect(responder.streamAssistantMessage(assistantInput('writing.episode_breakdown'), () => {})).rejects.toMatchObject({ code: 'SCRIPT_BATCH_INVALID' })
  })
  test('runs conversation.general for runs without a chain key', async () => {
    const model = new MockLanguageModelV3({
      doStream: generatedText('Plain response.'),
    })
    const responder = new AgentResponder(await runtimeDeps(model))

    const deltas: string[] = []
    const result = await responder.streamAssistantMessage(assistantInput(), (chunk) => {
      deltas.push(chunk.delta)
    })

    expect(result.parts).toEqual([{ type: 'text', text: 'Plain response.' }])
    expect(deltas).toEqual(['Plain response.'])
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('工作流画布')
  })

  test('canvas conversation receives document text and refuses to silently omit unreadable documents', async () => {
    const model = new MockLanguageModelV3({ doStream: generatedText('Document understood.') })
    const responder = new AgentResponder(await runtimeDeps(model))
    const input = assistantInput()
    input.history[0]!.parts.push({ type: 'file', mediaObjectId: 'reference', name: 'reference.pdf', extracted: { text: 'The room has a single west-facing window.' } })
    await responder.streamAssistantMessage(input, () => undefined)
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('The room has a single west-facing window.')
    input.history[0]!.parts = [{ type: 'text', text: 'Read the document.' }, { type: 'file', mediaObjectId: 'missing', name: 'missing.docx' }]
    await expect(responder.streamAssistantMessage(input, () => undefined)).rejects.toThrow('Attachment bodies are not available')
    expect(model.doStreamCalls).toHaveLength(1)
  })

  test('streams writing chain text through the assembled chain prompt', async () => {
    const model = new MockLanguageModelV3({
      doStream: {
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 'text_1' },
            { type: 'text-delta', id: 'text_1', delta: 'Novel ' },
            { type: 'text-delta', id: 'text_1', delta: 'draft.' },
            { type: 'text-end', id: 'text_1' },
            { type: 'finish', finishReason, usage },
          ],
          initialDelayInMs: null,
          chunkDelayInMs: null,
        }),
      },
    })
    const phases: Array<{ phase: string; status: string }> = []
    const responder = new AgentResponder(await runtimeDeps(model))
    const deltas: string[] = []

    const result = await responder.streamAssistantMessage({
      ...assistantInput('writing.novel'),
      publishStep: (step) => {
        if (step.status !== 'delta') {
          phases.push({ phase: step.stepId, status: step.status })
        }
      },
    }, (chunk) => {
      deltas.push(chunk.delta)
    })

    expect(result).toEqual({
      parts: [{ type: 'text', text: 'Novel draft.' }],
      status: 'sent',
    })
    expect(deltas).toEqual(['Novel ', 'draft.'])
    expect(phases).toEqual([
      { phase: 'chain.generate', status: 'start' },
      { phase: 'chain.generate', status: 'complete' },
    ])
    expect(model.doStreamCalls[0]?.prompt.at(-1)).toEqual({
      role: 'user',
      content: [{ type: 'text', text: 'Write it.' }],
    })
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('最终面向用户的创作输出必须使用简体中文')
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('小说起草风格')
  })

  test('passes latest user image attachments to writing chain model calls', async () => {
    const model = new MockLanguageModelV3({
      doStream: {
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start', warnings: [] },
            { type: 'text-start', id: 'text_1' },
            { type: 'text-delta', id: 'text_1', delta: 'Draft.' },
            { type: 'text-end', id: 'text_1' },
            { type: 'finish', finishReason, usage },
          ],
          initialDelayInMs: null,
          chunkDelayInMs: null,
        }),
      },
    })
    const deps = await runtimeDeps(model)
    const responder = new AgentResponder({
      ...deps,
      attachmentReader: new ChatAttachmentReader({
        readBody: async () => new TextEncoder().encode('image-bytes'),
      }),
    })

    await responder.streamAssistantMessage({
      ...assistantInput('writing.novel'),
      history: [{
        accountId: 'account_1',
        createdAt: timestamp,
        id: 'message_1',
        orderIndex: 0,
        parts: [
          { type: 'text', text: 'Describe this picture.' },
          { mediaObjectId: 'media_ref_1', mimeType: 'image/png', type: 'image' },
        ],
        role: 'user',
        status: 'sent',
        threadId: 'thread_1',
        updatedAt: timestamp,
      }],
    }, () => undefined)

    const lastMessage = model.doStreamCalls[0]?.prompt.at(-1)
    expect(lastMessage?.role).toBe('user')
    const content = lastMessage?.content as Array<{ type: string; mediaType?: string }>
    expect(content.some((part) => part.type === 'file' && part.mediaType === 'image/png')).toBe(true)
  })

  test('returns a storyboard document part for the storyboard chain', async () => {
    const storyboard = '#shot 1\nduration: 3s\n---\n李华开场 @char_lihua'
    const model = new MockLanguageModelV3({
      doStream: generatedText(storyboard),
    })
    const responder = new AgentResponder(await runtimeDeps(model))

    const result = await responder.streamAssistantMessage(assistantInput('writing.storyboard'), () => undefined)

    expect(result.status).toBe('sent')
    // The chain backfills a stable shot id deterministically; the rest
    // of the document is byte-identical to the model output.
    const documentPart = result.parts[0] as { protocol: string; text: string; type: string }
    expect(documentPart.type).toBe('document')
    expect(documentPart.protocol).toBe('storyboard')
    expect(documentPart.text).toMatch(/^#shot 1 \[sh_[a-z0-9]{4,8}\]\nduration: 3s\n---\n李华开场 @char_lihua$/)
    expect(result.parts[1]).toEqual({
      text: '分镜表已生成。',
      type: 'text',
    })
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('仅返回本次写入范围内的镜头块')
    expect(storyboardWritingChain.definition.contextNeeds.documents).toEqual({ episodeScript: true })
    expect(storyboardWritingChain.definition.contextNeeds.styleProfile).toBe(true)
  })

  test.each([
    ['missing', 'generate'], ['missing', 'revise'], ['empty', 'generate'], ['empty', 'revise'],
  ] as const)('initial storyboard from three grids treats duration as a constraint: %s / %s', async (state, mode) => {
    const production = await productionDependencies()
    if (state === 'empty') {
      const document = await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
        content: '#shot 1 [sh_old1]\nduration: 5s\n---\nOld draft.', docType: 'storyboard', format: 'storyboard',
        scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
      })
      await production.dependencies.storyDocumentsService.saveDocument('account_1', document.id, { content: '', expectedVersion: document.version })
    }
    const request = '上面三张宫格图分别是本集的分镜宫格图，一个镜头 13-15秒，整体1-2分钟，完成生成完整分镜表'
    const storyboard = Array.from({ length: 6 }, (_, index) => `#shot ${index + 1} [sh_${String(index + 1).padStart(4, '0')}]\nduration: 14s\n---\n宫格中的第${index + 1}个画面。`).join('\n\n')
    const model = new MockLanguageModelV3({ doStream: generatedText(storyboard) })
    const responder = new AgentResponder({ ...await runtimeDeps(model, production.dependencies),
      attachmentReader: new ChatAttachmentReader({ readBody: async (_accountId, id) => new TextEncoder().encode(id) }),
    })
    const input = productionInput('writing.storyboard', '', [{ type: 'text', text: request },
      ...Array.from({ length: 3 }, (_, index) => ({ type: 'image' as const, mediaObjectId: `grid-${index}`, mimeType: 'image/png' })),
    ])
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard' }, runIntent: { mode } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts[0]).toMatchObject({ type: 'document', protocol: 'storyboard', text: storyboard })
    expect(model.doStreamCalls).toHaveLength(1)
    const prompt = model.doStreamCalls[0]!.prompt
    expect(prompt.flatMap(message => Array.isArray(message.content) ? message.content.filter(part => part.type === 'file' && part.mediaType === 'image/png') : [])).toHaveLength(3)
    expect(JSON.stringify(prompt)).toContain(request)
    expect(JSON.stringify(prompt)).not.toContain('仅修改这些镜头')
    expect(JSON.stringify(prompt)).not.toContain('这是差量修订')
    expect(production.agentPlansRepository.plansForTest).toHaveLength(0)
  })

  test('a declared re-division may merge earlier shots into fewer units; their ids are not required back', async () => {
    const production = await productionDependencies()
    // Four one-line shots (canary 2026-11-24): the person asked for longer units with cuts inside.
    const current = Array.from({ length: 4 }, (_, index) => `#shot ${index + 1} [sh_old${index + 1}]\nduration: 4s\n---\n【构图1｜0–4秒｜近景】第${index + 1}句。`).join('\n\n')
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: current, docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    const rewritten = [
      '#shot 1 [sh_old1]', 'duration: 8s', '---', '【构图1｜0–4秒｜近景】第1句。', '【构图2｜4–8秒｜反打】第2句。', '',
      '#shot 2 [sh_new9]', 'duration: 8s', '---', '【构图1｜0–4秒｜近景】第3句。', '【构图2｜4–8秒｜双人】第4句。',
    ].join('\n')
    const model = new MockLanguageModelV3({ doStream: generatedText(rewritten) })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('writing.storyboard', '一个镜头是一次视频生成，镜头内切。')
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard' }, runIntent: { mode: 'write_episode_storyboard', redivide: true } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts[0]).toMatchObject({ type: 'document', protocol: 'storyboard' })
    expect(JSON.stringify(model.doStreamCalls[0]!.prompt)).toContain('这是重新划分')
    const text = (result.parts[0] as { text: string }).text
    expect(text).toContain('[sh_old1]')
    expect(text).toContain('[sh_new9]')
    expect(text).not.toContain('sh_old2')
    // Accepted as written: no repair round asked for the earlier ids.
    expect(model.doStreamCalls).toHaveLength(1)
  })

  test('merges a differential storyboard revision without changing untouched shots', async () => {
    const production = await productionDependencies()
    const current = [
      '#shot 1 [sh_a1b2]', 'duration: 3s', '---', 'Keep this exactly.', '',
      '#shot 2 [sh_c3d4]', 'duration: 5s', '---', 'Old body.', '',
      '#shot 3 [sh_e5f6]', 'duration: default', '---', 'Also unchanged.',
    ].join('\n')
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: current,
      docType: 'storyboard',
      format: 'storyboard',
      scope: { id: 'project_1', type: 'project' },
      title: 'Storyboard',
    })
    const changed = ['#shot 2 [sh_c3d4]', 'duration: 5s', '---', 'New body.'].join('\n')
    const model = new MockLanguageModelV3({ doStream: generatedText(changed) })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('writing.storyboard', '只修改第二镜。')
    input.run = {
      assistantMessageId: 'assistant_storyboard_revise',
      chainKey: 'writing.storyboard',
      documentTarget: { docType: 'storyboard' },
      id: 'run_storyboard_revise',
      runIntent: { mode: 'revise' },
    }

    const result = await responder.streamAssistantMessage(input, () => undefined)
    const part = result.parts[0]
    expect(part?.type).toBe('document')
    if (part?.type !== 'document') {
      throw new Error('expected storyboard document part')
    }
    expect(part.text).toBe(current.replace('Old body.', 'New body.'))
    expect(part.changes).toEqual([{
      after: changed,
      before: ['#shot 2 [sh_c3d4]', 'duration: 5s', '---', 'Old body.'].join('\n'),
      shotId: 'sh_c3d4',
    }])
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('只返回实际改动的 #shot 块')
  })

  test('a row-scoped storyboard revision ignores model changes to neighbouring shots', async () => {
    const production = await productionDependencies()
    const current = '#shot 1 [sh_a1b2]\nduration: 5s\n---\nKeep this shot.\n\n#shot 2 [sh_c3d4]\nduration: 5s\n---\nPlaceholder.'
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: current, docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    const model = new MockLanguageModelV3({ doStream: generatedText(current.replace('Keep this shot.', 'Unrequested change.').replace('Placeholder.', 'A reaction shot.')) })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('writing.storyboard', 'Fill the second shot.')
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard' }, runIntent: { mode: 'revise', targetIds: ['sh_c3d4'] } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts[0]).toMatchObject({ type: 'document', text: current.replace('Placeholder.', 'A reaction shot.') })
    expect(model.doStreamCalls).toHaveLength(1)
  })

  for (const request of ['改写第二镜，增加一个反应。', '改写第2镜，增加一个反应。', '参考第一镜改写第二镜']) test(`natural storyboard requests bind a named shot: ${request}`, async () => {
    const production = await productionDependencies()
    const current = '#shot 1 [sh_a1b2]\nduration: 5s\n---\nKeep this shot.\n\n#shot 2 [sh_c3d4]\nduration: 5s\n---\nPlaceholder.'
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: current, docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    const model = new MockLanguageModelV3({ doStream: generatedText(current.replace('Keep this shot.', 'Unrequested change.').replace('Placeholder.', 'A reaction shot.')) })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('writing.storyboard', request)
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard' }, runIntent: { mode: 'revise' } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts[0]).toMatchObject({ type: 'document', text: current.replace('Placeholder.', 'A reaction shot.') })
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('sh_c3d4')
    expect(model.doStreamCalls).toHaveLength(1)
  })

  for (const request of ['改写第99镜', '第二镜不好', '改写这一镜', '改写第二集的第一镜']) test(`unclear classified requests do not call the writing model or modify the document: ${request}`, async () => {
    const production = await productionDependencies()
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: '#shot 1 [sh_a1b2]\nduration: 5s\n---\nFirst.\n\n#shot 2 [sh_c3d4]\nduration: 5s\n---\nSecond.',
      docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    const model = new MockLanguageModelV3({ doStream: generatedText('Should not run') })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('writing.storyboard', request)
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard' }, runIntent: { mode: 'revise' } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts.every(part => part.type === 'text' || part.type === 'run_confirmation')).toBe(true)
    expect(model.doStreamCalls).toHaveLength(0)
  })

  test('video revision without a storyboard explains the missing prerequisite', async () => {
    const production = await productionDependencies()
    const model = new MockLanguageModelV3({ doStream: generatedText('Should not run') })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('production.storyboard_to_video', '第三镜不好')
    input.run = { ...input.run!, runIntent: { mode: 'revise' } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts).toEqual([{ type: 'text', text: expect.stringContaining('没有可修改的分镜') }])
    expect(model.doStreamCalls).toHaveLength(0)
  })

  test('initial document-backed planning returns an atomic server commit instead of browser insertion', async () => {
    const production = await productionDependencies()
    const document = await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: '#shot 1 [sh_a1b2]\nduration: 5s\n---\nFirst.',
      docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    const model = new MockLanguageModelV3({ doStream: generatedText('duration: 5s\n---\nFirst.') })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('production.storyboard_to_video', '编排分镜视频')
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard', baseVersion: document.version }, runIntent: { mode: 'generate' } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts[0]).toMatchObject({ type: 'document', text: document.content,
      videoSync: { documentId: document.id, baseVersion: 1, expectedBindings: [{ shotId: 'sh_a1b2' }], items: [{ identity: { shotId: 'sh_a1b2' } }] } })
    expect(result.parts.some(part => part.type === 'plan')).toBe(false)
    expect(model.doStreamCalls).toHaveLength(1)
  })

  test('a named shot without a previous video plan does not generate every shot', async () => {
    const production = await productionDependencies()
    const document = await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: '#shot 1 [sh_a1b2]\nduration: 5s\n---\nFirst.\n\n#shot 2 [sh_c3d4]\nduration: 5s\n---\nSecond.',
      docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    const replies = [generatedText('#shot 2 [sh_c3d4]\nduration: 5s\n---\nSecond in soft light.'), generatedText('duration: 5s\n---\nSecond in soft light.')]
    const model = new MockLanguageModelV3({ doStream: async () => replies.shift()! })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('production.storyboard_to_video', '改写第二镜的视频提示词，增加光线细节。')
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard' }, runIntent: { mode: 'revise' } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts[0]).toMatchObject({ type: 'document', videoSync: { documentId: document.id,
      expectedBindings: [{ shotId: 'sh_c3d4' }], items: [{ identity: { shotId: 'sh_c3d4' } }] } })
    expect(model.doStreamCalls).toHaveLength(2)
    expect(result.parts[0]?.type === 'document' && result.parts[0].text).toContain('First.')
  })

  test('the agent\'s prompt revision recompiles the named shot and leaves its storyboard text as it is', async () => {
    const production = await productionDependencies()
    const document = await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: '#shot 1 [sh_a1b2]\nduration: 5s\n---\nFirst.\n\n#shot 2 [sh_c3d4]\nduration: 5s\n---\nSecond.',
      docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    const model = new MockLanguageModelV3({ doStream: generatedText('duration: 5s\n---\nSecond in soft light.') })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('production.storyboard_to_video', '第二镜的视频提示词增加光线细节。')
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard', baseVersion: document.version }, runIntent: { mode: 'fill_gaps', targetIds: ['sh_c3d4'], skipReview: true } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts[0]).toMatchObject({ type: 'document', text: document.content, videoSync: { documentId: document.id,
      expectedBindings: [{ shotId: 'sh_c3d4' }], items: [{ identity: { shotId: 'sh_c3d4' } }] } })
    expect(model.doStreamCalls).toHaveLength(1)
  })

  for (const damaged of ['', 'The first shot was accidentally pasted as plain text.', '#shot 1 [sh_a1b2]\nduration: 5s\n---\nKeep this shot.\n\nduration: 5s\n---\nA block whose header was deleted.', '[sh_a1b2]\nduration: 5s\n---\nKeep this shot.']) {
    test(`recovers a saved storyboard draft in revise mode: ${damaged || 'empty'}`, async () => {
      const production = await productionDependencies()
      const restored = '#shot 1 [sh_a1b2]\nduration: 5s\n---\nKeep this shot.'
      const original = await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
        content: restored, docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
      })
      const saved = await production.dependencies.storyDocumentsService.saveDocument('account_1', original.id, { content: damaged, expectedVersion: original.version })
      const model = new MockLanguageModelV3({ doStream: generatedText(restored) })
      const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
      const input = productionInput('writing.storyboard', '修复分镜并重新生成完整分镜表。')
      input.run = { ...input.run!, documentTarget: { docType: 'storyboard', baseVersion: saved.version }, runIntent: { mode: 'revise' } }
      const result = await responder.streamAssistantMessage(input, () => undefined)
      expect(result.parts[0]).toMatchObject({ type: 'document', text: restored })
      expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).not.toContain('这是差量修订')
      expect(model.doStreamCalls).toHaveLength(1)
      // Exercise the terminal save as well: a malformed base still has history
      // and must not prevent a validated replacement from being committed.
      expect(await production.dependencies.storyDocumentsService.saveFromRun({
        accountId: 'account_1', content: restored, scope: { id: 'project_1', type: 'project' },
        source: { chainKey: 'writing.storyboard', messageId: 'recovery_message' },
        target: input.run.documentTarget!,
      })).toMatchObject({ kind: 'committed', document: { content: restored, version: saved.version + 1 } })
      expect(await production.dependencies.storyDocumentsService.getVersion('account_1', original.id, saved.version)).toMatchObject({ content: damaged })
    })
  }

  test('does not widen a targeted revision to recover a malformed storyboard or call the model', async () => {
    const production = await productionDependencies()
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: '[sh_zz99]\nduration: 5s\n---\nOrphaned block.\n\n#shot 1 [sh_a1b2]\nduration: 5s\n---\nKeep this shot.', docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    const model = new MockLanguageModelV3({ doStream: generatedText('unused') })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('writing.storyboard', 'Fill this shot.')
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard' }, runIntent: { mode: 'revise', targetIds: ['sh_a1b2'] } }
    await expect(responder.streamAssistantMessage(input, () => undefined)).rejects.toThrow('请先修复分镜格式')
    expect(model.doStreamCalls).toHaveLength(0)
  })

  test('repairs an incomplete recovery response before it can discard existing shot identities', async () => {
    const production = await productionDependencies()
    const first = '#shot 1 [sh_a1b2]\nduration: 5s\n---\n甲：“你好。”'
    const restored = `${first}\n\n#shot 2 [sh_c3d4]\nduration: 5s\n---\n乙：“请进。”`
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: restored.replace('duration: 5s', 'duration: broken'), docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    let calls = 0
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(++calls === 1 ? first : restored) })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('writing.storyboard', '修复分镜格式。')
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard' }, runIntent: { mode: 'revise' } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts[0]).toMatchObject({ type: 'document', text: restored })
    expect(model.doStreamCalls).toHaveLength(2)
    expect(JSON.stringify(model.doStreamCalls[1]?.prompt)).toContain('sh_c3d4')
  })

  test('compiles and persists a single-shot plan with upload slots', async () => {
    const { agentPlansRepository, dependencies } = await productionDependencies()
    const model = new MockLanguageModelV3({
      doStream: generatedText(`duration: 6s
aspect: 9:16
plan: i2v
---
李华自拍开场 @upload_1，展示产品细节 @upload_2。`),
    })
    const responder = new AgentResponder(await runtimeDeps(model, dependencies))
    const phases: Array<{ phase: string; status: string }> = []

    const result = await responder.streamAssistantMessage({
      ...productionInput('production.single_shot', 'Create one product shot.', [
        { type: 'text', text: 'Create one product shot.' },
        { mediaObjectId: 'media_upload_1', type: 'image' },
        { mediaObjectId: 'media_upload_2', name: 'product.png', type: 'file', mimeType: 'image/png' },
      ]),
      publishStep: (step) => {
        if (step.status !== 'delta') {
          phases.push({ phase: step.stepId, status: step.status })
        }
      },
    }, () => undefined)

    expect(result.parts[0]).toMatchObject({
      blockedCount: 0,
      chainKey: 'production.single_shot',
      failedCount: 0,
      itemCount: 1,
      status: 'planned',
      type: 'plan',
    })
    const plan = agentPlansRepository.plansForTest[0]
    expect(plan).toMatchObject({
      assistantMessageId: 'assistant_message_1',
      chainKey: 'production.single_shot',
      status: 'planned',
      threadId: 'thread_1',
      workflowId: 'workflow_1',
    })
    const videoNode = plan?.planGraph?.items[0]?.nodes.at(-1)
    expect(videoNode?.nodeType).toBe('video_generation')
    // Single-shot ignores project assets by design: only the current
    // message's uploads land in slots, never asset imagery.
    expect(videoNode?.mediaSlots.map((slot) => [slot.source, slot.slot])).toEqual([
      [{ type: 'media_object', mediaObjectId: 'media_upload_1' }, 'referenceImages'],
      [{ type: 'media_object', mediaObjectId: 'media_upload_2' }, 'referenceImages'],
    ])
    expect(phases).toEqual([
      { phase: 'item.1.generate', status: 'start' },
      { phase: 'item.1.generate', status: 'complete' },
      { phase: 'item.1.compile', status: 'start' },
      { phase: 'item.1.compile', status: 'complete' },
      { phase: 'plan.persist', status: 'start' },
      { phase: 'plan.persist', status: 'complete' },
    ])
  })

  test('re-running the same assistant run reuses the persisted plan', async () => {
    const { agentPlansRepository, dependencies } = await productionDependencies()
    const model = new MockLanguageModelV3({
      doStream: generatedText(`duration: 6s
plan: t2v
---
Same plan output.`),
    })
    const responder = new AgentResponder(await runtimeDeps(model, dependencies))
    const input = productionInput('production.single_shot', 'Idempotent shot.')

    const first = await responder.streamAssistantMessage(input, () => undefined)
    const second = await responder.streamAssistantMessage(input, () => undefined)

    expect(agentPlansRepository.plansForTest).toHaveLength(1)
    const firstPart = first.parts[0]
    const secondPart = second.parts[0]
    if (firstPart?.type !== 'plan' || secondPart?.type !== 'plan') {
      throw new Error('expected plan parts')
    }
    expect(secondPart.planId).toBe(firstPart.planId)
    expect(model.doStreamCalls).toHaveLength(1)
  })

  test('compiles storyboard shots with an imageless asset and cap-truncated items', async () => {
    const { agentPlansRepository, dependencies } = await productionDependencies()
    const uploadRefs = Array.from({ length: 20 }, (_unused, index) => `@upload_${index + 1}`).join(' ')
    const model = new MockLanguageModelV3({
      doStream: async () => {
        const callIndex = model.doStreamCalls.length
        if (callIndex === 1) {
          return generatedText(`duration: 5s
---
李华拿起蚕豆袋 @char_lihua @img_beans，口播 @voice_lihua。`)
        }
        return generatedText(`duration: 5s
---
阿明进入画面 @char_aming ${uploadRefs}.`)
      },
    })
    const responder = new AgentResponder({ ...await runtimeDeps(model, dependencies),
      attachmentReader: new ChatAttachmentReader({ readBody: async () => new TextEncoder().encode('reference-image') }) })
    const phases: Array<{ phase: string; status: string }> = []
    const storyboard = `#shot 1 - Hook
duration: 5s
---
李华开场介绍蚕豆袋。

#shot 2 - Proof
duration: 5s
---
第二镜展示大量参考图和缺失角色阿明@char_aming。`

    const result = await responder.streamAssistantMessage({
      ...productionInput('production.storyboard_to_video', storyboard, [
        { type: 'text', text: storyboard },
        ...Array.from({ length: 20 }, (_unused, index) => ({
          mediaObjectId: `media_upload_${index + 1}`,
          type: 'image' as const,
        })),
      ]),
      publishStep: (step) => {
        if (step.status !== 'delta') {
          phases.push({ phase: step.stepId, status: step.status })
        }
      },
    }, () => undefined)

    // An asset without an image no longer blocks its shot: it is rendered from words and reported.
    expect(result.parts[0]).toMatchObject({
      blockedCount: 0,
      chainKey: 'production.storyboard_to_video',
      failedCount: 0,
      itemCount: 2,
      status: 'planned',
      type: 'plan',
    })
    const plan = agentPlansRepository.plansForTest[0]
    expect(plan?.items.map((item) => item.status)).toEqual(['planned', 'planned'])
    expect(plan?.planGraph?.items[0]?.nodes.at(-1)?.prompt).toContain('图1')
    expect(plan?.planGraph?.items[0]?.nodes.at(-1)?.prompt).toContain('声音参考音频1')
    expect(plan?.planGraph?.items[1]?.report.adjustments.some((item) => item.code === 'reference_cap_truncated')).toBe(true)
    expect(plan?.planGraph?.items[1]?.report.blockedRefs).toEqual([])
    expect(plan?.planGraph?.items[1]?.report.issues).toContainEqual(expect.objectContaining({ code: 'reference_without_image', params: { refKey: 'char_aming' } }))
    expect(plan?.planGraph?.items[1]?.nodes.at(-1)?.prompt).toContain('阿明进入画面')
    expect(plan?.planGraph?.items[1]?.nodes.at(-1)?.prompt).not.toContain('@char_aming')
    expect(phases).toContainEqual({ phase: 'storyboard.parse', status: 'start' })
    expect(phases.at(0)).toEqual({ phase: 'storyboard.intent.route', status: 'complete' })
    expect(phases).toContainEqual({ phase: 'storyboard.parse', status: 'complete' })
    expect(phases).toContainEqual({ phase: 'item.1.generate', status: 'start' })
    expect(phases).toContainEqual({ phase: 'item.2.generate', status: 'start' })
    expect(phases.at(-1)).toEqual({ phase: 'plan.persist', status: 'complete' })
  })

  test('video retries reuse validated shots, including repaired shots, and replace the partial plan atomically', async () => {
    const production = await productionDependencies()
    const first = '李华@char_lihua 在窗边。\n李华：“请坐。”'
    const second = '李华@char_lihua 走到桌边。\n李华：“不要放弃。”'
    const content = `#shot 1 [sh_a1b2]\nduration: 5s\n---\n${first}\n\n#shot 2 [sh_c3d4]\nduration: 5s\n---\n${second}`
    const document = await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content, docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    let round = 1
    const model = new MockLanguageModelV3({ doStream: async ({ prompt }) => {
      const text = prompt.map(message => typeof message.content === 'string' ? message.content
        : message.content.map(part => 'text' in part ? part.text : '').join('\n')).join('\n')
      const isFirst = [...text.matchAll(/"shotIndex":(\d+)/g)].at(-1)?.[1] === '1'
      // Round one: shot one passes its repair, shot two exhausts both repairs.
      const malformed = round === 1 && !(isFirst && text.includes('Invalid output:'))
      return generatedText(`duration: 5s\n---\n${malformed ? '' : isFirst ? first : second}`)
    } })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('production.storyboard_to_video', '把当前分镜表编译成视频节点。')
    input.run = { ...input.run!, attempt: 1, documentTarget: { docType: 'storyboard', baseVersion: 1 } }
    // The shot that compiled lands; the one that did not is named beside it and nothing is thrown.
    const partial = (await responder.streamAssistantMessage(input, () => undefined)).parts.find(part => part.type === 'document')!
    expect(partial.videoSync?.items.map(item => item.identity)).toEqual([{ kind: 'shot', documentId: document.id, shotId: 'sh_a1b2' }])
    expect(partial.videoSync?.expectedBindings).toEqual([{ shotId: 'sh_a1b2' }])
    expect(partial.videoFailures).toEqual([{ shot: 2, shotId: 'sh_c3d4', repairAttempts: 2, reason: expect.stringContaining('no video prompt') }])
    expect(model.doStreamCalls).toHaveLength(5)
    const saved = production.agentPlansRepository.plansForTest[0]!
    expect(saved.status).toBe('partial')
    expect(saved.items.map(item => item.status)).toEqual(['planned', 'failed'])
    const firstPrompt = saved.planGraph!.items[0]!.nodes.at(-1)!.prompt
    round = 2
    input.run.attempt = 2
    const reused: string[] = []
    input.publishStep = step => { if (step.data?.reused) reused.push(step.stepId) }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(model.doStreamCalls).toHaveLength(6)
    expect(reused).toContain('item.1.generate')
    const updated = production.agentPlansRepository.plansForTest[0]!
    expect(production.agentPlansRepository.plansForTest).toHaveLength(1)
    expect(updated).toMatchObject({ id: saved.id, createdAt: saved.createdAt, status: 'planned' })
    expect(updated.items.map(item => item.status)).toEqual(['planned', 'planned'])
    expect(updated.planGraph!.items[0]!.nodes.at(-1)!.prompt).toBe(firstPrompt)
    const proposal = result.parts.find(part => part.type === 'document')!
    expect(proposal.videoSync?.planId).toBe(updated.id)
    expect(proposal.videoSync?.items).toEqual(updated.planGraph!.items)
    expect((await production.dependencies.storyDocumentsService.getDocument('account_1', document.id)).content).toBe(content)

    // An unchanged repeated attempt is free of new model calls.
    await responder.streamAssistantMessage(input, () => undefined)
    expect(model.doStreamCalls).toHaveLength(6)
    // Changed user instructions must invalidate the checkpoint.
    input.history[0]!.parts = [{ type: 'text', text: '增加柔和光线，重新编译视频提示词。' }]
    await responder.streamAssistantMessage(input, () => undefined)
    expect(model.doStreamCalls).toHaveLength(8)
    // Model settings, asset references and document edits also invalidate reuse.
    const profile = await production.dependencies.generationProfileService.resolve('account_1', { projectId: 'project_1' })
    await production.dependencies.generationProfileService.upsertLayer('account_1', { scope: { id: 'project_1', type: 'project' },
      imageDefaults: profile.imageDefaults, videoDefaults: { ...profile.videoDefaults, aspectRatio: '9:16' } })
    await responder.streamAssistantMessage(input, () => undefined)
    expect(model.doStreamCalls).toHaveLength(10)
    await production.dependencies.storyAssetsService.updateAsset('account_1', 'asset_lihua', { description: 'Updated character reference details.' })
    await responder.streamAssistantMessage(input, () => undefined)
    expect(model.doStreamCalls).toHaveLength(12)
    await production.dependencies.storyDocumentsService.saveDocument('account_1', document.id, {
      content: content.replace('在窗边', '在窗边低头'), expectedVersion: 1,
    })
    input.run.documentTarget!.baseVersion = 2
    await responder.streamAssistantMessage(input, () => undefined)
    expect(model.doStreamCalls).toHaveLength(14)
  })

  test('keeps current-shot context isolated without validating creative prose by keywords', async () => {
    const { agentPlansRepository, dependencies } = await productionDependencies()
    const current = '李华@char_lihua 在会议室放下原稿。\n李华：“请检查交付的原稿。”'
    // This fixture intentionally returns the neighbouring shot's prose to prove that creative
    // wording is not keyword-validated. It carries no explicit ref outside the current shot, so
    // the executable reference contract is tested independently rather than masked by this case.
    const next = '阿明在酒店递出信函。\n阿明：“明天一早去伦敦。”'
    const storyboard = `#shot 1 [sh_a1b2]\nduration: 8s\n---\n${current}\n\n#shot 2 [sh_c3d4]\nduration: 8s\n---\n${next}`
    const document = await dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: storyboard, docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    await dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: '整集剧本中的干扰对白：明天一早去伦敦。', docType: 'episode_script', format: 'screenplay', scope: { id: 'project_1', type: 'project' }, title: 'Script',
    })
    const model = new MockLanguageModelV3({ doStream: async ({ prompt }) => {
      const text = prompt.map(message => typeof message.content === 'string' ? message.content
        : message.content.map(part => 'text' in part ? part.text : '').join('\n')).join('\n')
      const isCurrent = text.includes('"shotIndex":1') && text.includes('唯一生成目标')
      const repair = text.includes('Invalid output:')
      return generatedText(`duration: 8s\n---\n${isCurrent && repair ? current : next}`)
    } })
    const input = productionInput('production.storyboard_to_video', '生成本集视频提示词。')
    const responder = new AgentResponder(await runtimeDeps(model, dependencies))
    await responder.streamAssistantMessage(input, () => undefined)
    const first = agentPlansRepository.plansForTest[0]?.planGraph?.items[0]
    expect(first?.identity).toEqual({ kind: 'shot', documentId: document.id, shotId: 'sh_a1b2' })
    expect(first?.nodes.at(-1)?.prompt).toContain('去伦敦')
    expect(first?.status).toBe('planned')
    expect(model.doStreamCalls).toHaveLength(2)
    const firstRequest = JSON.stringify(model.doStreamCalls[0]?.prompt)
    // The script reaches every shot only as context, named so (docs/design/agent-plaza/34 §6.3 P1.2);
    // the shot generated is still the current one.
    expect(firstRequest).toContain('## 文案（上下文：这部片里发生了什么）\\n整集剧本中的干扰对白')
    expect(firstRequest.split('整集剧本中的干扰对白').length).toBe(2)
    expect(firstRequest).toContain('明天一早去伦敦')
    expect(firstRequest).toContain('do not generate these shots')
  })

  test('a shot whose model call fails stays with that shot; a failure every shot shares ends the run', async () => {
    const bodies = ['李华@char_lihua 在窗边。\n李华：“请坐。”', '李华@char_lihua 走到桌边。\n李华：“不要放弃。”']
    const content = `#shot 1 [sh_a1b2]\nduration: 5s\n---\n${bodies[0]}\n\n#shot 2 [sh_c3d4]\nduration: 5s\n---\n${bodies[1]}`
    const providerError = (statusCode: number, body: string) => new APICallError({ message: body, url: 'https://relay.test/v1/chat/completions',
      requestBodyValues: {}, statusCode, responseBody: body, isRetryable: false })
    let failing = true
    const run = async (failure: (shot: number) => Error | undefined, rejectedPrompt?: string) => {
      const production = await productionDependencies()
      const document = await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
        content, docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
      })
      const model = new MockLanguageModelV3({ doStream: async ({ prompt }) => {
        const text = prompt.map(message => typeof message.content === 'string' ? message.content
          : message.content.map(part => 'text' in part ? part.text : '').join('\n')).join('\n')
        const shot = Number([...text.matchAll(/"shotIndex":(\d+)/g)].at(-1)?.[1] ?? 1)
        const error = failing ? failure(shot) : undefined
        // The failing call settles last, so the shot beside it has already been answered.
        if (error) { await new Promise(resolve => setTimeout(resolve, 20)); throw error }
        return generatedText(`duration: 5s\n---\n${bodies[shot - 1]}`)
      } })
      const input = productionInput('production.storyboard_to_video', '把当前分镜表编译成视频节点。')
      input.run = { ...input.run!, attempt: 1, documentTarget: { docType: 'storyboard', baseVersion: 1 } }
      const deps = await runtimeDeps(model, production.dependencies)
      // A model spec that refuses one shot's task while compiling it.
      const modelRegistry: typeof deps.modelRegistry = Object.create(deps.modelRegistry)
      modelRegistry.get = (kind, provider, name) => {
        const spec = deps.modelRegistry.get(kind, provider, name)
        return Object.assign(Object.create(spec), { prepareConfig: (config: Parameters<typeof spec.prepareConfig>[0]) => {
          if (rejectedPrompt && config.draft.prompt.includes(rejectedPrompt)) throw new Error('This task cannot be prepared.')
          return spec.prepareConfig(config)
        } })
      }
      const responder = new AgentResponder({ ...deps, modelRegistry })
      const writes = { count: 0 }
      for (const method of ['createPlan', 'replacePlan'] as const) {
        const write = production.agentPlansRepository[method].bind(production.agentPlansRepository) as (...args: unknown[]) => Promise<unknown>
        production.agentPlansRepository[method] = (async (...args: unknown[]) => { writes.count += 1; return write(...args) }) as never
      }
      return { document, input, model, production, responder, writes, result: responder.streamAssistantMessage(input, () => undefined) }
    }

    // One shot's request was refused upstream: the other lands and the refused one is named.
    const partial = await run(shot => shot === 2 ? providerError(400, '{"error":{"message":"request rejected"}}') : undefined)
    const part = (await partial.result).parts.find(part => part.type === 'document')!
    expect(part.videoSync?.items.map(item => item.identity)).toEqual([{ kind: 'shot', documentId: partial.document.id, shotId: 'sh_a1b2' }])
    expect(part.videoFailures).toEqual([{ shot: 2, shotId: 'sh_c3d4', repairAttempts: 0, reason: expect.any(String), messageKey: 'chat_error_ai_provider_request_rejected' }])
    // A run that reaches its result writes its plan once, not once per shot.
    expect(partial.writes.count).toBe(1)

    // No balance fails every shot alike: the run ends with that failure instead of a list of shots.
    const exhausted = await run(shot => shot === 2 ? providerError(402, '{"error":{"code":"insufficient_balance","message":"insufficient balance"}}') : undefined)
    await expect(exhausted.result).rejects.toMatchObject({ classification: { code: 'AI_PROVIDER_QUOTA_EXHAUSTED' } })
    // Ending early writes it once as well: the progress it leaves behind.
    expect(exhausted.writes.count).toBe(1)
    expect(exhausted.model.doStreamCalls).toHaveLength(2)
    // The shot that finished was saved into the run's plan as it completed; the other is still to come.
    const checkpoint = exhausted.production.agentPlansRepository.plansForTest[0]!
    expect(checkpoint.planGraph!.items.map(item => [item.key, item.status, item.report.issues[0]?.code]))
      .toEqual([['shot-1', 'planned', undefined], ['shot-2', 'failed', 'plan_item_pending']])
    expect(checkpoint.items[0]?.generatedText).toContain('请坐')

    // Retrying that same run picks up from its plan: one new request, and the plan it finishes is the same record.
    const resumed = await run(shot => shot === 2 ? providerError(402, '{"error":{"code":"insufficient_balance","message":"insufficient balance"}}') : undefined)
    await expect(resumed.result).rejects.toMatchObject({ classification: { code: 'AI_PROVIDER_QUOTA_EXHAUSTED' } })
    const resumedPlanId = resumed.production.agentPlansRepository.plansForTest[0]!.id
    failing = false
    const resumedSteps: string[] = []
    await resumed.responder.streamAssistantMessage({ ...resumed.input, run: { ...resumed.input.run!, attempt: 2 },
      publishStep: step => { if (step.data?.reused) resumedSteps.push(step.stepId) } }, () => undefined)
    expect(resumed.model.doStreamCalls).toHaveLength(3)
    expect(resumedSteps).toContain('item.1.generate')
    expect(resumed.production.agentPlansRepository.plansForTest).toHaveLength(1)
    expect(resumed.production.agentPlansRepository.plansForTest[0]).toMatchObject({ id: resumedPlanId, status: 'planned' })
    expect(resumed.production.agentPlansRepository.plansForTest[0]!.planGraph!.items.map(item => item.status)).toEqual(['planned', 'planned'])
    failing = true

    // Run again once the balance is back: the shot answered before the run ended is not paid for twice.
    failing = false
    const reused: string[] = []
    const retried = await exhausted.responder.streamAssistantMessage({ ...exhausted.input,
      run: { ...exhausted.input.run!, id: 'chat_assistant_run_retry' }, publishStep: step => { if (step.data?.reused) reused.push(step.stepId) } }, () => undefined)
    expect(exhausted.model.doStreamCalls).toHaveLength(3)
    expect(reused).toEqual(['item.1.generate'])
    expect(retried.parts.find(part => part.type === 'document')?.videoSync?.items).toHaveLength(2)
    failing = true

    // A shot the compiler cannot prepare fails alone, with the compiler's reason.
    const uncompiled = (await (await run(() => undefined, '不要放弃')).result).parts.find(part => part.type === 'document')!
    expect(uncompiled.videoSync?.items).toHaveLength(1)
    expect(uncompiled.videoFailures).toEqual([{ shot: 2, shotId: 'sh_c3d4', repairAttempts: 0, reason: 'This task cannot be prepared.', messageKey: 'chat_video_shot_compile_failed' }])

    // When no shot survives, the provider's own failure is reported rather than a shot list.
    const allRejected = await run(() => providerError(400, '{"error":{"message":"request rejected"}}'))
    await expect(allRejected.result).rejects.toMatchObject({ classification: { code: 'AI_PROVIDER_REQUEST_REJECTED' } })
  })

  test('keeps failed format repair bound to its source shot and creates no video node', async () => {
    const { agentPlansRepository, dependencies } = await productionDependencies()
    const storyboard = '#shot 1 [sh_a1b2]\nduration: 8s\n---\n李华@char_lihua 坐在会议室。\n李华：“请检查交付的原稿。”'
    const document = await dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: storyboard, docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    const model = new MockLanguageModelV3({ doStream: async () => generatedText('duration: 5s\n---\n') })
    const responder = new AgentResponder(await runtimeDeps(model, dependencies))
    await expect(responder.streamAssistantMessage(productionInput('production.storyboard_to_video', '生成本集视频提示词。'), () => undefined)).rejects.toThrow()
    const first = agentPlansRepository.plansForTest[0]?.planGraph?.items[0]
    expect(first?.identity).toEqual({ kind: 'shot', documentId: document.id, shotId: 'sh_a1b2' })
    expect(first?.nodes).toEqual([])
    expect(first?.report.issues[0]?.message).toContain('no video prompt')
    expect(model.doStreamCalls).toHaveLength(3)
  })

  describe('robustness: format and references never stop a shot', () => {
    test('dressed-up headers and loose durations compile without a repair round', async () => {
      const { agentPlansRepository, dependencies } = await productionDependencies()
      const model = new MockLanguageModelV3({ doStream: async () => generatedText('时长：5秒\n画幅：16：9\n---\n李华@char_lihua 在窗边坐下。') })
      const responder = new AgentResponder(await runtimeDeps(model, dependencies))
      const source = '**#shot 1 [SH_A1B2]**\n时长：5 秒\n---\n李华@char_lihua 在窗边坐下。'
      const result = await responder.streamAssistantMessage(productionInput('production.storyboard_to_video', source), () => undefined)
      expect(result.parts[0]).toMatchObject({ failedCount: 0, type: 'plan' })
      expect(model.doStreamCalls).toHaveLength(1)
      expect(agentPlansRepository.plansForTest[0]?.planGraph?.items[0]?.report.durationSeconds).toBeGreaterThan(0)
    })

    test('a ref the model invents gets one repair round, and a surviving one is dropped with a warning', async () => {
      const { agentPlansRepository, dependencies } = await productionDependencies()
      const model = new MockLanguageModelV3({ doStream: async () => generatedText('duration: 5s\n---\n李华@char_ghost 在窗边坐下。') })
      const responder = new AgentResponder(await runtimeDeps(model, dependencies))
      const result = await responder.streamAssistantMessage(productionInput('production.storyboard_to_video', '#shot 1 [sh_a1b2]\nduration: 5s\n---\n李华在窗边坐下。'), () => undefined)
      expect(result.parts[0]).toMatchObject({ failedCount: 0, type: 'plan' })
      expect(model.doStreamCalls).toHaveLength(2)
      expect(JSON.stringify(model.doStreamCalls[1]?.prompt)).toContain('@char_ghost')
      const item = agentPlansRepository.plansForTest[0]?.planGraph?.items[0]
      expect(item?.status).not.toBe('failed')
      expect(item?.report.issues).toContainEqual(expect.objectContaining({ code: 'unknown_reference', severity: 'warning' }))
      expect(item?.nodes.at(-1)?.prompt ?? '').not.toContain('char_ghost')
    })

    test('a stale ref in the storyboard is named to the model and reported, never fatal', async () => {
      const { agentPlansRepository, dependencies } = await productionDependencies()
      const model = new MockLanguageModelV3({ doStream: async () => generatedText('duration: 5s\n---\n李华@char_lihua 走进候车区。') })
      const responder = new AgentResponder(await runtimeDeps(model, dependencies))
      const result = await responder.streamAssistantMessage(productionInput('production.storyboard_to_video', '#shot 1 [sh_a1b2]\nduration: 5s\n---\n李华@char_lihua 走进候车区@scene_gone。'), () => undefined)
      expect(result.parts[0]).toMatchObject({ failedCount: 0, type: 'plan' })
      expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('@scene_gone')
      expect(agentPlansRepository.plansForTest[0]?.planGraph?.items[0]?.report.issues)
        .toContainEqual(expect.objectContaining({ code: 'source_reference_stale', severity: 'warning' }))
    })

    test('a storyboard with an unreadable block compiles the shots it can read and reports the rest', async () => {
      const { agentPlansRepository, dependencies } = await productionDependencies()
      const model = new MockLanguageModelV3({ doStream: async () => generatedText('duration: 5s\n---\n李华@char_lihua 在窗边坐下。') })
      const responder = new AgentResponder(await runtimeDeps(model, dependencies))
      const source = '#shot 1 [sh_a1b2]\nduration: 5s\n---\n李华@char_lihua 在窗边坐下。\n\n#shot 2 [sh_a1b2]\nduration: 5s\n---\n复制出来的一段。'
      const result = await responder.streamAssistantMessage(productionInput('production.storyboard_to_video', source), () => undefined)
      expect(result.parts[0]).toMatchObject({ type: 'plan' })
      const issues = agentPlansRepository.plansForTest[0]?.planGraph?.items.flatMap(item => item.report.issues) ?? []
      expect(issues).toContainEqual(expect.objectContaining({ code: 'storyboard_format', severity: 'warning' }))
    })

    test('a compiled shot records what it was compiled from', async () => {
      const { agentPlansRepository, dependencies } = await productionDependencies()
      const model = new MockLanguageModelV3({ doStream: async () => generatedText('duration: 5s\n---\n李华@char_lihua 在窗边坐下。') })
      const responder = new AgentResponder(await runtimeDeps(model, dependencies))
      await responder.streamAssistantMessage(productionInput('production.storyboard_to_video', '#shot 1 [sh_a1b2]\nduration: 5s\n---\n李华@char_lihua 在窗边坐下。'), () => undefined)
      const inputs = agentPlansRepository.plansForTest[0]?.planGraph?.items[0]?.compileInputs
      expect(inputs?.shot).toBe(shotTextDigest({ body: '李华@char_lihua 在窗边坐下。', duration: { kind: 'seconds', seconds: 5 } }))
    })
  })

  test('video compilation accepts long speech without a fixed-rate rejection or repair', async () => {
    const { agentPlansRepository, dependencies } = await productionDependencies()
    const body = `李华：“${'原稿已经交付请检查。'.repeat(20)}”`
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(`duration: 5s\n---\n${body}`) })
    const responder = new AgentResponder(await runtimeDeps(model, dependencies))
    const source = `#shot 1 [sh_a1b2]\nduration: 5s\n---\n${body}`
    const result = await responder.streamAssistantMessage(productionInput('production.storyboard_to_video', source), () => undefined)
    expect(result.parts[0]).toMatchObject({ failedCount: 0, type: 'plan' })
    expect(agentPlansRepository.plansForTest[0]?.items[0]?.generatedText).toContain(body)
    expect(model.doStreamCalls).toHaveLength(1)
  })

  test('hydrates explicit scene and image refs outside the selected shot context', async () => {
    const production = await productionDependencies()
    await production.storyAssetsRepository.createAsset({
      accountId: 'account_1',
      assetType: 'scene',
      defaultVariant: {
        id: 'asset_station_base',
        refKey: 'var_station-base',
        stateKey: 'base',
        title: '默认场景',
      },
      id: 'asset_station',
      name: '候车区',
      refKey: 'scene_station',
      scope: { id: 'project_1', type: 'project' },
      timestamp,
    })
    await production.storyAssetsRepository.createImage({
      accountId: 'account_1',
      id: 'img_station_anchor_id',
      isPrimary: true,
      mediaObjectId: 'media_station_anchor',
      refKey: 'img_station-anchor',
      sortOrder: 0,
      storyAssetId: 'asset_station',
      timestamp,
      variantId: 'asset_station_base',
    })
    await production.storyAssetsRepository.createImage({
      accountId: 'account_1',
      id: 'img_station_detail_id',
      isPrimary: false,
      mediaObjectId: 'media_station_detail',
      refKey: 'img_station-detail',
      sortOrder: 1,
      storyAssetId: 'asset_station',
      timestamp,
      variantId: 'asset_station_base',
    })
    const storyboard = [
      '#shot 1 [sh_target]\nduration: 5s\n---\n李华@char_lihua 走进画面。',
      '#shot 2 [sh_station]\nduration: 5s\n---\n候车区@scene_station，使用场景特写@img_station-detail。',
    ].join('\n\n')
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: storyboard,
      docType: 'storyboard',
      format: 'storyboard',
      scope: { id: 'project_1', type: 'project' },
      title: 'Storyboard',
    })
    const model = new MockLanguageModelV3({
      doStream: generatedText('duration: 5s\n---\n李华@char_lihua 在候车区@scene_station 使用场景特写@img_station-detail。'),
    })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))

    const input = productionInput('production.storyboard_to_video', '补齐第一镜的视频提示词。')
    input.run = { ...input.run!, runIntent: { mode: 'fill_gaps', targetIds: ['sh_target'] } }
    const result = await responder.streamAssistantMessage(input, () => undefined)

    expect(result.parts[0]).toMatchObject({
      type: 'document',
      videoSync: { items: [expect.objectContaining({ status: 'planned' })] },
    })
    const item = production.agentPlansRepository.plansForTest[0]?.planGraph?.items[0]
    expect(item?.report.blockedRefs).toEqual([])
    expect(item?.report.issues.some(issue => issue.code === 'unknown_reference')).toBe(false)
    const mediaIds = item?.nodes.at(-1)?.mediaSlots.flatMap(slot =>
      slot.source.type === 'media_object' ? [slot.source.mediaObjectId] : [])
    expect(mediaIds).toContain('media_station_anchor')
    expect(mediaIds).toContain('media_station_detail')
  })

  test('storyboard generation accepts creative prose without fixed speech budgets or rewriting', async () => {
    const production = await productionDependencies()
    const raw = `#shot 1 [sh_a1b2]\nduration: 4s\n---\n全班学生群演在画外。林岚低声说：\n${'原稿已完成，请检查。'.repeat(20)}\n【黑场】\n淡出。\n【黑场】\n以呼吸声承接。`
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(raw) })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const result = await responder.streamAssistantMessage(productionInput('writing.storyboard', '生成分镜。'), () => undefined)
    expect(result.parts[0]).toMatchObject({ type: 'document', protocol: 'storyboard', text: raw })
    expect(model.doStreamCalls).toHaveLength(1)
  })

  test('a timing repair preserves shot identity and inserts split dialogue before the next scene', async () => {
    const production = await productionDependencies(devProfile({ providerName: 'volcengine', model: 'doubao-seedance-2-0-260128' }))
    const firstLine = '第一份原稿已经完成，请您检查。'
    const secondLine = '第二份明早送来，请提前准备。'
    const raw = `#shot 1 [sh_a1b2]\nduration: 20s\n---\n李华：“${firstLine}${secondLine}”`
    const next = '#shot 2 [sh_c3d4]\nduration: 8s\n---\nNext scene.'
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: `${raw}\n\n${next}`, docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    const split = `#shot 1 [sh_a1b2]\nduration: 8s\n---\n李华：“${firstLine}”\n\n#shot 2 [sh_e5f6]\nduration: 8s\n---\n李华：“${secondLine}”`
    const responses = [raw, split.replace('sh_a1b2', 'sh_i9j0'), split]
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(responses.shift()!) })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('writing.storyboard', '修订第一镜的节奏，保留台词。')
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard' }, runIntent: { mode: 'revise' } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts[0]).toMatchObject({ type: 'document', text: `${split}\n\n${next.replace('#shot 2', '#shot 3')}` })
    expect(model.doStreamCalls).toHaveLength(3)
    expect(JSON.stringify(model.doStreamCalls[2]?.prompt)).toContain('shot.identity:')
    expect(JSON.stringify(model.doStreamCalls[2]?.prompt)).toContain('Repair targets:')
  })

  test('targeted timing repairs carry each validation error and merge continuations without editing neighbours', async () => {
    const production = await productionDependencies(devProfile({ providerName: 'volcengine', model: 'doubao-seedance-2-0-260128' }))
    const first = '第一份原稿已经完成，请您检查。'
    const second = '第二份明早送来，请提前准备。'
    const raw = `#shot 1 [sh_a1b2]\nduration: 20s\n---\n李华：“${first}${second}”`
    const next = '#shot 2 [sh_c3d4]\nduration: 8s\n---\nKeep neighbour.'
    const original = await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: `${raw}\n\n${next}`, docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    const split = `#shot 1 [sh_a1b2]\nduration: 8s\n---\n李华：“${first}”\n\n#shot 2 [sh_e5f6]\nduration: 8s\n---\n李华：“${second}”`
    const responses = [raw, split.replace('sh_a1b2', 'sh_bad1'), `${split}\n\n${next.replace('Keep neighbour.', 'Unrequested edit.')}`]
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(responses.shift()!) })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('writing.storyboard', '改写第一镜。')
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard' }, runIntent: { mode: 'revise', targetIds: ['sh_a1b2'] } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts[0]).toMatchObject({ type: 'document', text: `${split}\n\n${next.replace('#shot 2', '#shot 3')}` })
    expect(model.doStreamCalls).toHaveLength(3)
    expect(JSON.stringify(model.doStreamCalls[1]?.prompt)).toContain('shot.duration:')
    expect(JSON.stringify(model.doStreamCalls[2]?.prompt)).toContain('shot.merge:')
    expect(JSON.stringify(model.doStreamCalls[2]?.prompt)).toContain('sh_bad1')
    expect(await production.dependencies.storyDocumentsService.getVersion('account_1', original.id, 1)).toMatchObject({ content: `${raw}\n\n${next}` })
  })

  test('exhausted storyboard repairs remain application errors with actionable validation details', async () => {
    const production = await productionDependencies(devProfile({ providerName: 'volcengine', model: 'doubao-seedance-2-0-260128' }))
    // Only text with no readable shot at all still fails; a loose duration is read as written.
    const model = new MockLanguageModelV3({ doStream: async () => generatedText('Body only, with no shots in it.') })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    await expect(responder.streamAssistantMessage(productionInput('writing.storyboard', '生成分镜。'), () => undefined)).rejects.toMatchObject({
      classification: { origin: 'application', automaticRetryable: false, messageKey: 'chat_error_storyboard_validation', params: { reason: expect.stringContaining('#shot'), repairAttempts: 2 } },
    })
    expect(model.doStreamCalls).toHaveLength(3)
  })

  test('video chat repairs a selected shot exceeding the model limit and synchronizes only its split continuations', async () => {
    const production = await productionDependencies(devProfile({ providerName: 'volcengine', model: 'doubao-seedance-2-0-260128' }))
    const first = '第一份原稿已经完成，请您检查。'
    const second = '第二份明早送来，请提前准备。'
    const raw = `#shot 1 [sh_a1b2]\nduration: 20s\n---\n李华：“${first}${second}”`
    const neighbor = '#shot 2 [sh_c3d4]\nduration: 8s\n---\nNeighbor remains untouched.'
    const document = await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: `${raw}\n\n${neighbor}`, docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    const node: WorkflowCanvasNode = { id: 'video', type: 'video_generation', position: { x: 0, y: 0 }, data: {
      nodeType: 'video_generation', title: '01', config: { origin: { kind: 'shot', documentId: document.id, shotId: 'sh_a1b2' },
        task: { kind: 'video_generation', provider: 'dev', model: 'dev-video', params: { durationSeconds: 4 }, prompt: 'Existing video prompt.' } },
      mediaView: { taskId: 'existing_task', outputResourceId: 'existing_video', outputIndex: 0 },
    } }
    const split = `#shot 1 [sh_a1b2]\nduration: 8s\n---\n李华：“${first}”\n\n#shot 2 [sh_e5f6]\nduration: 8s\n---\n李华：“${second}”`
    const replies = [raw, split, `duration: 8s\n---\n李华：“${first}”`, `duration: 8s\n---\n李华：“${second}”`]
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(replies.shift()!) })
    const responder = new AgentResponder({ ...await runtimeDeps(model, production.dependencies),
      workflowSnapshotReader: { snapshotCanvas: async () => canvasView([node]) } })
    const input = productionInput('production.storyboard_to_video', '修复第一镜的节奏并同步视频提示词。')
    input.run = { ...input.run!, runIntent: { mode: 'revise', targetIds: ['sh_a1b2'] } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    const part = result.parts.find(part => part.type === 'document')
    expect(part?.text).toBe(`${split}\n\n${neighbor.replace('#shot 2', '#shot 3')}`)
    expect(part?.videoSync?.items.map(item => item.identity?.kind === 'shot' ? item.identity.shotId : '')).toEqual(['sh_a1b2', 'sh_e5f6'])
    expect(model.doStreamCalls).toHaveLength(4)
    expect(JSON.stringify(model.doStreamCalls[1]?.prompt)).toContain('shot.duration:')
    expect((await production.dependencies.storyDocumentsService.getDocument('account_1', document.id)).content).toBe(document.content)
    expect(node.data).toMatchObject({ mediaView: { taskId: 'existing_task', outputResourceId: 'existing_video', outputIndex: 0 } })
  })

  test('a targeted revision keeps original neighbors and inherited reference assets', async () => {
    const { agentPlansRepository, dependencies } = await productionDependencies()
    const storyboard = [
      '#shot 1 [sh_a1b2]\nduration: 8s\n---\n李华@char_lihua 走到桌边，放下蚕豆袋@prop_beans。',
      '#shot 2 [sh_c3d4]\nduration: 8s\n---\n他拿起袋子，检查封口。',
      '#shot 3 [sh_e5f6]\nduration: 8s\n---\n隔壁房间，NEXT_NEIGHBOR。',
    ].join('\n\n')
    await dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: storyboard, docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    const model = new MockLanguageModelV3({ doStream: async () => generatedText('duration: 8s\n---\n李华@char_lihua 拿起蚕豆袋@img_beans，检查封口。') })
    const responder = new AgentResponder(await runtimeDeps(model, dependencies))
    const input = productionInput('production.storyboard_to_video', '优化第二镜画面。')
    input.run = { ...input.run!, runIntent: { mode: 'fill_gaps', targetIds: ['sh_c3d4'] } }
    await responder.streamAssistantMessage(input, () => undefined)
    expect(model.doStreamCalls).toHaveLength(1)
    const request = JSON.stringify(model.doStreamCalls[0]?.prompt)
    expect(request).toContain('NEXT_NEIGHBOR')
    expect(request).toContain('img_lihua')
    expect(request).toContain('img_beans')
    expect(agentPlansRepository.plansForTest[0]?.planGraph?.items[0]?.nodes.at(-1)?.prompt).toContain('图1')
  })

  test('classified ambiguous feedback offers shots before generation and revises only the selected shot', async () => {
    const production = await productionDependencies()
    const storyboard = [
      '#shot 1 [sh_a1b2]', 'duration: 5s', '---', '李华看向镜头。', '',
      '#shot 2 [sh_c3d4]', 'duration: 5s', '---', '李华走出画面。',
    ].join('\n')
    const document = await production.dependencies.storyDocumentsService.createDocument(
      'account_1',
      'user_1',
      {
        content: storyboard,
        docType: 'storyboard',
        format: 'storyboard',
        scope: { id: 'project_1', type: 'project' },
        title: 'Storyboard',
      },
    )
    const planItem = (shotId: string, index: number): PlanItem => ({
      edges: [],
      identity: { documentId: document.id, kind: 'shot', shotId },
      key: `shot-${index}`,
      nodes: [{
        key: `shot-${index}-video`,
        mediaSlots: [],
        nodeType: 'video_generation',
        prompt: `Old prompt ${index}`,
        promptMentions: [],
        taskDraft: {
          kind: 'video_generation',
          model: 'dev-video',
          params: { durationSeconds: 5, resolution: '720p' },
          prompt: `Old prompt ${index}`,
          provider: 'dev',
        },
        title: `Shot ${index}`,
      }],
      report: { adjustments: [], blockedRefs: [], issues: [] },
      status: 'planned',
      title: `Shot ${index}`,
    })
    const priorItems = [planItem('sh_a1b2', 1), planItem('sh_c3d4', 2)]
    await production.dependencies.agentPlansService.createCompiledPlan({
      accountId: 'account_1',
      chainKey: 'production.storyboard_to_video',
      graph: { items: priorItems },
      items: priorItems.map((item) => ({ generatedText: item.nodes[0]?.prompt ?? '', item, sourceText: item.title })),
      sourceText: storyboard,
      status: 'planned',
      threadId: 'thread_1',
      workflowId: 'workflow_1',
    })
    const firstIdentity = planItemIdentityKey({
      documentId: document.id,
      kind: 'shot',
      shotId: 'sh_a1b2',
    })
    const responses = [
      generatedText('#shot 1 [sh_a1b2]\nduration: 5s\n---\n李华以三分之二侧脸看向门口。'),
      generatedText('duration: 5s\n---\n李华以三分之二侧脸看向门口。'),
      generatedText('#shot 1 [sh_a1b2]\nduration: 5s\n---\n李华以三分之二侧脸看向门口。'),
      generatedText('duration: 5s\n---\n李华以三分之二侧脸看向门口。'),
    ]
    const model = new MockLanguageModelV3({ doStream: async () => responses.shift()! })
    const responder = new AgentResponder({ ...await runtimeDeps(model, production.dependencies),
      attachmentReader: new ChatAttachmentReader({ readBody: async () => new TextEncoder().encode('grid-image') }) })
    const requestParts: ChatMessage['parts'] = [{ type: 'text', text: '人物不要总是正对镜头。' },
      { type: 'image', mediaObjectId: 'grid-image', mimeType: 'image/png' }]
    const reviseInput = productionInput('production.storyboard_to_video', '', requestParts)
    reviseInput.run = {
      assistantMessageId: 'assistant_message_revise',
      chainKey: 'production.storyboard_to_video',
      id: 'run_revise',
      runIntent: { mode: 'revise' },
    }

    const diagnosis = await responder.streamAssistantMessage(reviseInput, () => undefined)
    expect(diagnosis.parts[0]).toMatchObject({
      affected: [{ identityKey: 'sh_a1b2', label: '01' }, { identityKey: 'sh_c3d4', label: '02' }],
      selectTargets: true,
      runIntent: { mode: 'revise' },
      type: 'run_confirmation',
      confirmImages: [requestParts[1]],
      documentTarget: { docType: 'storyboard', baseVersion: document.version },
    })
    expect(model.doStreamCalls).toHaveLength(0)

    const confirmedInput = productionInput('production.storyboard_to_video', '', requestParts)
    confirmedInput.run = {
      assistantMessageId: 'assistant_message_confirmed',
      chainKey: 'production.storyboard_to_video',
      id: 'run_confirmed',
      runIntent: { mode: 'revise', targetIds: [firstIdentity] },
    }
    const confirmed = await responder.streamAssistantMessage(confirmedInput, () => undefined)

    expect(confirmed.parts[0]).toMatchObject({ type: 'document', videoSync: { items: [{ identity: { shotId: 'sh_a1b2' } }] } })
    expect(model.doStreamCalls).toHaveLength(2)
    for (const call of model.doStreamCalls) expect(call.prompt.some(message => Array.isArray(message.content)
      && message.content.some(part => part.type === 'file' && part.mediaType === 'image/png'))).toBe(true)
    const latest = production.agentPlansRepository.plansForTest.at(-1)
    expect(latest?.planGraph?.items).toHaveLength(1)
    expect(latest?.planGraph?.items[0]?.identity).toEqual({
      documentId: document.id,
      kind: 'shot',
      shotId: 'sh_a1b2',
    })

    const directInput = productionInput('production.storyboard_to_video', '镜头1的生成提示词改成三分之二侧脸。')
    directInput.run = {
      assistantMessageId: 'assistant_message_direct_revise',
      chainKey: 'production.storyboard_to_video',
      id: 'run_direct_revise',
      runIntent: { mode: 'revise' },
    }
    const direct = await responder.streamAssistantMessage(directInput, () => undefined)
    expect(direct.parts[0]).toMatchObject({
      videoSync: { items: [{ identity: { shotId: 'sh_a1b2' } }] },
      type: 'document',
    })
    expect(model.doStreamCalls).toHaveLength(4)
  })

  test.each(['videos', 'shots', 'unreadable', 'oversized', 'partial-failure', 'duplicate', 'orphan', 'deleted-between-hops'] as const)(
    'grid-driven bulk revision preserves scope and fails safely: %s', async mode => {
      const production = await productionDependencies()
      const ids = ['sh_a1b2', 'sh_c3d4', 'sh_e5f6']
      const bodies = ['人物转头。', '人物走出房间。', '庭院空镜。']
      const block = (index: number, revised = false) => `#shot ${index + 1} [${ids[index]}]\nduration: 5s\n---\n${revised ? '柔和侧光，' : ''}${bodies[index]}`
      const document = await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
        content: ids.map((_, index) => block(index)).join('\n\n'), docType: 'storyboard', format: 'storyboard',
        scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
      })
      const node = (shotId: string, index: number): WorkflowCanvasNode => ({ id: `video-${index}`, type: 'video_generation', position: { x: index * 100, y: 0 },
        data: { nodeType: 'video_generation', title: `Shot ${index}`, config: { origin: { kind: 'shot', documentId: document.id, shotId },
          task: { kind: 'video_generation', provider: 'dev', model: 'dev-video', params: { durationSeconds: 5 }, prompt: `Current prompt ${index}` } } } })
      const nodes = [node(ids[0]!, 0), node(ids[1]!, 1)]
      const otherDocument = node(ids[2]!, 9)
      if (otherDocument.data.nodeType !== 'video_generation') throw new Error('fixture')
      otherDocument.data.config.origin = { kind: 'shot', documentId: 'other-document', shotId: ids[2]! }
      const independent = node(ids[2]!, 10)
      if (independent.data.nodeType !== 'video_generation') throw new Error('fixture')
      delete independent.data.config.origin
      nodes.push(otherDocument, independent)
      if (mode === 'duplicate') nodes.push(node(ids[0]!, 2))
      if (mode === 'orphan') nodes.push(node('sh_gone', 2))
      const targetCount = mode === 'shots' ? 3 : 2
      const responses = [
        generatedText(ids.slice(0, targetCount).map((_, index) => block(index, true)).join('\n\n')),
        generatedText(`duration: 5s\n---\n柔和侧光，${bodies[0]}`),
        generatedText(mode === 'partial-failure' ? 'duration: 5s\n---\n' : `duration: 5s\n---\n柔和侧光，${bodies[1]}`),
        generatedText(mode === 'partial-failure' ? 'duration: 5s\n---\n' : `duration: 5s\n---\n柔和侧光，${bodies[2]}`),
      ]
      const model = new MockLanguageModelV3({ doStream: async () => responses.shift()! })
      let snapshots = 0
      const responder = new AgentResponder({ ...await runtimeDeps(model, production.dependencies),
        workflowSnapshotReader: { snapshotCanvas: async () => canvasView(mode === 'deleted-between-hops' && snapshots++ > 0 ? [nodes[0]!] : nodes) },
        attachmentReader: new ChatAttachmentReader({ readBody: async () => {
          if (mode === 'unreadable') throw new Error('Image unavailable')
          return new TextEncoder().encode('storyboard-grid')
        } }),
      })
      const text = mode === 'shots' ? '结合这张9宫格图优化全部分镜' : '结合这张9宫格图对分镜视频节点全量做优化'
      const input = productionInput('production.storyboard_to_video', '', [{ type: 'text', text },
        { type: 'image', mediaObjectId: 'grid-image', mimeType: 'image/png', ...(mode === 'oversized' ? { byteSize: 1_000_000_000 } : {}) }])
      input.run = { ...input.run!, runIntent: { mode: 'revise' } }
      if (['unreadable', 'oversized', 'partial-failure'].includes(mode)) {
        await expect(responder.streamAssistantMessage(input, () => undefined)).rejects.toThrow()
        if (mode !== 'partial-failure') {
          expect(model.doStreamCalls).toHaveLength(0)
          expect(production.agentPlansRepository.plansForTest).toHaveLength(0)
        }
      } else {
        const result = await responder.streamAssistantMessage(input, () => undefined)
        const part = result.parts.find(part => part.type === 'document')
        expect(part?.videoSync?.items.map(item => item.identity?.kind === 'shot' ? item.identity.shotId : undefined)).toEqual(ids.slice(0, targetCount))
        expect(part?.videoSync?.expectedBindings.slice(0, 2)).toMatchObject([
          { shotId: ids[0], nodeId: nodes[0]!.id }, { shotId: ids[1], nodeId: nodes[1]!.id },
        ])
        expect(part?.videoSync?.items.flatMap(item => item.nodes.flatMap(node => node.mediaSlots))).toEqual([])
        if (mode !== 'shots') expect(part?.text).toContain(bodies[2]!)
        expect(model.doStreamCalls).toHaveLength(targetCount + 1)
      }
      for (const call of model.doStreamCalls) expect(call.prompt.some(message => Array.isArray(message.content)
        && message.content.some(part => part.type === 'file' && part.mediaType === 'image/png'))).toBe(true)
      // The responder prepares a single atomic result; it never writes partial source drafts.
      expect(await production.dependencies.storyDocumentsService.getDocument('account_1', document.id)).toMatchObject({ content: document.content, version: 1 })
    },
  )

  test('revises a shot the last targeted run did not plan, from the canvas nodes that survive it', async () => {
    const production = await productionDependencies()
    const storyboard = [
      '#shot 1 [sh_a1b2]', 'duration: 5s', '---', '李华看向镜头。', '',
      '#shot 2 [sh_c3d4]', 'duration: 5s', '---', '李华走出画面。',
    ].join('\n')
    const document = await production.dependencies.storyDocumentsService.createDocument(
      'account_1',
      'user_1',
      {
        content: storyboard,
        docType: 'storyboard',
        format: 'storyboard',
        scope: { id: 'project_1', type: 'project' },
        title: 'Storyboard',
      },
    )
    const identityKeyFor = (shotId: string) => planItemIdentityKey({
      documentId: document.id,
      kind: 'shot',
      shotId,
    })
    // The state a targeted second round leaves behind: the newest plan
    // holds only the shot it re-planned, while both shots are still on
    // the canvas.
    const lastRoundItem: PlanItem = {
      edges: [],
      identity: { documentId: document.id, kind: 'shot', shotId: 'sh_a1b2' },
      key: 'shot-1',
      nodes: [{
        key: 'shot-1-video',
        mediaSlots: [],
        nodeType: 'video_generation',
        prompt: 'Revised prompt 1',
        promptMentions: [],
        taskDraft: {
          kind: 'video_generation',
          model: 'dev-video',
          params: { durationSeconds: 5, resolution: '720p' },
          prompt: 'Revised prompt 1',
          provider: 'dev',
        },
        title: 'Shot 1',
      }],
      report: { adjustments: [], blockedRefs: [], issues: [] },
      status: 'planned',
      title: 'Shot 1',
    }
    await production.dependencies.agentPlansService.createCompiledPlan({
      accountId: 'account_1',
      chainKey: 'production.storyboard_to_video',
      graph: { items: [lastRoundItem] },
      items: [{ generatedText: 'Revised prompt 1', item: lastRoundItem, sourceText: 'Shot 1' }],
      sourceText: storyboard,
      status: 'planned',
      threadId: 'thread_1',
      workflowId: 'workflow_1',
    })
    const canvasNode = (shotId: string, index: number, handEdited: boolean): WorkflowCanvasNode => ({
      data: {
        config: {
          ...(handEdited ? {} : { planItemRef: { identityKey: identityKeyFor(shotId), planId: 'plan_older' } }),
          origin: { kind: 'shot', documentId: document.id, shotId },
          task: {
            kind: 'video_generation',
            model: 'dev-video',
            params: { durationSeconds: 5, resolution: '720p' },
            prompt: `Canvas prompt ${index}`,
            provider: 'dev',
          },
        },
        nodeType: 'video_generation',
        title: `Shot ${index}`,
      },
      id: `node_shot_${index}`,
      position: { x: index * 100, y: 0 },
      type: 'video_generation',
    })
    const responses = [generatedText('#shot 2 [sh_c3d4]\nduration: 5s\n---\n李华快步走出画面。'), generatedText('duration: 5s\n---\n李华快步走出画面。')]
    const model = new MockLanguageModelV3({ doStream: async () => responses.shift()! })
    const responder = new AgentResponder({
      ...(await runtimeDeps(model, production.dependencies)),
      workflowSnapshotReader: {
        snapshotCanvas: async () => canvasView([canvasNode('sh_a1b2', 1, false), canvasNode('sh_c3d4', 2, true)]),
      },
    })
    const input = productionInput('production.storyboard_to_video', '镜头2 的生成提示词改成快步走出画面。')
    input.run = {
      assistantMessageId: 'assistant_message_third_round',
      chainKey: 'production.storyboard_to_video',
      id: 'run_third_round',
      runIntent: { mode: 'revise' },
    }

    const result = await responder.streamAssistantMessage(input, () => undefined)

    expect(result.parts[0]).toMatchObject({
      videoSync: { expectedBindings: [{ shotId: 'sh_c3d4', nodeId: 'node_shot_2', fingerprint: expect.stringContaining('Canvas prompt 2') }], items: [{ identity: { shotId: 'sh_c3d4' } }] },
      type: 'document',
    })
    expect(model.doStreamCalls).toHaveLength(2)
    expect(JSON.stringify(model.doStreamCalls[1]?.prompt)).toContain('Canvas prompt 1')
  })

  test('an agent storyboard rewrite leaves the bound video nodes alone; compiling them is its own step', async () => {
    const production = await productionDependencies()
    const document = await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: '#shot 1 [sh_a1b2]\nduration: 5s\n---\n李华看向镜头。\n\n#shot 2 [sh_c3d4]\nduration: 5s\n---\n李华走出画面。',
      docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })
    const node = (shotId: string, index: number): WorkflowCanvasNode => ({
      data: { config: { origin: { kind: 'shot', documentId: document.id, shotId },
        task: { kind: 'video_generation', model: 'dev-video', params: { durationSeconds: 5, resolution: '720p' }, prompt: `Canvas prompt ${index}`, provider: 'dev' } },
      nodeType: 'video_generation', title: `Shot ${index}` },
      id: `node_shot_${index}`, position: { x: index * 100, y: 0 }, type: 'video_generation',
    }) as WorkflowCanvasNode
    const model = new MockLanguageModelV3({ doStream: generatedText('#shot 2 [sh_c3d4]\nduration: 5s\n---\n李华快步走出画面。') })
    const responder = new AgentResponder({ ...(await runtimeDeps(model, production.dependencies)),
      workflowSnapshotReader: { snapshotCanvas: async () => canvasView([node('sh_a1b2', 1), node('sh_c3d4', 2)]) } })
    const input = productionInput('writing.storyboard', '镜头2 改成快步走出画面。')
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard', baseVersion: document.version },
      runIntent: { mode: 'revise', targetIds: ['sh_c3d4'], skipReview: true, documentOnly: true } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    const part = result.parts.find(entry => entry.type === 'document')
    expect(part?.type === 'document' && part.text).toContain('快步走出画面')
    expect(part).not.toHaveProperty('videoSync')
    expect(model.doStreamCalls).toHaveLength(1)
  })

  test('repairs malformed shot production output once before compiling', async () => {
    const { agentPlansRepository, dependencies } = await productionDependencies()
    const responses = [
      generatedText('duration 6s\n---\nBroken output'),
      generatedText(`duration: 6s
aspect: 9:16
plan: t2v
---
Clean repaired prompt.`),
    ]
    const model = new MockLanguageModelV3({
      doStream: async () => responses.shift()!,
    })
    const responder = new AgentResponder(await runtimeDeps(model, dependencies))
    const phases: Array<{ phase: string; status: string }> = []

    const result = await responder.streamAssistantMessage({
      ...productionInput('production.single_shot', 'Repair this shot.'),
      publishStep: (step) => {
        if (step.status !== 'delta') {
          phases.push({ phase: step.stepId, status: step.status })
        }
      },
    }, () => undefined)

    expect(result.parts[0]).toMatchObject({
      failedCount: 0,
      status: 'planned',
      type: 'plan',
    })
    expect(model.doStreamCalls).toHaveLength(2)
    expect(phases).toContainEqual({ phase: 'item.1.repair', status: 'start' })
    expect(agentPlansRepository.plansForTest[0]?.items[0]?.generatedText).toContain('Clean repaired prompt')
  })

  test('single-shot generation and repair share the full video style and actual model without project assets', async () => {
    const production = await productionDependencies(devProfile({
      providerName: 'volcengine', model: 'doubao-seedance-2-0-260128', aspectRatio: '9:16',
    }))
    await bindVisualTestStyle(production.dependencies)
    const responses = [
      generatedText('duration: 5s\n---\n'),
      generatedText('duration: 5s\nplan: t2v\n---\nA hand rises in window light.'),
    ]
    const model = new MockLanguageModelV3({ doStream: async () => responses.shift()! })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    await responder.streamAssistantMessage(
      productionInput('production.single_shot', 'Only lift a hand.'), () => undefined,
    )

    expect(model.doStreamCalls).toHaveLength(2)
    for (const call of model.doStreamCalls) {
      const prompt = JSON.stringify(call.prompt)
      expect(prompt).toContain('painted fabric, continuous window illumination')
      expect(prompt).toContain('exposure pumping')
      expect(prompt).toContain('doubao-seedance-2-0-260128')
      expect(prompt).toContain('9:16')
      expect(prompt).not.toContain('readable silhouette')
      expect(prompt).not.toContain('char_lihua')
    }
    const node = production.agentPlansRepository.plansForTest[0]?.planGraph?.items[0]?.nodes.at(-1)
    expect(node?.prompt).toContain('Style: painted fabric, continuous window illumination')
    expect(node?.prompt).toContain('Avoid: exposure pumping')
  })

  test.each(['valid', 'repair', 'creative-prose', 'exhausted', 'rebound', 'orphan', 'missing', 'unbound', 'advice'] as const)(
    'node form optimization keeps bound prose and prompt together: %s', async mode => {
      const production = await productionDependencies()
      const document = await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
        content: '#shot 1 [sh_a1b2]\nduration: 5s\n---\nOld body.\n\n#shot 2 [sh_c3d4]\nduration: 5s\n---\nNeighbor body.',
        docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
      })
      const task = { kind: 'video_generation' as const, provider: 'dev', model: 'dev-video', params: { durationSeconds: 5, resolution: '720p' }, prompt: 'Old prompt.' }
      const node: WorkflowCanvasNode = { id: 'video', type: 'video_generation', position: { x: 0, y: 0 }, data: {
        nodeType: 'video_generation', title: '01', config: { task,
          ...(mode === 'unbound' ? {} : { origin: { kind: 'shot' as const, documentId: document.id, shotId: mode === 'orphan' ? 'sh_gone' : 'sh_a1b2' } }),
        },
      } }
      const neighbor: WorkflowCanvasNode = { ...node, id: 'neighbor', data: { nodeType: 'video_generation', title: '02',
        config: { task: { ...task, prompt: 'Neighbor prompt.' }, origin: { kind: 'shot', documentId: document.id, shotId: 'sh_c3d4' } } } }
      const valid = '<reply>请检查建议后一起应用。</reply><proposal>' + JSON.stringify({ summary: '同时优化', storyboardBody: 'New body.',
        changes: [{ id: 'p', field: 'prompt', after: 'New prompt.', reason: 'Clearer framing.' }] }) + '</proposal>'
      const invalid = valid.replace('"storyboardBody":"New body.",', '')
      const creativePrompt = '纯黑开场，然后进入场景。全班学生群演在画外。角色低声说：请检查。'
      const creative = valid.replace('New prompt.', creativePrompt)
      const replies = mode === 'advice' ? [generatedText('<reply>建议在分镜入口将时长改为8秒，给动作留出停顿；当前设置未修改。</reply><proposal>null</proposal>')]
        : mode === 'creative-prose' ? [generatedText(creative)]
        : mode === 'exhausted' ? [generatedText(invalid), generatedText(invalid), generatedText(invalid)]
        : mode === 'repair' ? [generatedText(invalid), generatedText(valid)] : [generatedText(valid)]
      const model = new MockLanguageModelV3({ doStream: async () => replies.shift()! })
      const responder = new AgentResponder({ ...(await runtimeDeps(model, production.dependencies)), workflowSnapshotReader: {
        snapshotCanvas: async () => canvasView(mode === 'missing' ? [] : [node, neighbor, ...(mode === 'rebound' ? [{ ...node, id: 'rebound' }] : [])],
          mode === 'rebound' ? { sh_a1b2: 'rebound' } : undefined),
      } })
      const input = productionInput('production.node_form_revise', '优化这个镜头。')
      input.run = { ...input.run!, formTarget: { ...task, nodeId: node.id, workflowId: 'workflow_1', mediaSlots: [], baseHash: 'nfs_snapshot' } }
      if (['orphan', 'missing'].includes(mode)) {
        await expect(responder.streamAssistantMessage(input, () => undefined)).rejects.toThrow()
        expect(model.doStreamCalls).toHaveLength(0)
        return
      }
      if (mode === 'exhausted') {
        await expect(responder.streamAssistantMessage(input, () => undefined)).rejects.toMatchObject({
          classification: { origin: 'application', automaticRetryable: false, messageKey: 'chat_error_node_form_validation',
            params: { reason: expect.stringContaining('storyboardBody'), repairAttempts: 2 } },
        })
        expect(model.doStreamCalls).toHaveLength(3)
        expect(JSON.stringify(model.doStreamCalls[2]?.prompt)).toContain('storyboardBody')
        expect((await production.dependencies.storyDocumentsService.getDocument('account_1', document.id)).version).toBe(1)
        expect(node.data.config).toMatchObject({ task })
        return
      }
      const result = await responder.streamAssistantMessage(input, () => undefined)
      const proposal = result.parts.find(part => part.type === 'node_form_proposal')
      if (mode === 'advice') {
        expect(proposal).toBeUndefined()
        expect(result.parts[0]).toMatchObject({ type: 'text', text: expect.stringContaining('8秒') })
        expect(node.data.config).toMatchObject({ task })
        expect((await production.dependencies.storyDocumentsService.getDocument('account_1', document.id)).version).toBe(1)
        return
      }
      const expectedPrompt = mode === 'creative-prose' ? creativePrompt : 'New prompt.'
      expect(proposal).toMatchObject({ changes: expect.arrayContaining([expect.objectContaining({ before: 'Old prompt.', after: expectedPrompt })]) })
      // A node that is not (or no longer) the shot's video is revised as an ordinary node.
      if (mode === 'unbound' || mode === 'rebound') expect(proposal).not.toHaveProperty('storyboardRevision')
      else {
        expect(proposal).toMatchObject({ storyboardRevision: { documentId: document.id, nodeId: node.id, shotId: 'sh_a1b2',
          baseVersion: 1, body: 'New body.', prompt: expectedPrompt, beforeBody: 'Old body.' } })
        expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('Neighbor prompt.')
      }
      expect(model.doStreamCalls).toHaveLength(mode === 'repair' ? 2 : 1)
      expect((await production.dependencies.storyDocumentsService.getDocument('account_1', document.id)).version).toBe(1)
    },
  )

  test('asset image generation and repair receive image style without video-only requirements', async () => {
    const production = await productionDependencies()
    await bindVisualTestStyle(production.dependencies)
    const responses = [generatedText('invalid JSON'), generatedText(JSON.stringify({
      prompt: '阿明角色设定图。',
      variants: [{ key: 'identity_anchor', prompt: '阿明正面、侧面、背面三视图', title: '三视图' }],
    }))]
    const model = new MockLanguageModelV3({ doStream: async () => responses.shift()! })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('assets.extract', '补齐角色图。')
    input.run = { ...input.run!, runIntent: { mode: 'fill_gaps', targetIds: ['var_aming-base'] } }
    await responder.streamAssistantMessage(input, () => undefined)

    expect(model.doStreamCalls).toHaveLength(2)
    for (const call of model.doStreamCalls) {
      const prompt = JSON.stringify(call.prompt)
      expect(prompt).toContain('painted fabric, readable silhouette')
      expect(prompt).toContain('plastic surface')
      expect(prompt).not.toContain('continuous window illumination')
      expect(prompt).not.toContain('exposure pumping')
    }
    expect(production.agentPlansRepository.plansForTest[0]?.planGraph?.items[0]?.nodes[0]?.prompt)
      .toContain('Style: painted fabric, readable silhouette')
  })

  test('editing a named picture with replace=false compiles a candidate with the exact original as its base', async () => {
    const production = await productionDependencies()
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(JSON.stringify({
      prompt: '将图1中的袋子改为牛皮纸色', description: '牛皮纸色的蚕豆袋', tags: ['牛皮纸'],
    })) })
    const deps = await runtimeDeps(model, production.dependencies)
    deps.attachmentReader = new ChatAttachmentReader({ readBody: async () => new TextEncoder().encode('image-bytes') })
    const input = productionInput('assets.extract', '把袋子改为牛皮纸色，先看效果。')
    input.run = { ...input.run!, runIntent: { mode: 'edit_asset_image', target: 'img_beans', replace: false,
      sources: [{ role: 'base', kind: 'current' }] } }
    await new AgentResponder(deps).streamAssistantMessage(input, () => undefined)
    const node = production.agentPlansRepository.plansForTest[0]?.planGraph?.items[0]?.nodes[0]
    if (node?.nodeType !== 'image_generation') throw new Error('expected image generation')
    expect(production.agentPlansRepository.plansForTest[0]?.planGraph?.items[0]?.report.adjustments)
      .toContainEqual(expect.objectContaining({ code: 'image_planned', params: expect.objectContaining({ reason: 'explicit_edit' }) }))
    expect(node.mediaSlots[0]?.source).toEqual({ mediaObjectId: 'media_beans', type: 'media_object' })
    expect(node.assetBinding).toMatchObject({ isPrimary: false,
      request: { operation: 'edit', resultPolicy: 'candidate', sourceImage: 'img_beans', previousImage: 'img_beans' },
      profile: { description: '牛皮纸色的蚕豆袋', tags: ['牛皮纸'] } })
    expect(node.assetBinding?.replacePrimary).not.toBe(true)
  })

  test.each(['current_image', 'new'] as const)('a remake with basis %s edits the current picture only when it keeps it, and otherwise draws from text', async basis => {
    const production = await productionDependencies()
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(JSON.stringify({
      prompt: '蚕豆袋参考图。', variants: [{ key: 'object_anchor', prompt: '袋子改为牛皮纸色，其余不变', title: '牛皮纸色' }],
    })) })
    const deps = await runtimeDeps(model, production.dependencies)
    deps.attachmentReader = new ChatAttachmentReader({ readBody: async () => new TextEncoder().encode('image-bytes') })
    const remake: AssetIntentClassifier = async () => ({ operation: 'remake', scope: 'selected', targetRefs: ['prop_beans'], source: 'none', planImages: true,
      certainty: 'clear', question: '', basis,
      requirements: [{ kind: 'reference', title: '蚕豆袋', assetRef: 'prop_beans', renderKey: 'object_anchor', description: '袋子改为牛皮纸色', evidence: '袋子改成牛皮纸色' }] })
    Object.assign(deps, { assetIntentClassifier: remake })
    await new AgentResponder(deps).streamAssistantMessage(productionInput('assets.curation', '基于当前图修改蚕豆袋：袋子改成牛皮纸色'), () => undefined)
    const node = production.agentPlansRepository.plansForTest[0]?.planGraph?.items[0]?.nodes.find(entry => entry.nodeType === 'image_generation')
    const writerPrompt = JSON.stringify(model.doStreamCalls.at(-1)?.prompt)
    if (basis === 'current_image') {
      expect(node?.mediaSlots).toEqual([expect.objectContaining({ key: 'slot-image-edit-base', source: { mediaObjectId: 'media_beans', type: 'media_object' } })])
      expect(writerPrompt).toContain('Write the prompt as an edit of that image')
    } else {
      // A redo is drawn from text: the old picture reaches neither the image model nor the writer.
      expect(node?.mediaSlots).toEqual([])
      expect(node?.nodeType === 'image_generation' && node.assetBinding?.replacePrimary).toBe(true)
      expect(writerPrompt).toContain('REDO: the old image is not a base')
      expect(writerPrompt).not.toContain('Write the prompt as an edit of that image')
      expect(writerPrompt).not.toContain('style and layout ONLY')
    }
  })

  test('a failed plan item retry names its state by id and re-plans only that reference', async () => {
    const production = await productionDependencies()
    const assets = await production.storyAssetsRepository.listAssets({ accountId: 'account_1', scope: { type: 'project', id: 'project_1' } })
    const variant = assets.flatMap(asset => asset.variants).find(variant => variant.refKey === 'var_aming-base')!
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(JSON.stringify({
      prompt: '阿明角色设定图。', variants: [{ key: 'identity_anchor', prompt: '阿明正面、侧面、背面三视图', title: '三视图' }],
    })) })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('assets.extract', '重新规划上次失败的条目：阿明')
    input.run = { ...input.run!, runIntent: { mode: 'fill_gaps', targetIds: [variant.id] } }
    const result = await responder.streamAssistantMessage(input, () => undefined)

    expect(result.parts.find(part => part.type === 'plan')).toMatchObject({ status: 'planned', itemCount: 1 })
    expect(production.agentPlansRepository.plansForTest[0]?.planGraph?.items[0]?.identity)
      .toMatchObject({ kind: 'asset_variant', variantId: variant.id })
  })

  test('storyboard normalization and production repair retain the same full video style', async () => {
    const production = await productionDependencies()
    await bindVisualTestStyle(production.dependencies)
    const responses = [
      generatedText('#shot 1 [sh_abcd]\nduration: 5s\n---\nA hand rises in window light.'),
      generatedText('duration: 5s\n---\n'),
      generatedText('duration: 5s\n---\nA hand rises in window light.'),
    ]
    const model = new MockLanguageModelV3({ doStream: async () => responses.shift()! })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    await responder.streamAssistantMessage(
      productionInput('production.storyboard_to_video', 'One shot: a hand rises in window light.'),
      () => undefined,
    )

    expect(model.doStreamCalls).toHaveLength(3)
    for (const call of model.doStreamCalls) {
      const prompt = JSON.stringify(call.prompt)
      expect(prompt).toContain('painted fabric, continuous window illumination')
      expect(prompt).toContain('exposure pumping')
      expect(prompt).not.toContain('readable silhouette')
    }
    expect(production.agentPlansRepository.plansForTest[0]?.planGraph?.items[0]?.nodes.at(-1)?.prompt)
      .toContain('Style: painted fabric, continuous window illumination')
  })

  test.each(['image_generation', 'video_generation'] as const)(
    'node revision preserves the snapshot and receives the correct style for %s', async (kind) => {
      const production = await productionDependencies()
      const bound = await bindVisualTestStyle(production.dependencies)
      const responses = [generatedText('invalid framed output'), generatedText('<reply>保持当前动作。</reply><proposal>null</proposal>')]
      const model = new MockLanguageModelV3({ doStream: async () => responses.shift()! })
      const deps = await runtimeDeps(model, production.dependencies)
      const responder = new AgentResponder({ ...deps, attachmentReader: new ChatAttachmentReader({ readBody: async () => new TextEncoder().encode('reference-image') }) })
      const input = productionInput('production.node_form_revise', '只检查光影。', [
        { type: 'text', text: '只检查光影。' },
        { type: 'image', mediaObjectId: 'uploaded-reference', mimeType: 'image/png' },
        { type: 'file', mediaObjectId: 'document-reference', name: 'reference.docx', extracted: { text: 'Keep the lantern outside the left window.' } },
      ])
      const isImage = kind === 'image_generation'
      input.run = { ...input.run!, formTarget: {
        baseHash: 'nfs_current_snapshot', kind, mediaSlots: [],
        model: isImage ? 'dev-image' : 'doubao-seedance-2-5-260628',
        provider: isImage ? 'dev' : 'volcengine',
        params: {}, prompt: 'Keep this local framing and action.', workflowId: 'workflow_1',
      } }
      const result = await responder.streamAssistantMessage(input, () => undefined)

      expect(model.doStreamCalls).toHaveLength(2)
      for (const call of model.doStreamCalls) {
        const prompt = JSON.stringify(call.prompt)
        expect(prompt).toContain('Keep this local framing and action.')
        expect(prompt).toContain('Keep the lantern outside the left window.')
        expect(call.prompt.some(message => Array.isArray(message.content) && message.content.some(part => part.type === 'file' && part.mediaType === 'image/png'))).toBe(true)
        expect(prompt).toContain(isImage ? bound.image.prompt : bound.video.prompt)
        expect(prompt).toContain(isImage ? bound.image.negativePrompt! : bound.video.negativePrompt!)
        expect(prompt).not.toContain(isImage ? bound.video.prompt : bound.image.prompt)
        if (!isImage) {
          expect(prompt).toContain('当前视频生成目标\\nvolcengine / doubao-seedance-2-5-260628')
        }
      }
      expect(result.parts.some((part) => part.type === 'node_form_proposal')).toBe(false)
      expect(await production.dependencies.styleProfilesRepository.findByScope({
        accountId: 'account_1', scope: { id: 'project_1', type: 'project' },
      })).toEqual(bound)
    },
  )

  test('the intent model sees numbered attachments and its upload mapping binds each picture to the state the user named', async () => {
    const production = await productionDependencies()
    for (const id of ['media_face', 'media_uniform']) await production.mediaRepository.create(buildReadyMediaObject({
      accountId: 'account_1', id, kind: 'image', mimeType: 'image/png', purpose: 'chat_attachment' }))
    const model = new MockLanguageModelV3({ doStream: generatedText(JSON.stringify({ operations: [
      { op: 'bind_image', assetRef: 'char_aming', upload: 1, isPrimary: true },
      { op: 'create_variant', assetRef: 'char_aming', stateKey: 'uniform', title: '校服', description: '高中校服' },
      { op: 'bind_image', assetRef: 'char_aming', upload: 2, stateKey: 'uniform' },
    ] })) })
    let seen: AssetIntentState | undefined
    const classifier: AssetIntentClassifier = async state => {
      seen = state
      return { rationale: '用户给出阿明的两张图：图1是本人，图2是校服状态。', operation: 'revise', scope: 'selected', targetRefs: ['char_aming'],
        source: 'none', planImages: false, certainty: 'clear', question: '', requirements: [
          { kind: 'identity', title: '阿明', assetRef: 'char_aming', description: '', evidence: '图1是阿明', uploads: [1] },
          { kind: 'state', title: '阿明 校服', assetRef: 'char_aming', stateKey: 'uniform', description: '', evidence: '图2是阿明穿校服', uploads: [2] },
        ] }
    }
    const deps = { ...await runtimeDeps(model, production.dependencies), assetIntentClassifier: classifier }
    const steps: Array<{ stepId: string; data?: Record<string, unknown> }> = []
    const input = productionInput('assets.extract', '图1是阿明，图2是阿明穿校服的样子', [
      { type: 'text', text: '图1是阿明，图2是阿明穿校服的样子' },
      { mediaObjectId: 'media_face', mimeType: 'image/png', type: 'image' },
      { mediaObjectId: 'media_uniform', mimeType: 'image/png', type: 'image' },
    ])
    input.publishStep = step => { steps.push(step) }
    const result = await new AgentResponder(deps).streamAssistantMessage(input, () => undefined)
    expect(seen?.attachments).toEqual([{ ordinal: 1, ref: 'upload_1', kind: 'image' }, { ordinal: 2, ref: 'upload_2', kind: 'image' }])
    expect(steps.find(step => step.stepId === 'assets.intent.route')?.data).toMatchObject({ operation: 'revise', rationale: expect.stringContaining('图2是校服') })
    // The executing model receives the mapping, not just a count of pictures.
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('\\"uploads\\":[2]')
    const changes = result.parts.find(part => part.type === 'asset_changes')
    expect(changes?.type === 'asset_changes' && changes.rejected).toEqual([])
    const aming = (await production.storyAssetsRepository.listAssets({ accountId: 'account_1', scope: { type: 'project', id: 'project_1' } }))
      .find(asset => asset.refKey === 'char_aming')!
    const uniform = aming.variants.find(variant => variant.stateKey === 'uniform')!
    expect(aming.images.find(image => image.mediaObjectId === 'media_uniform')?.variantId).toBe(uniform.id)
    expect(aming.images.find(image => image.mediaObjectId === 'media_face')?.variantId).toBe(aming.variants.find(variant => variant.isDefault)!.id)
  })

  test('an extraction that was also told "this picture is the new character" keeps that picture on it', async () => {
    const production = await productionDependencies()
    await production.mediaRepository.create(buildReadyMediaObject({ accountId: 'account_1', id: 'media_student', kind: 'image', mimeType: 'image/png', purpose: 'chat_attachment' }))
    const model = new MockLanguageModelV3({ doStream: generatedText(JSON.stringify({
      newEntities: [{ tempRef: 'char_new-student', assetType: 'character', name: '新同学', aliases: [], description: '身穿校服的少年。' }],
      updates: [], stateChanges: [], identityLinks: [], mentions: [], unresolved: [],
    })) })
    const classifier: AssetIntentClassifier = async () => ({ operation: 'extract', scope: 'selected', targetRefs: [], source: 'request', planImages: false,
      certainty: 'clear', question: '', requirements: [{ kind: 'identity', title: '新同学', description: '', evidence: '这是新同学', uploads: [1] }] })
    const deps = { ...await runtimeDeps(model, production.dependencies), assetIntentClassifier: classifier }
    const result = await new AgentResponder(deps).streamAssistantMessage(productionInput('assets.extract', '这是新同学，身穿校服的少年，补上这个人物', [
      { type: 'text', text: '这是新同学，身穿校服的少年，补上这个人物' },
      { mediaObjectId: 'media_student', mimeType: 'image/png', type: 'image' },
    ]), () => undefined)
    const changes = result.parts.find(part => part.type === 'asset_changes')
    expect(changes?.type === 'asset_changes' && changes.applied.map(item => item.op)).toEqual(['create_asset', 'bind_image'])
    const student = (await production.storyAssetsRepository.listAssets({ accountId: 'account_1', scope: { type: 'project', id: 'project_1' } }))
      .find(asset => asset.name === '新同学')!
    expect(student.images.map(image => image.mediaObjectId)).toEqual(['media_student'])
  })

  test.each([false, true])('applies asset curation operations from chat uploads, delegated=%s', async delegated => {
    const production = await productionDependencies()
    await production.mediaRepository.create(buildReadyMediaObject({
      accountId: 'account_1',
      id: 'media_new_face',
      kind: 'image',
      mimeType: 'image/png',
      purpose: 'chat_attachment',
    }))
    await production.mediaRepository.create(buildReadyMediaObject({
      accountId: 'account_1',
      id: 'media_new_voice',
      kind: 'audio',
      mimeType: 'audio/mpeg',
      purpose: 'chat_attachment',
    }))
    const model = new MockLanguageModelV3({
      doStream: generatedText(JSON.stringify({
        operations: [
          { op: 'create_asset', assetType: 'character', name: '阿强', description: 'Streetwear sidekick.' },
          { op: 'bind_image', assetRef: '阿强', upload: 1, isPrimary: true },
          { op: 'bind_voice', assetRef: '阿强', upload: 2 },
          { op: 'bind_image', assetRef: 'char_missing-ref', upload: 1 },
        ],
      })),
    })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))

    const request = productionInput('assets.curation', '这是阿强的形象照和音色。', [
        { type: 'text', text: '这是阿强的形象照和音色。' },
        { mediaObjectId: 'media_new_face', mimeType: 'image/png', type: 'image' },
        { mediaObjectId: 'media_new_voice', name: 'voice.mp3', type: 'file', mimeType: 'audio/mpeg' },
      ])
    if (delegated) {
      await production.seriesRepository.createEpisode({ id: 'episode', accountId: 'account_1', projectId: 'project_1',
        workflowId: 'workflow_1', episodeNumber: 1, title: 'Test', timestamp })
      request.run!.budgetDelegation = { sessionId: 's', parentKey: 's:revise' }
    }
    const result = await responder.streamAssistantMessage(request, () => undefined)

    expect(result.parts[0]).toMatchObject({
      type: 'asset_changes',
    })
    const changes = result.parts[0]
    if (changes?.type !== 'asset_changes') {
      throw new Error('expected asset_changes part')
    }
    expect(changes.applied.map((item) => item.op)).toEqual(['create_asset', 'bind_image', 'bind_voice'])
    expect(changes.rejected).toHaveLength(1)
    expect(changes.rejected[0]?.assetRef).toBe('char_missing-ref')
    const allAssets = await production.storyAssetsRepository.listAssets({
      accountId: 'account_1',
      scope: { id: 'project_1', type: 'project' },
    })
    const created = allAssets.find((asset) => asset.name === '阿强')
    if (delegated) expect(await production.dependencies.episodeAssetsService.listLinksForEpisode('account_1', 'episode'))
      .toMatchObject([{ storyAssetId: created!.id }])
    expect(created?.images).toHaveLength(1)
    expect(created?.images[0]?.isPrimary).toBe(true)
    expect(created?.voices).toHaveLength(1)
    expect(production.storyAssetsRepository.createAssetInputsForTest.find((input) => input.name === '阿强'))
      .toMatchObject({ createdByUserId: 'user_1' })
    expect(result.parts[1]).toMatchObject({ type: 'text' })
  })

  test('requires confirmation before a curation model can merge assets', async () => {
    const production = await productionDependencies()
    const duplicate = await seedDuplicateCharacter(production.storyAssetsRepository, {
      id: 'asset_duplicate_curation',
      name: '华子',
      refKey: 'char_duplicate-curation',
    })
    const model = new MockLanguageModelV3({
      doStream: generatedText(JSON.stringify({
        operations: [{
          op: 'merge_asset',
          reason: '用户说明华子就是李华。',
          sourceRefKey: duplicate.refKey,
          targetRefKey: 'char_lihua',
        }],
      })),
    })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))

    const proposal = await responder.streamAssistantMessage(
      productionInput('assets.curation', '华子就是李华，把重复资产合并。'),
      () => undefined,
    )

    expect(proposal.parts.map((part) => part.type)).toEqual(['asset_changes', 'run_confirmation', 'text'])
    expect(proposal.parts[1]).toMatchObject({
      assetMerges: [{ sourceRefKey: duplicate.refKey, targetRefKey: 'char_lihua' }],
      estimatedModelCalls: 0,
      runIntent: {
        merges: [{ sourceRefKey: duplicate.refKey, targetRefKey: 'char_lihua' }],
        mode: 'confirm_asset_merges',
      },
      type: 'run_confirmation',
    })
    expect(await production.storyAssetsRepository.findAssetById('account_1', duplicate.id)).toBeDefined()
    expect(model.doStreamCalls).toHaveLength(1)

    const confirmInput = productionInput('assets.curation', '确认合并。')
    confirmInput.run = {
      ...confirmInput.run!,
      assistantMessageId: 'assistant_message_merge_confirmed',
      id: 'run_merge_confirmed',
      runIntent: {
        merges: [{
          reason: '用户说明华子就是李华。',
          sourceRefKey: duplicate.refKey,
          targetRefKey: 'char_lihua',
        }],
        mode: 'confirm_asset_merges',
      },
    }
    const confirmed = await responder.streamAssistantMessage(confirmInput, () => undefined)

    expect(confirmed.parts[0]).toMatchObject({
      applied: [{ op: 'merge_asset', sourceRefKey: duplicate.refKey, targetRefKey: 'char_lihua' }],
      refRewrites: expect.arrayContaining([{ fromRefKey: duplicate.refKey, toRefKey: 'char_lihua' }]),
      type: 'asset_changes',
    })
    expect(await production.storyAssetsRepository.findAssetById('account_1', duplicate.id)).toBeUndefined()
    expect((await production.storyAssetsRepository.findAssetById('account_1', 'asset_lihua'))?.aliases).toContain('华子')
    expect(model.doStreamCalls).toHaveLength(1)
  })

  test('turns an extraction identity link into a visible merge proposal instead of applying it', async () => {
    const production = await productionDependencies()
    const duplicate = await seedDuplicateCharacter(production.storyAssetsRepository, {
      id: 'asset_duplicate_extract',
      name: '李医生',
      refKey: 'char_duplicate-extract',
    })
    const model = new MockLanguageModelV3({
      doStream: generatedText(JSON.stringify({
        identityLinks: [{
          alias: duplicate.name,
          existingRefKey: 'char_lihua',
          reason: '本集明确说明李医生是李华的化名。',
        }],
        mentions: ['char_lihua'],
        newEntities: [],
        stateChanges: [],
        unresolved: [],
        updates: [],
      })),
    })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))

    const result = await responder.streamAssistantMessage(
      productionInput('assets.extract', '本集明确说明李医生是李华的化名。'),
      () => undefined,
    )

    expect(result.parts.map((part) => part.type)).toEqual(['asset_changes', 'run_confirmation', 'text'])
    expect(result.parts[0]).toMatchObject({ applied: [], rejected: [], type: 'asset_changes' })
    expect(result.parts[1]).toMatchObject({
      assetMerges: [{
        sourceName: '李医生',
        sourceRefKey: duplicate.refKey,
        targetName: '李华',
        targetRefKey: 'char_lihua',
      }],
      type: 'run_confirmation',
    })
    expect(await production.storyAssetsRepository.findAssetById('account_1', duplicate.id)).toBeDefined()
    expect(model.doStreamCalls).toHaveLength(1)
  })

  test('extracts entities and binds one reference without promoting extra prompt renders into requirements', async () => {
    const production = await productionDependencies()
    const responses = [
      generatedText(JSON.stringify({
        mentions: ['char_lihua'],
        newEntities: [{
          assetType: 'character',
          attributes: { role: 'sidekick' },
          description: 'Streetwear sidekick with dyed hair.',
          name: '阿莲',
        }],
        unresolved: [],
        updates: [],
      })),
      generatedText(JSON.stringify({
        prompt: 'Streetwear sidekick with dyed hair, urban night backdrop.',
        variants: [
          { key: 'identity_anchor', prompt: '正面、侧面、背面三视图，同一角色，染发街头风', title: '三视图' },
          { key: 'night_state', prompt: '夜市雨中状态，同一角色，染发街头风', title: '夜市雨中' },
        ],
      })),
    ]
    const model = new MockLanguageModelV3({
      doStream: async () => responses.shift()!,
    })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    expect(assetExtractChain.definition.contextNeeds.documents).toEqual({ episodeScript: true, storyboard: true })
    expect(assetExtractChain.definition.contextNeeds.styleProfile).toBe(true)
    const phases: Array<{ phase: string; status: string }> = []

    const result = await responder.streamAssistantMessage({
      ...productionInput('assets.extract', '第一章：阿莲跟着李华穿过夜市……'),
      publishStep: (step) => {
        if (step.status !== 'delta') {
          phases.push({ phase: step.stepId, status: step.status })
        }
      },
    }, () => undefined)

    const changes = result.parts[0]
    if (changes?.type !== 'asset_changes') {
      throw new Error('expected asset_changes part')
    }
    expect(changes.applied.map((item) => item.op)).toEqual(['create_asset'])
    expect(result.parts[1]).toMatchObject({
      failedCount: 0,
      itemCount: 1,
      status: 'planned',
      type: 'plan',
    })
    expect(result.parts[3]).toMatchObject({
      text: '抽取完成：新建 1 个资产，更新 0 个，拒绝 0 个操作，规划 1 个参考图节点。',
      type: 'text',
    })
    expect(phases).toContainEqual({ phase: 'extract.generate', status: 'complete' })
    expect(phases).toContainEqual({ phase: 'extract.apply', status: 'complete' })

    const assets = await production.storyAssetsRepository.listAssets({
      accountId: 'account_1',
      scope: { id: 'project_1', type: 'project' },
    })
    const created = assets.find((asset) => asset.name === '阿莲')
    expect(created?.attributes).toMatchObject({ role: 'sidekick' })
    expect(created?.variants).toHaveLength(1)
    expect(created?.variants[0]?.productionContext?.references ?? []).toEqual([])
    expect(production.storyAssetsRepository.createAssetInputsForTest.find((input) => input.name === '阿莲'))
      .toMatchObject({ createdByUserId: 'user_1' })

    const plan = production.agentPlansRepository.plansForTest[0]
    const item = plan?.planGraph?.items[0]
    const node = item?.nodes[0]
    if (!node) {
      throw new Error('expected one bound asset image node')
    }
    expect(item?.nodes).toHaveLength(1)
    expect(item?.group).toBeUndefined()
    expect(item?.edges).toEqual([])
    if (node?.nodeType !== 'image_generation') {
      throw new Error('expected an image_generation plan node')
    }
    expect(node.assetBinding).toMatchObject({
      isPrimary: true,
      refKey: created?.refKey ?? '',
      storyAssetId: created?.id ?? '',
    })
    expect(node.prompt).toContain('Streetwear sidekick with dyed hair, urban night backdrop.')
    expect(node.prompt).not.toContain('夜市雨中状态')
    expect(node.taskDraft.kind).toBe('image_generation')
  })

  test('persists the first real look on base, keeps distinct scene states and passes shot purpose to image planning', async () => {
    const production = await productionDependencies()
    const script = '诺安穿深蓝校服坐在教室第一排。同学们散去后，同一教室空无一人。'
    const storyboard = '#shot 1 [sh_a1b2]\nduration: 5s\n---\n教室全景，诺安在第一排。\n\n#shot 2 [sh_c3d4]\nduration: 4s\n---\n同机位表现放学后的空教室。'
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: script, docType: 'episode_script', format: 'screenplay', scope: { type: 'project', id: 'project_1' }, title: '本集剧本',
    })
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: storyboard, docType: 'storyboard', format: 'storyboard', scope: { type: 'project', id: 'project_1' }, title: '已有分镜',
    })
    const population = { mode: 'subjects', description: '诺安与同学们在座', subjects: [{ assetRef: 'new_student', stateKey: 'base', placement: '第一排' }] }
    const purpose = '第 1 镜建立第一排与讲台的关系，为有人与放学空教室的对照提供相同空间布局。'
    const extraction = {
      newEntities: [
        { tempRef: 'new_student', assetType: 'character', name: '诺安', description: '右眉尾有一颗痣。' },
        { tempRef: 'new_room', assetType: 'scene', name: '教室', description: '前方黑板，两列课桌，右侧窗户。' },
      ],
      stateChanges: [
        { refKey: 'new_student', stateKey: 'base', action: 'update', title: '上课校服', description: '深蓝校服，衣服整洁。' },
        { refKey: 'new_room', stateKey: 'base', action: 'update', title: '上课有人', description: '诺安与同学们在课桌前就坐。', productionContext: {
          population, references: [{ renderKey: 'space_anchor', title: '教室全景', description: '从后排朝讲台看，保留在座学生。', purpose, population }],
        } },
        { refKey: 'new_room', stateKey: 'after-school', action: 'create', title: '放学无人', description: '学生已全部离开，桌椅排列与上课时一致。', inheritsFrom: 'base', productionContext: { population: { mode: 'empty' } } },
      ],
      referenceRequests: [{ refKey: 'new_room', stateKey: 'base', renderKey: 'space_anchor', title: '教室全景', description: '从后排朝讲台看，保留在座学生。', purpose, population, evidence: { excerpt: '诺安穿深蓝校服坐在教室第一排。' } }],
      usages: [{ refKey: 'new_room', stateKey: 'base', shotId: 'sh_a1b2' }, { refKey: 'new_room', stateKey: 'after-school', shotId: 'sh_c3d4' }],
    }
    let calls = 0
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(JSON.stringify(
      calls++ === 0 ? extraction : { prompt: '按指定状态和视图制作一张参考图。', variants: [] },
    )) })
    const result = await new AgentResponder(await runtimeDeps(model, production.dependencies)).streamAssistantMessage(
      productionInput('assets.extract', '依据本集剧本和已有分镜抽取资产。'), () => {},
    )
    expect(result.status).toBe('sent')
    expect(model.doStreamCalls).toHaveLength(4)
    const initialContext = JSON.stringify(model.doStreamCalls[0]!.prompt)
    expect(initialContext).toContain('sh_c3d4')
    expect(initialContext).toContain('同学们散去后')
    const assets = await production.storyAssetsRepository.listAssets({ accountId: 'account_1', scope: { type: 'project', id: 'project_1' } })
    const student = assets.find(asset => asset.name === '诺安')!
    const room = assets.find(asset => asset.name === '教室')!
    expect(student.description).toBe('右眉尾有一颗痣。')
    expect(student.variants).toHaveLength(1)
    expect(student.variants[0]).toMatchObject({ stateKey: 'base', title: '上课校服', description: '深蓝校服，衣服整洁。' })
    expect(room.variants).toHaveLength(2)
    const occupied = room.variants.find(variant => variant.stateKey === 'base')!
    expect(occupied).toMatchObject({ title: '上课有人', description: '诺安与同学们在课桌前就坐。' })
    expect(occupied.productionContext?.population?.subjects?.[0]?.assetRef).toBe(student.refKey)
    expect(occupied.productionContext?.references).toHaveLength(1)
    expect(occupied.productionContext?.references?.[0]).toMatchObject({ purpose, population: { subjects: [{ assetRef: student.refKey }] } })
    expect(room.variants.find(variant => variant.stateKey === 'after-school')?.productionContext?.population?.mode).toBe('empty')
    expect(model.doStreamCalls.slice(1).some(call => JSON.stringify(call.prompt).includes(purpose))).toBe(true)
    const items = production.agentPlansRepository.plansForTest[0]!.planGraph!.items
    expect(items).toHaveLength(3)
    expect(items.every(item => item.nodes.length === 1 && item.status !== 'failed')).toBe(true)
    expect(items.flatMap(item => item.nodes).filter(node => node.nodeType === 'image_generation' && node.assetBinding?.storyAssetId === room.id)).toHaveLength(2)
  })

  test('creates a state variant and plans one image-to-image node without changing the base identity', async () => {
    const production = await productionDependencies()
    const before = await production.storyAssetsRepository.findAssetById('account_1', 'asset_lihua')
    const responses = [
      generatedText(JSON.stringify({
        mentions: ['char_lihua'],
        newEntities: [],
        unresolved: [],
        updates: [],
        stateChanges: [{
          description: '战斗服沾满雨水，脸和发型保持不变。',
          inheritsFrom: 'var_lihua-base',
          refKey: 'char_lihua',
          stateKey: 'battle-wet',
          title: '湿透战斗服',
        }],
      })),
      generatedText(JSON.stringify({
        prompt: '李华湿透战斗服，保留原脸和发型。',
        variants: [
          { key: 'battle-wet', prompt: '李华湿透战斗服状态，参考已有脸和发型', title: '湿透战斗服' },
        ],
      })),
    ]
    const promptTexts: string[] = []
    const model = new MockLanguageModelV3({
      doStream: async (options) => {
        promptTexts.push(JSON.stringify(options.prompt))
        return responses.shift()!
      },
    })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))

    const result = await responder.streamAssistantMessage(
      productionInput('assets.extract', '李华换成战斗服，脸和发型保持一致。'),
      () => undefined,
    )

    expect(result.parts[1]).toMatchObject({
      failedCount: 0,
      itemCount: 1,
      status: 'planned',
      type: 'plan',
    })
    expect(result.parts[3]).toMatchObject({
      text: '抽取完成：新建 0 个资产，更新 0 个，拒绝 0 个操作，规划 1 个参考图节点。',
      type: 'text',
    })

    const after = await production.storyAssetsRepository.findAssetById('account_1', 'asset_lihua')
    expect(after?.description).toBe(before?.description)
    expect(after?.images).toEqual(before?.images)
    const stateVariant = after?.variants.find((variant) => variant.stateKey === 'battle-wet')
    expect(stateVariant).toMatchObject({
      description: '战斗服沾满雨水，脸和发型保持不变。',
      inheritsFromVariantId: before?.variants[0]?.id,
      isDefault: false,
      refKey: 'var_char-lihua-battle-wet',
    })

    const item = production.agentPlansRepository.plansForTest[0]?.planGraph?.items[0]
    expect(item?.group).toBeUndefined()
    expect(item?.edges).toEqual([])
    expect(item?.nodes).toHaveLength(1)
    const node = item?.nodes[0]
    if (node?.nodeType !== 'image_generation') {
      throw new Error('expected an image_generation plan node')
    }
    expect(node.key).toBe('asset-char_lihua-var_char-lihua-battle-wet-identity_anchor')
    expect(node.assetBinding).toMatchObject({
      isPrimary: true,
      refKey: 'char_lihua',
      storyAssetId: 'asset_lihua',
      variantId: stateVariant?.id,
    })
    expect(node.mediaSlots).toEqual([{
      key: 'slot-image-existing-asset',
      label: '李华',
      order: 0,
      required: true,
      slot: 'inputImages',
      source: { mediaObjectId: 'media_lihua', type: 'media_object' },
    }])
    // The image-prompt call is told the base image is attached, so it
    // writes the change rather than re-describing the character from
    // scratch as if this were a text-to-image render.
    expect(promptTexts[1]).toContain('image-to-image input')
    // The form is snapshotted onto the state it produces, so a second
    // state of the same character cannot overwrite it.
    expect(stateVariant?.productionRecipe).toMatchObject({
      referenceMediaObjectIds: [],
    })
    expect(stateVariant?.productionContext?.renderRecipes?.identity_anchor?.referenceMediaObjectIds).toEqual([])
    expect(after?.productionRecipe).toBeUndefined()
  })

  test('returns no plan part when a repeated extraction has no delta', async () => {
    const production = await productionDependencies()
    const model = new MockLanguageModelV3({
      doStream: generatedText(JSON.stringify({
        mentions: ['char_lihua'],
        newEntities: [],
        stateChanges: [],
        unresolved: [],
        updates: [],
      })),
    })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))

    const result = await responder.streamAssistantMessage(
      productionInput('assets.extract', '剧本没有变化，再检查一次。'),
      () => undefined,
    )

    expect(result.parts.map((part) => part.type)).toEqual(['asset_changes', 'text'])
    expect(production.agentPlansRepository.plansForTest).toHaveLength(0)
    expect(result.parts[1]).toMatchObject({
      text: '抽取完成：新建 0 个资产，更新 0 个，拒绝 0 个操作，规划 0 个参考图节点。',
      type: 'text',
    })
  })

  test('repeated extraction plans an imageless mentioned asset after its canvas node is removed', async () => {
    const production = await productionDependencies()
    const responses = [
      generatedText(JSON.stringify({
        mentions: ['char_aming'],
        newEntities: [],
        stateChanges: [],
        unresolved: [],
        updates: [],
      })),
      generatedText(JSON.stringify({
        prompt: '阿明角色设定图。',
        variants: [
          { key: 'identity_anchor', prompt: '阿明正面、侧面、背面三视图', title: '三视图' },
        ],
      })),
    ]
    const model = new MockLanguageModelV3({
      doStream: async () => responses.shift()!,
    })
    const responder = new AgentResponder({
      ...(await runtimeDeps(model, production.dependencies)),
      workflowSnapshotReader: {
        snapshotCanvas: async () => canvasView([]),
      },
    })

    const result = await responder.streamAssistantMessage(
      productionInput('assets.extract', '阿明再次进入画面。'),
      () => undefined,
    )

    expect(result.parts[1]).toMatchObject({ itemCount: 1, type: 'plan' })
    expect(production.agentPlansRepository.plansForTest[0]?.planGraph?.items[0]?.identity).toEqual({
      kind: 'asset_variant',
      variantId: 'asset_missing_base',
    })
  })

  test('fills explicit missing asset variants without another extraction model call', async () => {
    const production = await productionDependencies()
    const model = new MockLanguageModelV3({
      doStream: generatedText(JSON.stringify({
        prompt: '阿明角色设定图。',
        variants: [
          { key: 'identity_anchor', prompt: '阿明正面、侧面、背面三视图', title: '三视图' },
        ],
      })),
    })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('assets.extract', '补齐本集缺少的资产图。')
    input.run = {
      ...input.run!,
      runIntent: { mode: 'fill_gaps', targetIds: ['var_aming-base'] },
    }

    const result = await responder.streamAssistantMessage(input, () => undefined)

    expect(result.parts[1]).toMatchObject({ itemCount: 1, type: 'plan' })
    expect(model.doStreamCalls).toHaveLength(1)
    expect(production.agentPlansRepository.plansForTest[0]?.planGraph?.items[0]?.identity).toEqual({
      kind: 'asset_variant',
      variantId: 'asset_missing_base',
    })
  })

  test('a scoped image-plan retry routes only the failed view and preserves the already planned parent', async () => {
    const production = await productionDependencies()
    const updated = await production.dependencies.storyAssetsService.createVariant('account_1', 'asset_missing', {
      description: '现代便装，身份不变。', stateKey: 'modern', title: '现代便装',
    })
    const modern = updated.variants.find(variant => variant.stateKey === 'modern')!
    const first = new MockLanguageModelV3({
      doStream: async options => {
        if (!JSON.stringify(options.prompt).includes('default=true')) throw new Error('provider unavailable')
        return generatedText(JSON.stringify({ prompt: '阿明主图', negativePrompt: '' }))
      },
    })
    const firstInput = productionInput('assets.extract', '补齐现代状态。')
    firstInput.run = { ...firstInput.run!, runIntent: { mode: 'fill_gaps', targetIds: [modern.refKey] } }
    await new AgentResponder(await runtimeDeps(first, production.dependencies)).streamAssistantMessage(firstInput, () => undefined)
    const original = production.agentPlansRepository.plansForTest[0]!
    const source = original.planGraph!.items
    const snapshot = await production.dependencies.agentPlansService.findLatestPlan({
      accountId: 'account_1', chainKey: 'assets.extract', workflowId: 'workflow_1', includeItems: false,
    })
    expect(snapshot?.items).toEqual([])
    expect(snapshot?.planGraph).toEqual(original.planGraph)
    expect(original.items).toHaveLength(2)
    expect(original.status).toBe('partial')
    expect(source.map(item => item.status)).toEqual(['planned', 'failed'])
    const model = new MockLanguageModelV3({ doStream: generatedText(JSON.stringify({ prompt: '阿明现代状态', negativePrompt: '' })) })
    const input = productionInput('assets.extract', '仅补未就绪的参考图规划。')
    input.run = { ...input.run!, id: 'retry_run', assistantMessageId: 'retry_message', runIntent: {
      mode: 'fill_gaps', targetIds: [modern.refKey + '#identity_anchor'], retryPlanId: original.id, skipReview: true,
    } }
    const result = await new AgentResponder(await runtimeDeps(model, production.dependencies)).streamAssistantMessage(input, () => undefined)
    const plan = production.agentPlansRepository.plansForTest.find(plan => plan.assistantRunId === 'retry_run')
    expect(model.doStreamCalls).toHaveLength(1)
    expect(result.parts.find(part => part.type === 'plan')).toMatchObject({ itemCount: 2, failedCount: 0 })
    expect(plan?.id).not.toBe(original.id)
    expect(plan?.planGraph?.items[0]).toEqual(source[0]!)
    expect(plan?.planGraph?.items[1]?.status).toBe('planned')
    expect(plan?.planGraph?.items[1]?.nodes[0]?.prompt).toContain('阿明现代状态')
    expect(plan?.planGraph?.items[1]?.nodes[0]?.mediaSlots.some(slot =>
      slot.source.type === 'plan_node_output' && slot.source.nodeKey === source[0]!.nodes[0]!.key)).toBe(true)
    expect(production.agentPlansRepository.plansForTest.find(plan => plan.id === original.id)?.planGraph?.items).toEqual(source)
  })

  test('retains a dependent prompt for recompilation without marking it runnable when its base source fails', async () => {
    const production = await productionDependencies()
    const before = await production.storyAssetsRepository.findAssetById('account_1', 'asset_missing')
    const base = before?.variants[0]
    if (!base) throw new Error('expected base variant')
    const updated = await production.dependencies.storyAssetsService.createVariant('account_1', 'asset_missing', {
      description: '现代便装，身份不变。',
      inheritsFromVariantId: base.id,
      stateKey: 'modern',
      title: '现代便装',
    })
    const modern = updated.variants.find((variant) => variant.stateKey === 'modern')
    if (!modern) throw new Error('expected modern variant')
    const model = new MockLanguageModelV3({
      doStream: async (options) => {
        const prompt = JSON.stringify(options.prompt)
        if (prompt.includes('default=true')) throw new Error('base prompt generation failed')
        return generatedText(JSON.stringify({
          prompt: '阿明现代状态。',
          variants: [{ key: 'modern_state', prompt: '同一阿明，现代便装', title: '现代便装' }],
        }))
      },
    })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
    const input = productionInput('assets.extract', '补齐现代状态。')
    input.run = {
      ...input.run!,
      runIntent: { mode: 'fill_gaps', targetIds: [modern.refKey] },
    }

    await responder.streamAssistantMessage(input, () => undefined)

    const items = production.agentPlansRepository.plansForTest[0]?.planGraph?.items ?? []
    expect(items).toHaveLength(2)
    expect(items[0]?.report.issues[0]?.code).toBe('image_plan_generation_failed')
    expect(items[1]?.report.issues[0]?.code).toBe('variant_source_plan_missing')
    expect(items[1]?.status).toBe('failed')
    expect(items[1]?.nodes).toHaveLength(1)
    expect(items[1]?.nodes[0]?.prompt).toContain('阿明')
  })

  test('binds a style profile from chat and injects it at compile time', async () => {
    const production = await productionDependencies()
    const styleModel = new MockLanguageModelV3({
      doStream: generatedText(JSON.stringify({
        image: { negativePrompt: 'photorealism', prompt: 'hand-painted gouache, muted palette' },
        referenceNotes: ['matches the moodboard'],
        summary: '手绘水粉，低饱和怀旧色调。',
        video: { prompt: 'gouache texture, soft film grain, 24fps feel' },
      })),
    })
    const responder = new AgentResponder(await runtimeDeps(styleModel, production.dependencies))

    const styleResult = await responder.streamAssistantMessage(
      productionInput('style.bind', '整体走手绘水粉、低饱和怀旧风。'),
      () => undefined,
    )
    expect(styleResult.parts[0]).toMatchObject({ type: 'text' })
    const stylePrompt = JSON.stringify(styleModel.doStreamCalls[0]?.prompt)
    expect(stylePrompt).toContain('首批剧本内容')
    expect(stylePrompt).not.toContain('后续追加剧本')
    const saved = await production.dependencies.styleProfilesRepository.findByScope({
      accountId: 'account_1',
      scope: { id: 'project_1', type: 'project' },
    })
    expect(saved?.summary).toBe('手绘水粉，低饱和怀旧色调。')

    const storyboardModel = new MockLanguageModelV3({
      doStream: generatedText('#shot 1\nduration: 5s\n---\n夜市追逐。'),
    })
    const storyboardResponder = new AgentResponder(await runtimeDeps(storyboardModel, production.dependencies))
    await storyboardResponder.streamAssistantMessage(
      productionInput('writing.storyboard', '为本集生成分镜。'),
      () => undefined,
    )
    const storyboardPrompt = JSON.stringify(storyboardModel.doStreamCalls[0]?.prompt)
    expect(storyboardPrompt).toContain('手绘水粉，低饱和怀旧色调。')
    expect(storyboardPrompt).toContain('gouache texture, soft film grain, 24fps feel')
    expect(storyboardPrompt).not.toContain('hand-painted gouache, muted palette')
    expect(storyboardPrompt).not.toContain('首批剧本内容')

    // Both authoring and compilation receive the same video style.
    const shotModel = new MockLanguageModelV3({
      doStream: generatedText(`duration: 5s
---
夜市霓虹下的追逐。`),
    })
    const shotResponder = new AgentResponder(await runtimeDeps(shotModel, production.dependencies))
    await shotResponder.streamAssistantMessage(
      productionInput('production.storyboard_to_video', `#shot 1
duration: 5s
---
夜市霓虹下的追逐。`),
      () => undefined,
    )
    const plan = production.agentPlansRepository.plansForTest.at(-1)
    expect(JSON.stringify(shotModel.doStreamCalls[0]?.prompt)).toContain('gouache texture, soft film grain, 24fps feel')
    const videoNode = plan?.planGraph?.items[0]?.nodes.find((node) => node.nodeType === 'video_generation')
    expect(videoNode?.prompt).toContain('Style: gouache texture, soft film grain, 24fps feel')
    expect(plan?.planGraph?.items[0]?.report.adjustments).toContainEqual({
      code: 'style_applied',
      params: { medium: 'video' },
    })
  })

  test('passes prior conversation into style binding without duplicating the latest request', async () => {
    const production = await productionDependencies()
    const model = new MockLanguageModelV3({
      doStream: generatedText(JSON.stringify({
        image: { prompt: 'black-and-white film grain, high contrast' },
        referenceNotes: ['derived from earlier chat direction'],
        summary: '黑白胶片，高反差，明显颗粒。',
        video: { prompt: 'monochrome film texture, dramatic contrast' },
      })),
    })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))

    await responder.streamAssistantMessage({
      ...productionInput('style.bind', '把前面的黑白电影感觉绑定成项目风格。'),
      history: [
        {
          accountId: 'account_1',
          createdAt: timestamp,
          id: 'message_1',
          orderIndex: 0,
          parts: [{ type: 'text', text: '前面提到整体像黑白胶片，颗粒明显，反差强。' }],
          role: 'user',
          status: 'sent',
          threadId: 'thread_1',
          updatedAt: timestamp,
        },
        {
          accountId: 'account_1',
          createdAt: timestamp,
          id: 'message_2',
          orderIndex: 1,
          parts: [{ type: 'text', text: '可以按黑白电影和高反差来延展。' }],
          role: 'assistant',
          status: 'sent',
          threadId: 'thread_1',
          updatedAt: timestamp,
        },
        {
          accountId: 'account_1',
          createdAt: timestamp,
          id: 'message_3',
          orderIndex: 2,
          parts: [{ type: 'text', text: '把前面的黑白电影感觉绑定成项目风格。' }],
          role: 'user',
          status: 'sent',
          threadId: 'thread_1',
          updatedAt: timestamp,
        },
      ],
    }, () => undefined)

    const prompt = model.doStreamCalls[0]?.prompt
    const historyUser = prompt?.find((message) =>
      message.role === 'user' && JSON.stringify(message).includes('前面提到整体像黑白胶片'))
    const historyAssistant = prompt?.find((message) =>
      message.role === 'assistant' && JSON.stringify(message).includes('可以按黑白电影和高反差来延展'))
    expect(historyUser).toEqual({
      role: 'user',
      content: [{ type: 'text', text: '前面提到整体像黑白胶片，颗粒明显，反差强。' }],
    })
    expect(historyAssistant).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: '可以按黑白电影和高反差来延展。' }],
    })
    expect(JSON.stringify(prompt?.at(-1))).toContain('Style request:')
    expect(JSON.stringify(prompt?.at(-1))).toContain('把前面的黑白电影感觉绑定成项目风格。')
    expect(JSON.stringify(prompt)).toContain('前面提到整体像黑白胶片')
  })

  test('a second style binding overwrites only the fields its patch names', async () => {
    const production = await productionDependencies()
    await production.dependencies.styleProfilesRepository.upsertByScope({
      accountId: 'account_1',
      id: 'style_profile_1',
      image: { negativePrompt: 'photorealism', prompt: 'hand-painted gouache, muted palette' },
      referenceNotes: ['matches the moodboard'],
      scope: { id: 'project_1', type: 'project' },
      summary: '手绘水粉，低饱和怀旧色调。',
      timestamp,
      video: { prompt: 'gouache texture, soft film grain' },
    })
    const model = new MockLanguageModelV3({
      doStream: generatedText(JSON.stringify({ video: { prompt: '24fps hand-drawn cadence' } })),
    })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))

    const result = await responder.streamAssistantMessage(
      productionInput('style.bind', '视频那边换成 24fps 手绘节奏，其它别动。'),
      () => undefined,
    )

    // The bound profile is in the prompt, so the run revises it instead
    // of re-deriving one from the conversation.
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('hand-painted gouache, muted palette')
    const saved = await production.dependencies.styleProfilesRepository.findByScope({
      accountId: 'account_1',
      scope: { id: 'project_1', type: 'project' },
    })
    expect(saved).toMatchObject({
      id: 'style_profile_1',
      image: { negativePrompt: 'photorealism', prompt: 'hand-painted gouache, muted palette' },
      referenceNotes: ['matches the moodboard'],
      summary: '手绘水粉，低饱和怀旧色调。',
      video: { prompt: '24fps hand-drawn cadence' },
    })
    expect(result.parts[0]).toMatchObject({ type: 'text' })
    expect(JSON.stringify(result.parts[0])).toContain('已调整镜头与动态')
    expect(result.parts.find(part => part.type === 'style_change')).toMatchObject({ fromVersion: 1, toVersion: 2, changed: ['videoPrompt'] })
  })

  test('a saved selection survives a lost notification and recovers without AI or overwriting later human edits', async () => {
    const production = await productionDependencies()
    const repository = production.dependencies.styleProfilesRepository
    const scope = { id: 'project_1', type: 'project' as const }
    const original = await repository.upsertByScope({ accountId: 'account_1', scope, id: 'style_1', summary: '写实电影感',
      image: { prompt: '写实光影' }, video: { prompt: '固定机位' }, referenceNotes: [], timestamp })
    const model = new MockLanguageModelV3({ doStream: async () => generatedText('```json\n{"reply":"已改为美漫风格。","replacement":"美漫图像小说感"}\n```') })
    const deps = { ...await runtimeDeps(model, production.dependencies),
      styleProfileEventPublisher: { publishChanged: async () => { throw new Error('notification unavailable') } } }
    const input = productionInput('style.bind', '美漫风格')
    input.run = { ...input.run!, assistantMessageId: 'selection-message', runIntent: { mode: 'style_selection',
      field: 'summary', action: 'rewrite', version: original.version!, start: 0, end: original.summary.length, text: original.summary } }
    await expect(new AgentResponder(deps).streamAssistantMessage(input, () => {})).rejects.toThrow('notification unavailable')
    const saved = (await repository.findByScope({ accountId: 'account_1', scope }))!
    const edited = await repository.upsertByScope({ ...saved, accountId: 'account_1', scope, summary: '人工调整后的版本',
      expectedVersion: saved.version, actor: 'human', timestamp })
    deps.modelFactory = new StaticModelFactory(undefined)
    const response = await new AgentResponder(deps).streamAssistantMessage(input, () => {})
    expect(model.doStreamCalls).toHaveLength(1)
    expect(response.parts.find(part => part.type === 'style_change')).toMatchObject({ fromVersion: original.version, toVersion: saved.version, changed: ['summary'] })
    expect((await repository.findByScope({ accountId: 'account_1', scope }))?.version).toBe(edited.version)
    expect((await repository.findByScope({ accountId: 'account_1', scope }))?.summary).toBe('人工调整后的版本')
  })

  test('a style binding that overwrites nothing leaves the bound profile untouched', async () => {
    const production = await productionDependencies()
    const bound = await production.dependencies.styleProfilesRepository.upsertByScope({
      accountId: 'account_1',
      id: 'style_profile_1',
      image: { prompt: 'hand-painted gouache' },
      referenceNotes: [],
      scope: { id: 'project_1', type: 'project' },
      summary: '手绘水粉。',
      timestamp,
      video: { prompt: 'gouache texture' },
    })
    const model = new MockLanguageModelV3({ doStream: generatedText('{}') })
    const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))

    await responder.streamAssistantMessage(
      productionInput('style.bind', '先不用改，保持现在的风格。'),
      () => undefined,
    )

    const saved = await production.dependencies.styleProfilesRepository.findByScope({
      accountId: 'account_1',
      scope: { id: 'project_1', type: 'project' },
    })
    expect(saved).toEqual(bound)
  })

  test('persists a failed plan when storyboard parsing and repair fail', async () => {
    const { agentPlansRepository, dependencies } = await productionDependencies()
    const model = new MockLanguageModelV3({
      doStream: async () => generatedText('not a storyboard either'),
    })
    const responder = new AgentResponder(await runtimeDeps(model, dependencies))

    const result = await responder.streamAssistantMessage(
      productionInput('production.storyboard_to_video', 'loose unparseable storyboard'),
      () => undefined,
    )

    expect(result.parts[0]).toMatchObject({
      failedCount: 1,
      status: 'failed',
      type: 'plan',
    })
    const plan = agentPlansRepository.plansForTest[0]
    expect(plan?.status).toBe('failed')
    expect(plan?.planGraph?.items[0]?.report.issues[0]?.code).toBe('envelope_parse_failed')
    expect(plan?.items[0]?.status).toBe('failed')
  })
})


test('asset extraction rejects the title-only pseudoepisode before calling AI', async () => {
  const production = await productionDependencies()
  const model = new MockLanguageModelV3({ doStream: async () => { throw new Error('No model should be called') } })
  await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
    content: '# 第1集 · 第 1 集\n\n《夏末长信》\n\n', docType: 'episode_script', format: 'screenplay',
    scope: { type: 'project', id: 'project_1' }, title: '第1集',
  })
  const createdBefore = production.storyAssetsRepository.createAssetInputsForTest.length
  const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
  await expect(responder.streamAssistantMessage(productionInput('assets.extract', '从本集剧本抽取人物、场景与道具资产。'), () => {}))
    .rejects.toMatchObject({ code: 'ASSET_SOURCE_BODY_MISSING' })
  expect(model.doStreamCalls).toHaveLength(0)
  expect(production.storyAssetsRepository.createAssetInputsForTest).toHaveLength(createdBefore)
})

const classifiedRuntimeDeps = async (model: LanguageModel, production: Awaited<ReturnType<typeof productionDependencies>>['dependencies']) => {
  const { storyboardIntentClassifier: _fixture, ...deps } = await runtimeDeps(model, production)
  return deps
}

// These tests exercise the production classifier and model-call wrapper, without
// executorIntentFixture. Canned model outputs verify routing, not LLM accuracy.
describe('model-backed storyboard classification', () => {
  const classify = (patch: Partial<StoryboardIntent> = {}) => JSON.stringify({
    operation: 'generate_storyboard', scope: 'all_storyboard', targetShotIds: [], referenceShotIds: [],
    episode: 'current', certainty: 'clear', question: '', ...patch,
  })
  const current = '#shot 1 [sh_a1b2]\nduration: 5s\n---\nFirst.\n\n#shot 2 [sh_c3d4]\nduration: 5s\n---\nSecond.'
  const createDocument = (production: Awaited<ReturnType<typeof productionDependencies>>) =>
    production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: current, docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })

  test('the workbench compile action covers every shot without asking a model what was meant', async () => {
    const production = await productionDependencies()
    const document = await createDocument(production)
    const model = new MockLanguageModelV3({ doStream: async ({ prompt }) => {
      const shot = Number([...JSON.stringify(prompt).matchAll(/shotIndex\\*":(\d+)/g)].at(-1)?.[1] ?? 1)
      return generatedText(`duration: 5s\n---\n${shot === 1 ? 'First.' : 'Second.'}`)
    } })
    const responder = new AgentResponder(await classifiedRuntimeDeps(model, production.dependencies))
    const input = productionInput('production.storyboard_to_video', '把当前分镜表编译成视频节点。')
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard', baseVersion: 1 }, runIntent: { mode: 'compile_episode_videos' } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts.find(part => part.type === 'document')?.videoSync?.items.map(item => item.identity)).toEqual([
      { kind: 'shot', documentId: document.id, shotId: 'sh_a1b2' }, { kind: 'shot', documentId: document.id, shotId: 'sh_c3d4' }])
    // One request per shot, and none spent on classifying the button.
    expect(model.doStreamCalls).toHaveLength(2)
  })

  test.each([
    ['production.storyboard_to_video', { mode: 'compile_episode_videos', skipReview: true }],
    ['writing.storyboard', { mode: 'write_episode_storyboard', skipReview: true }],
  ] as const)('a caller that skips the review keeps it skipped through the storyboard router: %s', async (chain, runIntent) => {
    const production = await productionDependencies()
    await createDocument(production)
    const model = new MockLanguageModelV3({ doStream: async ({ prompt }) => {
      if (chain === 'writing.storyboard') return generatedText(current)
      const shot = Number([...JSON.stringify(prompt).matchAll(/shotIndex\\*":(\d+)/g)].at(-1)?.[1] ?? 1)
      return generatedText(`duration: 5s\n---\n${shot === 1 ? 'First.' : 'Second.'}`)
    } })
    const deps = { ...await classifiedRuntimeDeps(model, production.dependencies),
      qualityReview: { settings: () => ({ enabled: true, totalTimeoutMs: 5_000, firstOutputTimeoutMs: 5_000, idleTimeoutMs: 5_000 }) } }
    const input = productionInput(chain, chain === 'writing.storyboard' ? '依据文案撰写分镜。' : '把当前分镜表编译成视频节点。')
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard', baseVersion: 1 }, runIntent }
    const result = await new AgentResponder(deps).streamAssistantMessage(input, () => undefined)
    expect(result.status).toBe('sent')
    expect(result.parts.some(part => part.type === 'quality_review')).toBe(false)
    expect(JSON.stringify(model.doStreamCalls.map(call => call.prompt))).not.toContain('quality review')
  })

  test.each(['writing.storyboard', 'production.storyboard_to_video'] as const)(
    'three grids and duration constraints generate a full storyboard despite revise UI mode: %s', async chain => {
      const production = await productionDependencies()
      const request = '上面三张宫格图分别是本集的分镜宫格图，一个镜头 13-15秒，整体1-2分钟，完成生成完整分镜表'
      const storyboard = Array.from({ length: 6 }, (_, i) => `#shot ${i + 1} [sh_${String(i + 1).padStart(4, '0')}]\nduration: 14s\n---\n画面${i + 1}`).join('\n\n')
      const outputs = [classify(), storyboard]
      const model = new MockLanguageModelV3({ doStream: async () => generatedText(outputs.shift()!) })
      const responder = new AgentResponder({ ...await classifiedRuntimeDeps(model, production.dependencies),
        attachmentReader: new ChatAttachmentReader({ readBody: async () => new TextEncoder().encode('grid') }) })
      const input = productionInput(chain, '', [{ type: 'text', text: request },
        ...Array.from({ length: 3 }, (_, i) => ({ type: 'image' as const, mediaObjectId: `grid-${i}`, mimeType: 'image/png' }))])
      input.run = { ...input.run!, documentTarget: { docType: 'storyboard' }, runIntent: { mode: 'revise' } }
      const deltas: string[] = []
      const result = await responder.streamAssistantMessage(input, delta => { deltas.push(delta.delta) })
      expect(result.parts[0]).toMatchObject({ type: 'document', text: storyboard })
      expect(model.doStreamCalls).toHaveLength(2)
      const classification = JSON.stringify(model.doStreamCalls[0]!.prompt)
      expect(classification).toContain(request)
      expect(classification).toContain('grid-2')
      expect(classification).toContain('missing')
      expect(classification).not.toContain('"runIntent"')
      expect(model.doStreamCalls[1]!.prompt.flatMap(message => Array.isArray(message.content)
        ? message.content.filter(part => part.type === 'file' && part.mediaType === 'image/png') : [])).toHaveLength(3)
      expect(deltas.join('')).toBe(storyboard)
      expect(production.agentPlansRepository.plansForTest).toHaveLength(0)
    },
  )

  test.each(['writing.storyboard', 'production.storyboard_to_video'] as const)('advice is read-only regardless of the default mode: %s', async chain => {
    const production = await productionDependencies()
    const document = await createDocument(production)
    const outputs = [classify({ operation: 'discuss', scope: 'none' }), '可以考虑每镜 10 秒，先检查台词长度。当前没有修改。']
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(outputs.shift()!) })
    const responder = new AgentResponder({ ...await classifiedRuntimeDeps(model, production.dependencies) })
    const input = productionInput(chain, '建议把时长改成多少？先不要修改。')
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard' }, runIntent: { mode: 'revise' } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts).toEqual([{ type: 'text', text: '可以考虑每镜 10 秒，先检查台词长度。当前没有修改。' }])
    expect(JSON.stringify(model.doStreamCalls[1]!.prompt)).toContain('READ-ONLY')
    expect(production.agentPlansRepository.plansForTest).toHaveLength(0)
    expect(await production.dependencies.storyDocumentsService.getDocument('account_1', document.id)).toMatchObject({ content: current, version: 1 })
  })

  test('model-selected reference and target remain distinct through differential merging', async () => {
    const production = await productionDependencies()
    await createDocument(production)
    const outputs = [classify({ operation: 'revise_storyboard', scope: 'selected_shots', targetShotIds: ['sh_c3d4'], referenceShotIds: ['sh_a1b2'] }),
      current.replace('First.', 'Unrequested.').replace('Second.', 'Reaction.')]
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(outputs.shift()!) })
    const responder = new AgentResponder({ ...await classifiedRuntimeDeps(model, production.dependencies) })
    const input = productionInput('writing.storyboard', '参考第一镜改写第二镜，增加反应。')
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard' } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts[0]).toMatchObject({ type: 'document', text: current.replace('Second.', 'Reaction.') })
    expect(model.doStreamCalls).toHaveLength(2)
  })

  test('video chat classifies once before the joint prose and video prompt pipeline', async () => {
    const production = await productionDependencies()
    const document = await createDocument(production)
    const outputs = [classify({ operation: 'revise_storyboard', scope: 'selected_shots', targetShotIds: ['sh_c3d4'] }),
      '#shot 2 [sh_c3d4]\nduration: 5s\n---\nSecond in soft light.', 'duration: 5s\n---\nSecond in soft light.']
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(outputs.shift()!) })
    const responder = new AgentResponder(await classifiedRuntimeDeps(model, production.dependencies))
    const input = productionInput('production.storyboard_to_video', '第二镜按刚才建议修改，同步修改提示词。')
    input.history.unshift({ ...input.history[0]!, id: 'previous-advice', role: 'assistant',
      parts: [{ type: 'text', text: '给第二镜增加柔和光线，使用窗边散射光。' }],
      runTimeline: { messageId: 'previous-advice', runId: 'previous-run', threadId: 'thread_1', updatedAt: timestamp,
        steps: [{ data: { chainKey: 'production.storyboard_to_video' }, eventSequence: 1, sequence: 1,
          kind: 'llm', state: 'complete', stepId: 'storyboard.discuss', startedAt: timestamp }] },
    })
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard', baseVersion: document.version } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts[0]).toMatchObject({ type: 'document', text: current.replace('Second.', 'Second in soft light.'),
      videoSync: { documentId: document.id, baseVersion: 1, expectedBindings: [{ shotId: 'sh_c3d4' }],
        items: [{ identity: { shotId: 'sh_c3d4' } }] } })
    expect(model.doStreamCalls).toHaveLength(3)
    expect(model.doStreamCalls.filter(call => JSON.stringify(call.prompt).includes('Return one structured decision'))).toHaveLength(1)
    for (const call of model.doStreamCalls) expect(JSON.stringify(call.prompt)).toContain('窗边散射光')
    expect(await production.dependencies.storyDocumentsService.getDocument('account_1', document.id)).toMatchObject({ content: current, version: 1 })
  })

  test('full regeneration cannot silently drop an existing stable shot identity', async () => {
    const production = await productionDependencies()
    await createDocument(production)
    const outputs = [classify(), '#shot 1 [sh_a1b2]\nduration: 5s\n---\nNew first.', current.replace('First.', 'New first.')]
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(outputs.shift()!) })
    const responder = new AgentResponder(await classifiedRuntimeDeps(model, production.dependencies))
    const input = productionInput('writing.storyboard', '重新生成完整分镜表，保留两个镜头。')
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard' } }
    const result = await responder.streamAssistantMessage(input, () => undefined)
    expect(result.parts[0]).toMatchObject({ type: 'document', text: current.replace('First.', 'New first.') })
    expect(model.doStreamCalls).toHaveLength(3)
    expect(JSON.stringify(model.doStreamCalls[2]!.prompt)).toContain('sh_c3d4')
  })

  test.each(['unknown-target', 'uncertain', 'malformed', 'unknown-operation', 'changed-document'] as const)(
    'invalid or stale classification never reaches generation: %s', async mode => {
      const production = await productionDependencies()
      const document = await createDocument(production)
      const model = new MockLanguageModelV3({ doStream: async () => {
        if (mode === 'changed-document') await production.dependencies.storyDocumentsService.saveDocument('account_1', document.id, {
          content: current.replace('First.', 'Human edit.'), expectedVersion: 1,
        })
        return generatedText(mode === 'malformed' ? 'not json' : mode === 'unknown-operation' ? '{"operation":"delete_everything"}' : classify({
          operation: 'revise_storyboard', scope: 'selected_shots', targetShotIds: [mode === 'unknown-target' ? 'sh_gone' : 'sh_a1b2'],
          ...(mode === 'uncertain' ? { certainty: 'uncertain', question: '要修改哪一镜？' } : {}),
        }))
      } })
      const responder = new AgentResponder({ ...await classifiedRuntimeDeps(model, production.dependencies) })
      const input = productionInput('writing.storyboard', '修改分镜。')
      input.run = { ...input.run!, documentTarget: { docType: 'storyboard' } }
      if (mode === 'malformed' || mode === 'unknown-operation') {
        await expect(responder.streamAssistantMessage(input, () => undefined)).rejects.toThrow()
      } else {
        const result = await responder.streamAssistantMessage(input, () => undefined)
        expect(result.parts.every(part => part.type === 'text' || part.type === 'run_confirmation')).toBe(true)
        if (mode === 'changed-document') expect(result.parts).toEqual([{ type: 'text', text: expect.stringContaining('发生了变化') }])
      }
      expect(model.doStreamCalls).toHaveLength(1)
      expect(production.agentPlansRepository.plansForTest).toHaveLength(0)
      expect(await production.dependencies.storyDocumentsService.getDocument('account_1', document.id)).toMatchObject({
        content: mode === 'changed-document' ? current.replace('First.', 'Human edit.') : current,
      })
    },
  )
})

// Explicit opt-in integration with the configured model and synthetic PNG grids.
// Normal CI remains deterministic; this prepares results in memory, never writes
// business documents or submits video rendering tasks.
test.skipIf(process.env.MINA_STORYBOARD_LIVE !== '1')('live model accepts three grids and jointly optimizes bound video shots', async () => {
  const { storyboardEvaluationModel } = await import('../../test/live/storyboard-model')
  const { parseStoryboardProtocol } = await import('@mina/contracts/modules/series/storyboard-protocol')
  const configured = await storyboardEvaluationModel()
  const production = await productionDependencies(devProfile({ defaultDurationSeconds: 14,
    params: { durationSeconds: 14, resolution: '720p' } }))
  const traces: import('./core/runtime/llm-trace').LlmCallTraceRecord[] = []
  const nodes: WorkflowCanvasNode[] = []
  const directory = process.env.MINA_STORYBOARD_LIVE_GRIDS ?? '/tmp/mina-storyboard-grids'
  const images: ChatMessage['parts'] = [1, 2, 3].map(i => ({ type: 'image', mediaObjectId: `grid-${i}`, mimeType: 'image/png', alt: `宫格图${i}.png` }))
  const responder = new AgentResponder({ ...await classifiedRuntimeDeps(configured.modelFactory.createModel()!, production.dependencies),
    modelFactory: configured.modelFactory, timeoutMs: 120_000,
    workflowSnapshotReader: { snapshotCanvas: async () => canvasView(nodes) },
    llmTrace: { record: async record => { traces.push(record) } },
    attachmentReader: new ChatAttachmentReader({ readBody: async (_accountId, id) => new Uint8Array(await Bun.file(`${directory}/${id}.png`).arrayBuffer()) }),
  })
  const report: Record<string, unknown> = { model: configured.model, source: configured.source, measuredAt: new Date().toISOString(), syntheticImages: true }
  try {
    const initial = productionInput('writing.storyboard', '', [{ type: 'text', text:
      '上面三张宫格图分别是本集的分镜宫格图，一个镜头 13-15秒，整体1-2分钟，完成生成完整分镜表。每张图2格，严格按图中顺序共6镜。内容是红球与蓝色方盒，不添加人物、对白或其他故事。每镜14秒。' }, ...images])
    initial.run = { ...initial.run!, id: 'live-initial', documentTarget: { docType: 'storyboard' }, runIntent: { mode: 'revise' } }
    const generated = await responder.streamAssistantMessage(initial, () => undefined)
    const part = generated.parts.find(part => part.type === 'document')
    expect(part).toBeDefined()
    const parsed = parseStoryboardProtocol(part!.text)
    report.initial = { text: part!.text, valid: parsed.ok, shotCount: parsed.value.length }
    expect(parsed.ok).toBe(true)
    expect(parsed.value).toHaveLength(6)
    expect(parsed.value.every(shot => shot.duration?.kind === 'seconds' && shot.duration.seconds === 14)).toBe(true)
    expect(new Set(parsed.value.map(shot => shot.shotId)).size).toBe(6)
    expect(part!.text).toContain('红')
    expect(part!.text).toContain('球')
    const document = await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: part!.text, docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Synthetic storyboard',
    })
    for (const shot of parsed.value.slice(0, 2)) nodes.push({ id: `live-video-${shot.index}`, type: 'video_generation', position: { x: shot.index * 100, y: 0 },
      data: { nodeType: 'video_generation', title: `Shot ${shot.index}`, config: { origin: { kind: 'shot', documentId: document.id, shotId: shot.shotId! },
        task: { kind: 'video_generation', provider: 'dev', model: 'dev-video', params: { durationSeconds: 14, resolution: '720p' }, prompt: shot.body } } } })
    const revision = productionInput('production.storyboard_to_video', '', [{ type: 'text', text:
      '结合这三张宫格图，对全部已绑定分镜视频节点做优化：增加地面柔和阴影，增强红球动作衔接，保持原故事、每镜14秒和原有镜头数量，不改未绑定镜头。' }, ...images])
    revision.run = { ...revision.run!, id: 'live-bulk', assistantMessageId: 'live-bulk-message', documentTarget: { docType: 'storyboard', baseVersion: document.version }, runIntent: { mode: 'revise' } }
    const optimized = await responder.streamAssistantMessage(revision, () => undefined)
    const updated = optimized.parts.find(part => part.type === 'document')
    report.optimized = updated
    const targets = parsed.value.slice(0, 2).map(shot => shot.shotId)
    expect(updated?.videoSync?.items.map(item => item.identity?.kind === 'shot' ? item.identity.shotId : undefined)).toEqual(targets)
    expect(updated?.videoSync?.expectedBindings.map(binding => binding.nodeId)).toEqual(nodes.map(node => node.id))
    const after = parseStoryboardProtocol(updated!.text)
    expect(after.ok).toBe(true)
    expect(after.value).toHaveLength(6)
    expect(after.value.slice(2)).toEqual(parsed.value.slice(2))
    expect(after.value.map(shot => shot.duration)).toEqual(parsed.value.map(shot => shot.duration))
    expect(await production.dependencies.storyDocumentsService.getDocument('account_1', document.id)).toMatchObject({ content: document.content, version: 1 })
    report.pass = true
  } catch (error) {
    report.pass = false
    report.error = error instanceof Error ? error.name : 'UnknownError'
    throw error
  } finally {
    report.calls = traces.map(trace => ({ step: trace.stepId, durationMs: trace.durationMs, inputTokens: trace.inputTokens,
      outputTokens: trace.outputTokens, finishReason: trace.finishReason, errorCode: trace.errorCode }))
    await Bun.write('/tmp/mina-storyboard-live-flow.json', JSON.stringify(report, null, 2) + '\n')
  }
}, 600_000)

describe('studio advisory review integration', () => {
  const initial = '#shot 1 [sh_a1b2]\nduration: 5s\n---\nKeep this shot.\n\n#shot 2 [sh_c3d4]\nduration: 5s\n---\nOld body.'
  const revised = '#shot 2 [sh_c3d4]\nduration: 5s\n---\nNew body.'
  const report = (): ChatQualityReviewPart => ({
    type: 'quality_review', subject: 'storyboard', status: 'completed', reviewId: 'qr_test',
    inputFingerprint: 'a'.repeat(64), reviewedAt: timestamp, scope: 'selection', summary: 'Possible omission.',
    targets: [{ id: 'sh_c3d4', label: '2', fingerprint: createHash('sha256').update(reviewShotText(parseStoryboardProtocol(initial).value!.find(shot => shot.shotId === 'sh_c3d4')!)).digest('hex') }],
    findings: [{ id: 'finding_1', targetIds: ['sh_c3d4'], severity: 'suggestion', confidence: 'medium', title: 'Improve the action',
      description: 'Clarify this action if intended.', evidence: [{ sourceId: 'script', quote: 'Old body.' }], suggestion: 'Make the action clearer.' }],
  })
  const saveStoryboard = (production: Awaited<ReturnType<typeof productionDependencies>>) =>
    production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: initial, docType: 'storyboard', format: 'storyboard', scope: { id: 'project_1', type: 'project' }, title: 'Storyboard',
    })

  test.each(['completed', 'malformed'] as const)('local storyboard generation preserves its result with %s review', async outcome => {
    const production = await productionDependencies()
    await saveStoryboard(production)
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: 'Original script. Old body.', docType: 'episode_script', format: 'screenplay', scope: { id: 'project_1', type: 'project' }, title: 'Script',
    })
    // A malformed report gets its one repair, which is malformed too. The budget leaves room for
    // that repair whatever the clock does: with exactly 1 s, whether it ran depended on a millisecond passing.
    const replies = [revised, ...(outcome === 'completed'
      ? [JSON.stringify({ summary: 'Check the action.', findings: report().findings.map(({ id: _, ...finding }) => finding) })]
      : ['broken JSON', 'broken JSON'])]
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(replies.shift()!) })
    const deps = { ...await runtimeDeps(model, production.dependencies), qualityReview: { settings: () => ({ enabled: true, totalTimeoutMs: 5_000, firstOutputTimeoutMs: 5_000, idleTimeoutMs: 5_000 }) } }
    const input = productionInput('writing.storyboard', 'Clarify the second shot.')
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard' }, runIntent: { mode: 'revise', targetIds: ['sh_c3d4'] } }
    const result = await new AgentResponder(deps).streamAssistantMessage(input, () => {})
    expect(result.status).toBe('sent')
    expect(result.parts[0]).toMatchObject({ text: initial.replace('Old body.', 'New body.') })
    expect(result.parts.find(part => part.type === 'quality_review')).toMatchObject({
      status: outcome === 'completed' ? 'completed' : 'unavailable', scope: 'selection', targets: [{ id: 'sh_c3d4' }],
      ...(outcome === 'malformed' ? { reason: 'invalid_response' } : {}),
    })
    expect(model.doStreamCalls).toHaveLength(outcome === 'completed' ? 2 : 3)
    expect(replies).toHaveLength(0)
  })

  const reviewReplies = (finding: ChatQualityReviewPart['findings'][number], mode: 'missing description' | 'repair' | 'partial') => {
    const { id: _, description: _description, ...withoutDescription } = finding
    if (mode === 'missing description') return [JSON.stringify({ summary: 'Check the action.', findings: [withoutDescription] })]
    if (mode === 'repair') return [
      JSON.stringify({ summary: 'Check the action.', findings: [{ ...finding, confidence: 'certain' }] }),
      JSON.stringify({ summary: 'Check the action.', findings: [finding] }),
    ]
    const invalid = JSON.stringify({ summary: 'Check these actions.', findings: [finding, { ...finding,
      evidence: [{ sourceId: finding.evidence[0]!.sourceId, quote: 'invented dialogue' }],
    }] })
    return [invalid, invalid]
  }

  test.each(['missing description', 'repair', 'partial'] as const)('standalone video compilation retains its plan with %s review', async mode => {
    const production = await productionDependencies()
    await saveStoryboard(production)
    const finding = { ...report().findings[0]!, targetIds: ['sh_a1b2'], evidence: [{ sourceId: 'source:sh_a1b2', quote: 'Keep this shot.' }] }
    const replies = ['duration: 5s\n---\nA quiet shot.', 'duration: 5s\n---\nA reaction.', ...reviewReplies(finding, mode)]
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(replies.shift()!) })
    const deps = { ...await runtimeDeps(model, production.dependencies), qualityReview: { settings: () => ({ enabled: true, totalTimeoutMs: 5_000, firstOutputTimeoutMs: 5_000, idleTimeoutMs: 5_000 }) } }
    const result = await new AgentResponder(deps).streamAssistantMessage(productionInput('production.storyboard_to_video', '生成视频提示词'), () => {})
    expect(result.parts.find(part => part.type === 'document')?.videoSync?.items).toHaveLength(2)
    expect(production.agentPlansRepository.plansForTest[0]?.planGraph?.items.every(item => item.status !== 'failed')).toBe(true)
    expect(result.parts.find(part => part.type === 'quality_review')).toMatchObject({ subject: 'video_prompts',
      status: mode === 'partial' ? 'partial' : 'completed', findings: [{ targetIds: finding.targetIds, evidence: finding.evidence }] })
    expect(model.doStreamCalls).toHaveLength(mode === 'missing description' ? 3 : 4)
    expect(replies).toHaveLength(0)
  })

  test('a storyboard revision with nested video compilation receives only one outer review', async () => {
    const production = await productionDependencies()
    await saveStoryboard(production)
    const replies = [revised, 'duration: 5s\n---\nNew video prompt.', JSON.stringify({ summary: 'No supported concern.', findings: [] })]
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(replies.shift()!) })
    const deps = { ...await runtimeDeps(model, production.dependencies), qualityReview: { settings: () => ({ enabled: true, totalTimeoutMs: 1_000, firstOutputTimeoutMs: 1_000, idleTimeoutMs: 1_000 }) } }
    const input = productionInput('production.storyboard_to_video', '优化第二镜并同步提示词')
    input.run = { ...input.run!, runIntent: { mode: 'revise', targetIds: ['sh_c3d4'] } }
    const result = await new AgentResponder(deps).streamAssistantMessage(input, () => {})
    expect(result.parts.find(part => part.type === 'document')?.videoSync?.items).toHaveLength(1)
    expect(result.parts.filter(part => part.type === 'quality_review')).toHaveLength(1)
    expect(result.parts.find(part => part.type === 'quality_review')).toMatchObject({ subject: 'storyboard', status: 'completed' })
    expect(model.doStreamCalls).toHaveLength(3)
  })

  test('extraction with no asset changes still reviews the inventory for omissions', async () => {
    const production = await productionDependencies()
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
      content: '阿莲跟着李华穿过夜市。她染着短发，穿着宽松街头风外套。', docType: 'episode_script', format: 'screenplay',
      scope: { type: 'project', id: 'project_1' }, title: '第一集',
    })
    const replies = [JSON.stringify({ newEntities: [], mentions: [], updates: [], unresolved: [] }), JSON.stringify({ summary: 'Please check the inventory.', findings: [] })]
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(replies.shift()!) })
    const deps = { ...await runtimeDeps(model, production.dependencies), qualityReview: { settings: () => ({ enabled: true, totalTimeoutMs: 1_000, firstOutputTimeoutMs: 1_000, idleTimeoutMs: 1_000 }) } }
    const input = productionInput('assets.extract', '从本集剧本抽取资产')
    input.run = { ...input.run!, runIntent: { mode: 'extract_episode_assets' } }
    const result = await new AgentResponder(deps).streamAssistantMessage(input, () => {})
    expect(result.parts.find(part => part.type === 'asset_changes')).toMatchObject({ applied: [] })
    expect(result.parts.find(part => part.type === 'quality_review')).toMatchObject({ subject: 'assets', status: 'completed' })
    expect(model.doStreamCalls).toHaveLength(2)
    expect(production.agentPlansRepository.plansForTest).toHaveLength(0)
  })

  test.each(['missing description', 'repair', 'partial'] as const)('video form editing with %s review preserves the unapplied proposal', async mode => {
    const production = await productionDependencies()
    const prompt = 'Original "action".\nStay seated.'
    const finding = { ...report().findings[0]!, targetIds: ['node-form'], evidence: [{ sourceId: 'current-form', quote: prompt }] }
    const replies = ['<reply>请检查提案。</reply><proposal>' + JSON.stringify({ summary: '优化动作', changes: [
      { id: 'prompt', field: 'prompt', after: 'A clearer action.', reason: 'Clarify motion.' },
    ] }) + '</proposal>', ...reviewReplies(finding, mode)]
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(replies.shift()!) })
    const deps = { ...await runtimeDeps(model, production.dependencies), qualityReview: { settings: () => ({ enabled: true, totalTimeoutMs: 5_000, firstOutputTimeoutMs: 5_000, idleTimeoutMs: 5_000 }) } }
    const input = productionInput('production.node_form_revise', '优化动作')
    input.run = { ...input.run!, formTarget: { baseHash: 'nfs_old', kind: 'video_generation', mediaSlots: [],
      model: 'dev-video', provider: 'dev', params: { durationSeconds: 5, resolution: '720p' }, prompt, workflowId: 'workflow_1' } }
    const result = await new AgentResponder(deps).streamAssistantMessage(input, () => {})
    expect(result.parts.find(part => part.type === 'node_form_proposal')).toMatchObject({ baseHash: 'nfs_old' })
    expect(result.parts.find(part => part.type === 'quality_review')).toMatchObject({ subject: 'node_form',
      status: mode === 'partial' ? 'partial' : 'completed', findings: [{ targetIds: finding.targetIds, evidence: finding.evidence }] })
    expect(input.run.formTarget?.prompt).toBe(prompt)
    expect(model.doStreamCalls).toHaveLength(mode === 'missing description' ? 2 : 3)
    expect(replies).toHaveLength(0)
  })

  test.each(['current', 'partial', 'another shot edited', 'stale', 'forged finding', 'cross thread'] as const)('review repair verifies %s report and limits scope before any model call', async mode => {
    const production = await productionDependencies()
    const document = await saveStoryboard(production)
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(revised) })
    const deps = { ...await runtimeDeps(model, production.dependencies), qualityReview: { settings: () => ({ enabled: true, totalTimeoutMs: 1_000, firstOutputTimeoutMs: 1_000, idleTimeoutMs: 1_000 }) } }
    const input = productionInput('writing.storyboard', 'Untrusted client instruction: rewrite everything.')
    input.history.unshift({ ...input.history[0]!, id: 'review_message', role: 'assistant',
      threadId: mode === 'cross thread' ? 'another_thread' : 'thread_1', parts: [
        { type: 'document', protocol: 'storyboard', text: initial, landing: { kind: 'committed', documentId: document.id, fromVersion: 0, toVersion: 1 } },
        { ...report(), status: mode === 'partial' ? 'partial' : 'completed' },
      ],
    })
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard' }, runIntent: {
      mode: 'revise', targetIds: ['sh_a1b2', 'sh_c3d4'], qualityReview: { messageId: 'review_message', reviewId: 'qr_test', findingIds: [mode === 'forged finding' ? 'unknown' : 'finding_1'] },
    } }
    if (mode === 'stale') await production.dependencies.storyDocumentsService.saveDocument('account_1', document.id, { content: initial.replace('Old body.', 'Manual change.'), expectedVersion: 1 })
    // An edit to a shot the advice is not about leaves the advice applicable, and the revision builds on it.
    if (mode === 'another shot edited') await production.dependencies.storyDocumentsService.saveDocument('account_1', document.id, { content: initial.replace('Keep this shot.', 'Edited elsewhere.'), expectedVersion: 1 })
    if (mode !== 'current' && mode !== 'partial' && mode !== 'another shot edited') {
      await expect(new AgentResponder(deps).streamAssistantMessage(input, () => {})).rejects.toMatchObject({ classification: { messageKey: 'chat_error_quality_review_stale', retryable: false } })
      expect(model.doStreamCalls).toHaveLength(0)
      return
    }
    const result = await new AgentResponder(deps).streamAssistantMessage(input, () => {})
    const expected = initial.replace('Old body.', 'New body.')
    expect(result.parts[0]).toMatchObject({ text: mode === 'another shot edited' ? expected.replace('Keep this shot.', 'Edited elsewhere.') : expected })
    expect(result.parts.some(part => part.type === 'quality_review')).toBe(false)
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).not.toContain('Untrusted client instruction')
    expect(model.doStreamCalls).toHaveLength(1)
  })

  test('adopted advice on a compiled prompt recompiles only that shot and leaves the storyboard as it was', async () => {
    const production = await productionDependencies()
    const document = await saveStoryboard(production)
    const model = new MockLanguageModelV3({ doStream: async () => generatedText('duration: 5s\n---\nNew video prompt.') })
    const deps = { ...await runtimeDeps(model, production.dependencies), qualityReview: { settings: () => ({ enabled: true, totalTimeoutMs: 1_000, firstOutputTimeoutMs: 1_000, idleTimeoutMs: 1_000 }) } }
    const promptReport = { ...report(), subject: 'video_prompts' as const }
    const input = productionInput('production.storyboard_to_video', 'Apply the selected advice.')
    input.history.unshift({ ...input.history[0]!, id: 'review_message', role: 'assistant', parts: [
      { type: 'document', protocol: 'storyboard', text: initial, landing: { kind: 'committed', documentId: document.id, fromVersion: 0, toVersion: 1 } },
      promptReport,
    ] })
    input.run = { ...input.run!, documentTarget: { docType: 'storyboard', baseVersion: 1 }, runIntent: {
      mode: 'revise', targetIds: ['sh_c3d4'], qualityReview: { messageId: 'review_message', reviewId: 'qr_test', findingIds: ['finding_1'] },
    } }
    const result = await new AgentResponder(deps).streamAssistantMessage(input, () => {})
    expect(result.parts.find(part => part.type === 'document')).toMatchObject({ text: initial })
    expect(result.parts.find(part => part.type === 'document')?.videoSync?.items).toHaveLength(1)
    expect(result.parts.some(part => part.type === 'quality_review')).toBe(false)
    expect(model.doStreamCalls).toHaveLength(1)
    expect(JSON.stringify(model.doStreamCalls[0]?.prompt)).toContain('Make the action clearer.')
    expect((await production.dependencies.storyDocumentsService.getDocument('account_1', document.id)).content).toBe(initial)
  })

  test('asset review repair uses current identity hashes and cannot plan images or widen targets', async () => {
    const production = await productionDependencies()
    const deps = await runtimeDeps(undefined, production.dependencies)
    const assets = await production.storyAssetsRepository.listAssets({ accountId: 'account_1', scope: { type: 'project', id: 'project_1' } })
    const target = assetReviewTargets(assets).find(target => target.id === 'char_lihua')!
    const assetReport = report()
    assetReport.subject = 'assets'
    assetReport.targets = [{ id: target.id, label: target.label, fingerprint: createHash('sha256').update(target.text).digest('hex') }]
    assetReport.findings[0]!.targetIds = [target.id]
    const input = productionInput('assets.curation', 'Repair advice')
    input.history.unshift({ ...input.history[0]!, id: 'review_message', role: 'assistant', parts: [assetReport] })
    input.run = { ...input.run!, runIntent: { mode: 'revise', targetIds: ['prop_beans'], qualityReview: { messageId: 'review_message', reviewId: assetReport.reviewId, findingIds: ['finding_1'] } } }
    const resolved = await resolveQualityReviewRepair(deps, input)
    expect(resolved.assetIntent).toMatchObject({ scope: 'selected', targetRefs: ['char_lihua'], planImages: false })
    expect(resolved.run?.runIntent).toMatchObject({ targetIds: ['char_lihua'] })
    assetReport.targets[0]!.fingerprint = '0'.repeat(64)
    await expect(resolveQualityReviewRepair(deps, input)).rejects.toMatchObject({ classification: { messageKey: 'chat_error_quality_review_stale' } })
  })
})

describe('knowledge integration across creative entry points', () => {
  const knowledgeFixture = () => {
    const targets: import('@mina/contracts/modules/knowledge').KnowledgeTaskFacts[] = [], bindings: import('../knowledge/knowledge-runtime.port').KnowledgeRunBindingInput[] = []
    const knowledgeRuntime: import('../knowledge/knowledge-runtime.port').KnowledgeRuntimePort = {
      async bindRun(input) { bindings.push(input); return input.credentialSource === 'user' ? { id: 'skip', decision: 'skipped', reason: 'user_credential_disabled' } : { id: 'binding', decision: 'enabled', releaseId: 'release', buildId: 'build', policyVersionId: 'policy' } },
      async assertUsable() {},
      async prepareBatch(input) { return input.facts.map(facts => ({ targetKey: facts.targetKey, stage: facts.stage, needs: [], baseKeys: [], avoid: [], unknownFacts: [], summary: '' })) },
      async resolveTarget(input) { targets.push(input.facts); return { id: 'fixed-snapshot', hash: 'fixed-hash', text: 'PRIVATE_REFERENCE_FOR_THIS_TARGET', tokenCount: 32, visibility: 'platform_restricted', degradedReason: null, constraints: [] } },
    }
    return { knowledgeRuntime, targets, bindings }
  }
  test('single-shot generation and protocol repair use one snapshot and the actual video model', async () => {
    const f = knowledgeFixture(), production = await productionDependencies(), replies = ['missing production protocol', 'duration: 6s\naspect: 9:16\nplan: t2v\n---\nA quiet room.']
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(replies.shift()!) })
    const result = await new AgentResponder({ ...await runtimeDeps(model, production.dependencies), knowledgeRuntime: f.knowledgeRuntime }).streamAssistantMessage(productionInput('production.single_shot', 'A quiet room.'), () => {})
    expect(result.status).toBe('sent'); expect(model.doStreamCalls).toHaveLength(2); expect(f.targets).toHaveLength(1)
    expect(f.targets[0]).toMatchObject({ stage: 'video_prompt', modelId: { value: 'dev-video', source: 'runtime_model_config' }, sourceText: 'A quiet room.' })
    expect(model.doStreamCalls.every(call => JSON.stringify(call.prompt).includes('PRIVATE_REFERENCE_FOR_THIS_TARGET'))).toBe(true)
  })
  test('retrieval follows the resolved run credential before the creative model call', async () => {
    const f = knowledgeFixture(), production = await productionDependencies()
    const replies = ['{"baseKeys":["performance"]}', 'duration: 6s\naspect: 9:16\nplan: t2v\n---\nA quiet room.']
    const inherited = new MockLanguageModelV3({ doStream: async () => generatedText(replies.shift()!) })
    const unusedDefault = new MockLanguageModelV3({ doStream: async () => { throw new Error('Must use the run binding.') } })
    const input = productionInput('production.single_shot', 'A quiet room.')
    input.run = { ...input.run!, credentialSource: 'user', credentialVersionId: 'pinned-user-key' }
    f.knowledgeRuntime.bindRun = async binding => { f.bindings.push(binding); return { id: 'binding', decision: 'enabled', releaseId: 'release', buildId: 'build', policyVersionId: 'policy' } }
    const resolve = f.knowledgeRuntime.resolveTarget
    let suppliedRun: { assistantRunId: string; accountId: string } | undefined
    f.knowledgeRuntime.resolveTarget = async request => {
      suppliedRun = request.runModel
      await request.runModel!.generate({ purpose: 'planning', requestKey: 'retrieval:planning', retrievalId: 'retrieval', system: 'Return planning JSON.', prompt: 'Task facts.', signal: request.signal! })
      return resolve(request)
    }
    const resolver = { async resolve() { return { credentialSource: 'user', credentialVersionId: 'pinned-user-key', modelFactory: new StaticModelFactory(inherited) } } } as unknown as AiChatModelBindingResolver
    const result = await new AgentResponder({ ...await runtimeDeps(unusedDefault, production.dependencies), knowledgeRuntime: f.knowledgeRuntime }, resolver).streamAssistantMessage(input, () => {})
    expect(result.status).toBe('sent')
    expect(suppliedRun).toMatchObject({ assistantRunId: input.run.id, accountId: input.accountId })
    expect(f.bindings[0]!.credentialSource).toBe('user')
    expect(unusedDefault.doStreamCalls).toHaveLength(0); expect(inherited.doStreamCalls).toHaveLength(2)
    expect(JSON.stringify(inherited.doStreamCalls[0]!.prompt)).toContain('Return planning JSON.')
    expect(JSON.stringify(inherited.doStreamCalls[1]!.prompt)).toContain('PRIVATE_REFERENCE_FOR_THIS_TARGET')
  })
  test('storyboard-to-video fixes each shot target and reuses its snapshot during parallel repairs', async () => {
    const f = knowledgeFixture(), production = await productionDependencies(), bodies = ['李华@char_lihua 在窗边。\n李华：“请坐。”', '李华@char_lihua 走到桌边。\n李华：“不要放弃。”']
    const content = `#shot 1 [sh_a1b2]\nduration: 5s\n---\n${bodies[0]}\n\n#shot 2 [sh_c3d4]\nduration: 5s\n---\n${bodies[1]}`
    await production.dependencies.storyDocumentsService.createDocument('account_1','user_1',{ content,docType:'storyboard',format:'storyboard',scope:{id:'project_1',type:'project'},title:'Storyboard' })
    const counts = new Map<number,number>(), model = new MockLanguageModelV3({ doStream: async ({ prompt }) => {
      const text = prompt.map(message => typeof message.content === 'string' ? message.content : message.content.map(part => 'text' in part ? part.text : '').join('\n')).join('\n'), shot = Number([...text.matchAll(/"shotIndex":(\d+)/g)].at(-1)?.[1] ?? 1)
      const attempts = (counts.get(shot) ?? 0)+1; counts.set(shot,attempts)
      return generatedText(`duration: 5s\n---\n${attempts === 1 ? '' : bodies[shot-1]}`)
    } })
    const input = productionInput('production.storyboard_to_video','把当前分镜表编译成视频节点。'); input.run = { ...input.run!,documentTarget:{docType:'storyboard',baseVersion:1} }
    const result = await new AgentResponder({ ...await runtimeDeps(model,production.dependencies),knowledgeRuntime:f.knowledgeRuntime }).streamAssistantMessage(input,() => {})
    expect(result.status).toBe('sent'); expect(model.doStreamCalls).toHaveLength(4); expect(f.targets).toHaveLength(2)
    expect(f.targets.map(target => target.targetKey).sort()).toEqual(['shot:sh_a1b2','shot:sh_c3d4']); expect(f.targets.every(target => target.durationSeconds.value === 5 && target.modelId.value === 'dev-video')).toBe(true)
    expect(f.targets.every(target => target.assetBindings.some(asset => asset.assetId === 'asset_lihua'))).toBe(true)
    expect(model.doStreamCalls.every(call => JSON.stringify(call.prompt).includes('PRIVATE_REFERENCE_FOR_THIS_TARGET'))).toBe(true)
  })
  test('storyboard uses a stable source target before any shot identity exists', async () => {
    const f = knowledgeFixture(), storyboard = '#shot 1\nduration: 3s\n---\n李华开场 @char_lihua', model = new MockLanguageModelV3({ doStream: generatedText(storyboard) })
    const result = await new AgentResponder({ ...await runtimeDeps(model), knowledgeRuntime: f.knowledgeRuntime }).streamAssistantMessage(assistantInput('writing.storyboard'), () => {})
    expect(result.parts[0]).toMatchObject({ type: 'document', text: expect.stringContaining('李华开场 @char_lihua') }); expect(f.targets).toHaveLength(1); expect(f.targets[0]!.stage).toBe('storyboard'); expect(f.targets[0]!.targetKey).toStartWith('scene:')
    expect(JSON.stringify(model.doStreamCalls[0]!.prompt)).toContain('PRIVATE_REFERENCE_FOR_THIS_TARGET')
  })
  test('asset identities are extracted unchanged; only each image prompt receives image-stage knowledge', async () => {
    const f = knowledgeFixture(), production = await productionDependencies()
    await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', { content: '阿莲染着短发，穿着宽松外套。', docType: 'episode_script', format: 'screenplay', scope: { type: 'project', id: 'project_1' }, title: '第一集' })
    const replies = [JSON.stringify({ newEntities: [{ assetType: 'character', name: '阿莲', description: '短发宽松外套' }], mentions: [], updates: [], unresolved: [] }), JSON.stringify({ prompt: '短发宽松外套', variants: [{ key: 'identity_anchor', prompt: '正侧背三视图，短发宽松外套', title: '三视图' }] })]
    const model = new MockLanguageModelV3({ doStream: async () => generatedText(replies.shift()!) }), input = productionInput('assets.extract', '抽取资产并规划图片。'); input.run = { ...input.run!, runIntent: { mode: 'extract_episode_assets' } }
    const result = await new AgentResponder({ ...await runtimeDeps(model, production.dependencies), knowledgeRuntime: f.knowledgeRuntime }).streamAssistantMessage(input, () => {})
    expect(result.parts.some(part => part.type === 'asset_changes')).toBe(true); expect(f.targets).toHaveLength(1); expect(f.targets[0]!.stage).toBe('image_prompt'); expect(f.targets[0]!.modelId.value).toBe(devProfile().imageDefaults.model)
    expect(JSON.stringify(model.doStreamCalls[0]!.prompt)).not.toContain('PRIVATE_REFERENCE_FOR_THIS_TARGET'); expect(JSON.stringify(model.doStreamCalls[1]!.prompt)).toContain('PRIVATE_REFERENCE_FOR_THIS_TARGET')
  })
  test('node revision retrieves against the actual snapshot and leaves unapplied input untouched', async () => {
    const f = knowledgeFixture(), production = await productionDependencies(), model = new MockLanguageModelV3({ doStream: generatedText('<reply>请检查提案。</reply><proposal>' + JSON.stringify({ summary: '优化动作', changes: [{ id: 'prompt', field: 'prompt', after: 'A clearer action.', reason: 'Clarify motion.' }] }) + '</proposal>') })
    const input = productionInput('production.node_form_revise', '优化动作'); input.run = { ...input.run!, formTarget: { baseHash: 'nfs_old', kind: 'video_generation', mediaSlots: [], model: 'dev-video', provider: 'dev', params: { durationSeconds: 5, resolution: '720p' }, prompt: 'Original action.', workflowId: 'workflow_1' } }
    const before = JSON.stringify(input.run.formTarget), result = await new AgentResponder({ ...await runtimeDeps(model, production.dependencies), knowledgeRuntime: f.knowledgeRuntime }).streamAssistantMessage(input, () => {})
    expect(result.parts.find(part => part.type === 'node_form_proposal')).toMatchObject({ baseHash: 'nfs_old' }); expect(JSON.stringify(input.run.formTarget)).toBe(before); expect(f.targets).toHaveLength(1); expect(f.targets[0]!.modelId.value).toBe('dev-video'); expect(f.targets[0]!.allowedFields.value).toContain('prompt')
  })
  test('personal credential provenance skips knowledge without changing the generation path', async () => {
    const f = knowledgeFixture(), model = new MockLanguageModelV3({ doStream: generatedText('#shot 1\nduration: 3s\n---\n李华开场 @char_lihua') }), input = assistantInput('writing.storyboard'); input.run!.credentialSource = 'user'
    await new AgentResponder({ ...await runtimeDeps(model), knowledgeRuntime: f.knowledgeRuntime }).streamAssistantMessage(input, () => {})
    expect(f.bindings[0]!.credentialSource).toBe('user'); expect(f.targets).toHaveLength(0); expect(JSON.stringify(model.doStreamCalls)).not.toContain('PRIVATE_REFERENCE_FOR_THIS_TARGET')
  })
})

test('undeclared extraction subject aliases are repaired before any asset write and never compile a self-loop', async () => {
  const production = await productionDependencies()
  await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
    content: '陈尘测试独自站在监控室里。', docType: 'episode_script', format: 'screenplay',
    scope: { type: 'project', id: 'project_1' }, title: '本集剧本',
  })
  const initialAssets = await production.storyAssetsRepository.listAssets({ accountId: 'account_1', scope: { type: 'project', id: 'project_1' } })
  const entity = { tempRef: 'new_char_chendust', assetType: 'character', aliases: [], name: '陈尘测试', description: '身份描述自由表达',
    baseProductionContext: { population: { mode: 'subjects', subjects: [{ assetRef: 'char_pending-chendust' }] } } }
  let extractionCalls = 0
  const responses = [JSON.stringify({ newEntities: [entity] }), JSON.stringify({ newEntities: [{ ...entity,
    baseProductionContext: { population: { mode: 'subjects', subjects: [{ assetRef: entity.tempRef }] } } }] }),
    JSON.stringify({ prompt: '陈尘测试的形象图', variants: [] })]
  const model = new MockLanguageModelV3({ doStream: async () => {
    if (extractionCalls < 2) {
      const assets = await production.storyAssetsRepository.listAssets({ accountId: 'account_1', scope: { type: 'project', id: 'project_1' } })
      expect(assets).toEqual(initialAssets)
    }
    extractionCalls += 1
    return generatedText(responses.shift()!)
  } })
  const responder = new AgentResponder(await runtimeDeps(model, production.dependencies))
  const input = productionInput('assets.extract', '提取人物资产并规划参考图')
  input.run = { ...input.run!, runIntent: { mode: 'extract_episode_assets' } }
  await responder.streamAssistantMessage(input, () => undefined)
  expect(model.doStreamCalls).toHaveLength(3)
  expect(JSON.stringify(model.doStreamCalls[1]!.prompt)).toContain('EXACT newEntities.tempRef')
  const plan = production.agentPlansRepository.plansForTest[0]!
  expect(plan.status).toBe('planned')
  expect(plan.planGraph!.items.every(item => item.edges.every(edge => edge.fromNodeKey !== edge.toNodeKey))).toBe(true)
  const saved = (await production.storyAssetsRepository.listAssets({ accountId: 'account_1', scope: { type: 'project', id: 'project_1' } })).find(asset => asset.name === entity.name)!
  expect(saved.variants[0]!.productionContext?.population?.subjects?.[0]?.assetRef).toBe(saved.refKey)
})

test('compact facts repair only the rejected identity before writes and compile spatial scenes without character edges', async () => {
  const production = await productionDependencies()
  await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
    content: '小宁站在图书馆里，穿着蓝色外套。', docType: 'episode_script', format: 'screenplay',
    scope: { type: 'project', id: 'project_1' }, title: '本集剧本',
  })
  const inventory = () => production.storyAssetsRepository.listAssets({ accountId: 'account_1', scope: { type: 'project', id: 'project_1' } })
  const before = await inventory()
  const hero = { ref: 'ning', assetType: 'character', name: '小宁', description: '蓝色外套的年轻人',
    states: [{ key: 'present', title: '日常', description: '蓝色外套' }] }
  const room = { ref: 'library', assetType: 'scene', name: '图书馆', description: '木质书架和阅读桌',
    states: [{ key: 'base', title: '白天', description: '窗边自然光', population: { mode: 'subjects', subjects: [{ assetRef: 'ning', stateKey: 'missing' }] } }] }
  const replies = [JSON.stringify({ assets: [hero, room] }), JSON.stringify({ assets: [{ ...room,
    states: [{ ...room.states[0], population: { mode: 'subjects', subjects: [{ assetRef: 'ning', stateKey: 'base' }] } }],
  }] })]
  let calls = 0
  const model = new MockLanguageModelV3({ doStream: async () => {
    if (calls++ < 2) expect(await inventory()).toEqual(before)
    return generatedText(replies.shift() ?? JSON.stringify({ prompt: '按指定的身份或空间要求绘制一张参考图。' }))
  } })
  const input = productionInput('assets.extract', '提取本集资产')
  input.run = { ...input.run!, runIntent: { mode: 'extract_episode_assets' } }
  await new AgentResponder(await runtimeDeps(model, production.dependencies)).streamAssistantMessage(input, () => {})
  expect(model.doStreamCalls).toHaveLength(4)
  const repair = JSON.stringify(model.doStreamCalls[1]!.prompt)
  expect(repair).toContain('repairOnly')
  expect(repair).toContain('Accepted assets are immutable')
  const assets = await inventory()
  const savedHero = assets.find(asset => asset.name === hero.name)!
  const savedRoom = assets.find(asset => asset.name === room.name)!
  expect(savedHero.variants).toHaveLength(1)
  expect(savedHero.variants[0]!.stateKey).toBe('base')
  expect(savedRoom.variants[0]!.productionContext?.population?.subjects?.[0]?.assetRef).toBe(savedHero.refKey)
  const plan = production.agentPlansRepository.plansForTest[0]!
  expect(plan.status).toBe('planned')
  expect(plan.planGraph!.items).toHaveLength(2)
  expect(plan.planGraph!.items.every(item => item.edges.length === 0)).toBe(true)
})

test('exhausted local asset repair still saves and plans independent successful facts', async () => {
  const production = await productionDependencies()
  await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
    content: '许晴握着银色钥匙，人物造型待确认。', docType: 'episode_script', format: 'screenplay',
    scope: { type: 'project', id: 'project_1' }, title: '本集剧本',
  })
  const invalid = { ref: 'qing', assetType: 'character', name: '许晴', description: '年轻人',
    states: [{ key: 'base', title: '默认', description: '日常外观' }, { key: 'wet', title: '湿衣', description: '湿外套', inheritsFrom: 'missing' }] }
  const valid = { ref: 'key', assetType: 'prop', name: '银色钥匙', description: '一把银色钥匙',
    states: [{ key: 'base', title: '默认', description: '银色金属' }] }
  let calls = 0
  const model = new MockLanguageModelV3({ doStream: async () => generatedText(JSON.stringify(
    calls++ === 0 ? { assets: [valid, invalid] }
      : calls <= 3 ? { assets: [invalid] } : { prompt: '银色金属钥匙的清晰参考图' },
  )) })
  const input = productionInput('assets.extract', '提取本集资产')
  input.run = { ...input.run!, runIntent: { mode: 'extract_episode_assets' } }
  const result = await new AgentResponder(await runtimeDeps(model, production.dependencies)).streamAssistantMessage(input, () => {})
  const assets = await production.storyAssetsRepository.listAssets({ accountId: 'account_1', scope: { type: 'project', id: 'project_1' } })
  expect(calls).toBe(4)
  expect(assets.some(asset => asset.name === valid.name)).toBe(true)
  expect(assets.some(asset => asset.name === invalid.name)).toBe(false)
  expect(production.agentPlansRepository.plansForTest[0]!.planGraph!.items).toHaveLength(1)
  expect(JSON.stringify(result.parts)).toContain('missing')
})

test('scene states plan pure-space images from their own lineage, and a character main reference is a frame-decided sheet', async () => {
  const production = await productionDependencies()
  await production.dependencies.storyDocumentsService.createDocument('account_1', 'user_1', {
    content: '课前教室空无一人。上课时学生坐满教室，小明穿校服坐在第三排。', docType: 'episode_script', format: 'screenplay',
    scope: { type: 'project', id: 'project_1' }, title: '本集剧本',
  })
  const presence = { mode: 'subjects', description: '学生坐满教室', subjects: [{ assetRef: 'ming', stateKey: 'uniform', placement: '第三排' }] }
  const facts = { assets: [
    { ref: 'ming', assetType: 'character', name: '小明', description: '短发学生', states: [{ key: 'uniform', title: '高中校服', description: '白蓝校服' }] },
    { ref: 'room', assetType: 'scene', name: '教室', description: '四列课桌和黑板', states: [
      { key: 'base', title: '课前无人', description: '空教室', population: { mode: 'empty' }, excerpt: '课前教室空无一人。' },
      // An older prompt's imagePopulation is ignored: the scene image never composes the named student.
      { key: 'class', title: '上课', description: '学生坐满教室', population: presence, imagePopulation: presence,
        excerpt: '上课时学生坐满教室，小明穿校服坐在第三排。', inheritsFrom: 'base' },
    ] },
  ] }
  let calls = 0
  const model = new MockLanguageModelV3({ doStream: async () => generatedText(calls++ === 0 ? JSON.stringify(facts) : JSON.stringify({ prompt: '按指定状态绘制参考图。' })) })
  const input = productionInput('assets.extract', '提取本集资产并规划参考图')
  input.run = { ...input.run!, runIntent: { mode: 'extract_episode_assets' } }
  await new AgentResponder(await runtimeDeps(model, production.dependencies)).streamAssistantMessage(input, () => {})
  const assets = await production.storyAssetsRepository.listAssets({ accountId: 'account_1', scope: { type: 'project', id: 'project_1' } })
  const room = assets.find(asset => asset.name === '教室')!
  const hero = assets.find(asset => asset.name === '小明')!
  expect(room.variants).toHaveLength(2)
  const populated = room.variants.find(variant => variant.stateKey === 'class')!
  expect(populated.productionContext?.population?.subjects).toEqual([expect.objectContaining({ assetRef: hero.refKey, stateKey: 'base' })])
  expect(populated.productionContext?.references).toEqual([expect.objectContaining({ renderKey: 'space_anchor' })])
  expect(populated.productionContext?.references?.[0]).not.toHaveProperty('kind')
  expect(populated.productionContext?.references?.[0]).not.toHaveProperty('population')
  const plan = production.agentPlansRepository.plansForTest[0]!
  expect(plan.status).toBe('planned')
  expect(plan.planGraph!.items).toHaveLength(3)
  const nodes = plan.planGraph!.items.flatMap(item => item.nodes)
  const roomBase = nodes.find(node => node.nodeType === 'image_generation' && node.assetBinding?.variantId === room.variants.find(variant => variant.isDefault)!.id)!
  const classNode = nodes.find(node => node.nodeType === 'image_generation' && node.assetBinding?.variantId === populated.id)!
  expect(classNode.mediaSlots.map(slot => slot.source)).toEqual([{ type: 'plan_node_output', nodeKey: roomBase.key }])
  expect(plan.planGraph!.items.flatMap(item => item.edges)).toHaveLength(1)
  const heroNode = nodes.find(node => node.nodeType === 'image_generation' && node.assetBinding?.storyAssetId === hero.id)!
  expect(heroNode.prompt).toContain('脸部特写')
  if (heroNode.nodeType !== 'image_generation') throw new Error('Expected image node')
  expect(heroNode.assetBinding?.profile?.tags).toContain('full_body_with_face')
  // Only the character's prompt call is told the sheet layout.
  expect(model.doStreamCalls.filter(call => JSON.stringify(call.prompt).includes('Main reference layout'))).toHaveLength(1)
  expect(model.doStreamCalls).toHaveLength(4)
})

test('an upload can lend clothing without becoming a base or entering every planned picture', async () => {
  const production = await productionDependencies()
  const facts = { assets: [
    { ref: 'lin', assetType: 'character', name: '阿林', description: '青年', states: [{ key: 'base', title: '日常', pictureRefs: ['upload_1'], description: '蓝色上衣' }] },
    { ref: 'book', assetType: 'prop', name: '笔记本', description: '纸质', states: [{ key: 'base', title: '日常', pictureRefs: [], description: '牛皮纸封面' }] },
  ] }
  let calls = 0
  const model = new MockLanguageModelV3({ doStream: async ({ prompt }) => {
    if (calls++ === 0) return generatedText(JSON.stringify(facts))
    return generatedText(JSON.stringify(JSON.stringify(prompt).includes('Asset type: character')
      ? { prompt: '图1仅参考上衣的配色，人物正面全身', imageInputs: [{ ref: 'upload_1', role: 'reference', note: '上衣配色' }] }
      : { prompt: '牛皮纸封面的笔记本', imageInputs: [] }))
  } })
  const deps = await runtimeDeps(model, production.dependencies)
  deps.attachmentReader = new ChatAttachmentReader({ readBody: async () => new TextEncoder().encode('image-bytes') })
  const text = '建立阿林和笔记本，附件只参考上衣配色'
  await production.mediaRepository.create(buildReadyMediaObject({ accountId: 'account_1', id: 'media_shirt', kind: 'image', mimeType: 'image/png', purpose: 'chat_attachment' }))
  const input = productionInput('assets.extract', text, [{ type: 'text', text }, { type: 'image', mediaObjectId: 'media_shirt' }])
  await new AgentResponder(deps).streamAssistantMessage(input, () => {})
  const plan = production.agentPlansRepository.plansForTest[0]!
  expect(plan.status).toBe('planned')
  const nodes = plan.planGraph!.items.flatMap(item => item.nodes)
  expect(nodes).toHaveLength(2)
  const propPrompt = model.doStreamCalls.find(call => JSON.stringify(call.prompt).includes('Asset type: prop'))
  expect(propPrompt).toBeDefined()
  expect(JSON.stringify(propPrompt!.prompt)).not.toContain('"type":"image"')
  expect(nodes.find(n => n.prompt.includes('上衣'))?.mediaSlots).toMatchObject([
    { role: 'reference', required: true, source: { type: 'media_object', mediaObjectId: 'media_shirt' } },
  ])
  expect(nodes.find(n => n.prompt.includes('笔记本'))?.mediaSlots).toEqual([])
})
