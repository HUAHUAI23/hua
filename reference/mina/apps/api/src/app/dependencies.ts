import { AGENT_REF_NAMESPACE } from '@mina/contracts/modules/agent-kernel'
import { MediaViewingService } from '../modules/media-viewing/media-viewing.service'
import { DrizzleViewingRepository } from '../modules/media-viewing/viewing.repository'
import { EditingService } from '../modules/production-editing/editing.service'
import { MediaPreviewService } from '../modules/media-preview/media-preview.service'
import { EditingRepository } from '../modules/production-editing/editing.repository'
import { MembershipImportService } from '../modules/growth/membership-import.service'
import { DrizzleMembershipImportRepository } from '../modules/growth/membership-import.drizzle-repository'
import { VoucherService } from '../modules/growth/voucher.service'
import { DrizzleVoucherRepository } from '../modules/growth/voucher.repository'
import { StoryAssetImageSyncStore } from '../modules/story-assets/story-asset-image-sync.store'
import { StoryAssetImageSyncService } from '../modules/story-assets/story-asset-image-sync.service'
import { GrowthAnalyticsService } from '../modules/growth/growth-analytics.service'
import { DrizzleGrowthAnalyticsRepository } from '../modules/growth/growth-analytics.drizzle-repository'
import { UserActivityService } from '../modules/user-activity/user-activity.service'
import { DrizzleUserActivityRepository } from '../modules/user-activity/user-activity.drizzle-repository'
import { MoguReferralService } from '../modules/ai-upstreams/mogu-referral.service'
import { DrizzleMoguReferralRepository } from '../modules/ai-upstreams/mogu-referral.drizzle-repository'
import { AccountGenerationDefaultsService } from '../modules/system-settings/account-generation-defaults.service'
import { KnowledgeLabService } from '../modules/knowledge/knowledge-lab.service'
import { defaultQualityReviewSettings, isMediaSystemProvider } from '@mina/contracts/modules/admin'
import { KnowledgeRuntimeService } from '../modules/knowledge/knowledge-runtime.service'
import { DrizzleKnowledgeRuntimeRepository } from '../modules/knowledge/repositories/drizzle-knowledge-runtime.repository'
import { DrizzleKnowledgeLabRepository } from '../modules/knowledge/repositories/drizzle-knowledge-lab.repository'
import { EvaluateKnowledge } from '../modules/knowledge/workers/evaluate-knowledge'
import { KnowledgePublicationService } from '../modules/knowledge/knowledge-publication.service'
import { DrizzleKnowledgePublicationRepository } from '../modules/knowledge/repositories/drizzle-knowledge-publication.repository'
import { DrizzleKnowledgeIndexRepository } from '../modules/knowledge/repositories/drizzle-knowledge-index.repository'
import { BuildKnowledgeIndex } from '../modules/knowledge/workers/build-knowledge-index'
import { KnowledgeModelProfilesService } from '../modules/knowledge/knowledge-model-profiles.service'
import { KnowledgeIngestionService } from '../modules/knowledge/knowledge-ingestion.service'
import { KnowledgeExtractionService } from '../modules/knowledge/knowledge-extraction.service'
import { KnowledgeUsageService } from '../modules/knowledge/knowledge-usage.service'
import { DrizzleKnowledgeUsageRepository } from '../modules/knowledge/repositories/drizzle-knowledge-usage.repository'
import { DrizzleKnowledgeExtractionRepository } from '../modules/knowledge/repositories/drizzle-knowledge-extraction.repository'
import { DrizzleKnowledgeCandidatesRepository } from '../modules/knowledge/repositories/drizzle-knowledge-candidates.repository'
import { ExtractKnowledgeSource } from '../modules/knowledge/workers/extract-knowledge-source'
import { DrizzleKnowledgeIngestionRepository } from '../modules/knowledge/repositories/drizzle-knowledge-ingestion.repository'
import { DrizzleKnowledgeJobsRepository } from '../modules/knowledge/repositories/drizzle-knowledge-jobs.repository'
import { DrizzleKnowledgePlatformCallsRepository } from '../modules/knowledge/repositories/drizzle-knowledge-platform-calls.repository'
import { PlatformKnowledgeModel } from '../modules/knowledge/providers/platform-knowledge-model'
import { KnowledgeWorker } from '../modules/knowledge/workers/knowledge-worker'
import { InitialKnowledgeIndexer } from '../modules/knowledge/repositories/initial-knowledge.repository'
import { IngestKnowledgeSource } from '../modules/knowledge/workers/ingest-knowledge-source'
import { DrizzleKnowledgeModelProfilesRepository } from '../modules/knowledge/repositories/drizzle-knowledge-model-profiles.repository'
import { KnowledgeGraphService } from '../modules/knowledge/knowledge-graph.service'
import { DrizzleKnowledgeGraphRepository } from '../modules/knowledge/repositories/drizzle-knowledge-graph.repository'
import { disabledKnowledgeRuntime } from '../modules/knowledge/disabled-knowledge-runtime'
import { KnowledgeAdminService } from '../modules/knowledge/knowledge-admin.service'
import { DrizzleKnowledgeContentRepository } from '../modules/knowledge/repositories/drizzle-knowledge-content.repository'
import { PlatformKnowledgeDocumentStore } from '../modules/knowledge/providers/platform-knowledge-document-store'
import { StudioOperationsService } from '../modules/series/studio-operations.service'
import { StudioWorkbenchService } from '../modules/series/studio-workbench.service'
import { environmentChannels, systemSettingsDefaults } from './system-settings-defaults'
import { ChannelHealth } from '../modules/ai-routing/channel-health'
import { PlatformChannelDirectory } from '../modules/ai-routing/platform-channel-directory'
import { platformServes } from '../modules/ai-routing/llm-pool'
import { DrizzlePlatformChannelsRepository } from '../modules/ai-routing/platform-channels.drizzle-repository'
import { PlatformChannelsService, PlatformChannelStatusRecorder } from '../modules/ai-routing/platform-channels.service'
import { FetchChannelTransport } from '../modules/ai-routing/platform-transport'
import { InMemoryRouteTelemetry, RedisRouteTelemetry, type RouteTelemetry } from '../modules/ai-routing/route-telemetry'
import type { RoutingRuntime } from '../modules/ai-routing/routing-runtime'
import { DrizzleModelCapabilityStore, ModelCapabilityRegistry } from '../modules/ai-routing/model-capabilities'
import { WeightedRotation } from '../modules/ai-routing/weighted-rotation'
import { ChannelSelector } from '../modules/tasks/routing/channel-selector'
import { RealPersonAvailabilityService } from '../modules/media-review/availability.service'
import { DrizzleLanguageModelsRepository } from '../modules/language-models/language-models.drizzle-repository'
import { LanguageModelsService } from '../modules/language-models/language-models.service'
import { PlatformLanguageModelsService } from '../modules/language-models/platform-language-models.service'
import { MediaReviewBindingsService } from '../modules/media-review/bindings.service'
import { AiConnectionsForReview } from '../modules/media-review/connections'
import { MoguReviewDriver } from '../modules/media-review/drivers/mogu/driver'
import { VolcengineReviewDriver } from '../modules/media-review/drivers/volcengine/driver'
import { DrizzleMediaReviewRepository } from '../modules/media-review/media-review.drizzle-repository'
import { ReviewDriverRegistry } from '../modules/media-review/review-driver'
import { MediaReviewEngine } from '../modules/media-review/review-engine'
import { MediaReviewTaskPort } from '../modules/media-review/task-media-review'
import { CallerRegistry } from '../modules/tasks/api-formats/caller-registry'
import { registerModelCallers } from '../modules/tasks/api-formats/register-callers'
import { defaultModelExecutionLimits } from '../lib/ai/call-policy'
import { SystemSettingsService } from '../modules/system-settings/system-settings.service'
import { DrizzleModelProviderQueue } from '../lib/ai/drizzle-provider-queue'
import { RuntimeTuningService } from '../modules/system-settings/runtime-tuning.service'
import { GROWTH_SETTING_KEYS, GrowthSettingsService } from '../modules/growth/growth-settings.service'
import { DrizzleQuotaRepository } from '../modules/growth/quota.drizzle-repository'
import { QuotaService } from '../modules/growth/quota.service'
import { DrizzleInvitesRepository } from '../modules/growth/invites.repository'
import { InvitesService } from '../modules/growth/invites.service'
import { MembershipService } from '../modules/growth/membership.service'
import { MembershipCommerceService, MEMBERSHIP_ORDER_SUBJECT } from '../modules/growth/membership-commerce.service'
import { CREDIT_TOP_UP_SETTING_KEY, CREDIT_TOP_UP_SUBJECT, CreditTopUpService } from '../modules/billing/credit-top-up.service'
import { MARKET_POLICY_KEY, createMarketSettings } from '../modules/market/market-settings'
import { COMMUNITY_SETTING_KEY, CommunityService, createCommunitySettings } from '../modules/community/community.service'
import { communityMedia } from './community-composition'
import { createProductHelp, type ProductHelpModule } from './product-help-composition'
import { WORKSPACE_PROMOTIONS_SETTING_KEY, WorkspacePromotionsService, createWorkspacePromotionsSettings } from '../modules/workspace-promotions/workspace-promotions.service'
import { workspacePromotionMedia } from './workspace-promotions-composition'
import type { MarketKind } from '@mina/contracts/modules/market'
import type { MarketPackSource } from '../modules/market/ports'
import { createFreeChatCore, type FreeChatModule } from './free-chat-composition'
import { executionRollout, watchRollout } from './agent-execution-rollout'
import { createAgentCore, type AgentModule } from './agent-composition'
import { DrizzleMediaCompositionsRepository } from '../modules/media-compose/media-compositions.repository'
import { MediaCompositionsService } from '../modules/media-compose/media-compositions.service'
import { ScriptPackSource, StudioPackSource, coverMedia, createMarketBridge, createMarketModule, membershipReader, riskReader, trialSessions, type MarketModule } from './market-composition'
import { AlipayGateway } from '../modules/payments/gateways/alipay/alipay-gateway'
import { WechatPayGateway } from '../modules/payments/gateways/wechat/wechat-gateway'
import { PaymentGatewayRegistry } from '../modules/payments/payment-gateway'
import { PaymentMethodsService } from '../modules/payments/payment-methods.service'
import { PaymentSubjectRegistry } from '../modules/payments/payment-subjects'
import { PaymentsRepository } from '../modules/payments/payments.repository'
import { PaymentsService } from '../modules/payments/payments.service'
import { ModelProviderQueue } from '../lib/ai/provider-queue'
import { DrizzleSystemSettingsRepository } from '../modules/system-settings/system-settings.drizzle-repository'
import { AuthPolicyService } from '../modules/security/auth-policy.service'
import { DrizzleAuthPolicyRepository } from '../modules/security/auth-policy.drizzle-repository'
import { AltchaCaptchaService } from '../modules/accounts/sms/altcha-captcha'
import { DrizzleSmsRepository } from '../modules/accounts/sms/sms.drizzle-repository'
import { SmsService } from '../modules/accounts/sms/sms.service'
import { AuthRateLimiter } from '../modules/accounts/sms/auth-rate-limiter'
import { AliyunSmsSender, AliyunSmsCaptchaVerifier } from '../modules/accounts/sms/aliyun-sms'
import { createDbClient } from '../db/client'
import { apiEnv } from '../config/env'
import { scratchSpaceFrom } from '../lib/process/scratch'
import { createObjectStorage } from '../lib/storage/create-object-storage'
import { AesGcmSecretBox,parseSecretKeyring,type SecretBox } from '../lib/crypto/secret-box'
import type { ObjectStorage } from '../lib/storage/object-storage'
import { appLogger } from '../lib/logger/logger'
import { AccountManagementService } from '../modules/accounts/account-management.service'
import { DrizzleAccountsRepository } from '../modules/accounts/accounts.drizzle-repository'
import { AccountsService } from '../modules/accounts/accounts.service'
import { DrizzleAdminStorageRepository } from '../modules/admin/admin-storage.drizzle-repository'
import { DrizzleStorageRepository } from '../modules/storage/storage.drizzle-repository'
import { StorageLifecycleService } from '../modules/storage/storage-lifecycle.service'
import { RuntimeRetentionService } from '../modules/storage/runtime-retention.service'
import { createDrizzleStorageEntitlementReader, PLATFORM_STORAGE_QUOTA_BYTES } from '../modules/storage/storage-entitlement'
import { DrizzleStorageOverageStore } from '../modules/storage/storage-overage'
import { DrizzleAdminTasksRepository } from '../modules/admin/admin-tasks.drizzle-repository'
import { AdminTasksService } from '../modules/admin/admin-tasks.service'
import { DrizzleAdminUsersRepository } from '../modules/admin/admin-users.drizzle-repository'
import { AdminUsersService } from '../modules/admin/admin-users.service'
import { DrizzleAssetLibraryRepository } from '../modules/assets/asset-library.drizzle-repository'
import { AssetLibraryService } from '../modules/assets/asset-library.service'
import { DrizzleBillingRepository } from '../modules/billing/billing.drizzle-repository'
import { BillingService } from '../modules/billing/billing.service'
import { DrizzleGenerationProfilesRepository } from '../modules/agent/repositories/drizzle-generation-profiles.repository'
import { DrizzleAgentPlansRepository } from '../modules/agent/repositories/drizzle-agent-plans.repository'
import { DrizzleAgentLlmCallsRepository } from '../modules/agent/repositories/drizzle-llm-calls.repository'
import { DrizzlePromptModulesRepository } from '../modules/agent/repositories/drizzle-prompt-modules.repository'
import { DrizzleAgentContextSettingsRepository } from '../modules/agent/repositories/drizzle-context-settings.repository'
import { AgentChainsService } from '../modules/agent/services/agent-chains.service'
import { AgentContextSettingsService } from '../modules/agent/services/context-settings.service'
import { recoverAssetPlan } from '../modules/agent/services/asset-plan-recovery'
import { HttpError } from '../lib/http/http-error'
import { AgentPlansService } from '../modules/agent/services/agent-plans.service'
import { CompilePreflightService } from '../modules/agent/services/compile-preflight.service'
import { AgentResponder } from '../modules/agent/agent-responder'
import { LlmTraceService } from '../modules/agent/services/llm-trace.service'
import { verifyModelDelegation } from './agent-adapters/model-delegation'
import { DrizzleObjectiveModelBudget } from '../modules/agent-kernel/objective-model-budget'
import { GenerationProfileService } from '../modules/agent/services/generation-profile.service'
import { PromptModulesService } from '../modules/agent/services/prompt-modules.service'
import { DrizzlePlatformPacksRepository } from '../modules/admin/platform-packs.drizzle-repository'
import { PlatformPacksService } from '../modules/admin/platform-packs.service'
import { StyleProfileService } from '../modules/agent/services/style-profile.service'
import { DrizzleStyleProfilesRepository } from '../modules/agent/repositories/drizzle-style-profiles.repository'
import { StyleLibraryService } from '../modules/style-library/style-library.service'
import { DrizzleStyleLibraryRepository } from '../modules/style-library/drizzle-style-library.repository'
import { DrizzleCollaborationRepository } from '../modules/collaboration/collaboration.drizzle-repository'
import { CollaborationAccessAuthorizer,type AccessAuthorizer } from '../modules/collaboration/access-authorizer'
import { CollaborationService } from '../modules/collaboration/collaboration.service'
import { CollaborationResourceAccess } from '../modules/collaboration/resource-access'
import { BusCollaborationAccessChangePublisher } from '../modules/collaboration/collaboration-access-event-publisher'
import { DrizzleChatRepository } from '../modules/chat/chat.drizzle-repository'
import { ChatAttachmentReader } from '../modules/chat/chat-attachment-reader'
import { ModelPreferencesService } from '../modules/language-models/model-preferences.service'
import { DrizzleModelPreferencesRepository } from '../modules/language-models/model-preferences.repository'
import type { LanguageModelMediaProbe } from '../modules/language-models/language-models.routes'
import { AiChatModelBindingResolver,OpenAiCompatibleChatModelFactory } from '../modules/chat/ai-chat-provider'
import { InMemoryChatEventBus, type ChatEventBus } from '../modules/chat/chat-event-bus'
import { RedisChatLiveStreamStore } from '../modules/chat/chat-live-stream-store'
import { BridgedEventBus } from '../lib/realtime/bridged-event-bus'
import { RedisRealtimeBridge } from '../lib/realtime/realtime-bridge'
import { ChatService } from '../modules/chat/chat.service'
import { DrizzleMediaObjectRepository } from '../modules/media/media-object.drizzle-repository'
import { DrizzleAttachmentTextRepository } from '../modules/media/attachment-text.drizzle-repository'
import { MediaObjectService } from '../modules/media/media-object.service'
import { FetchRemoteMediaFetcher } from '../modules/media/remote-media-fetcher'
import { DrizzlePricingRepository } from '../modules/pricing/pricing.drizzle-repository'
import { PricingService } from '../modules/pricing/pricing.service'
import { DrizzleProjectRepository } from '../modules/projects/projects.drizzle-repository'
import { DrizzleProductionLifecycleRepository } from '../modules/projects/production-lifecycle.drizzle-repository'
import { ProjectsService } from '../modules/projects/projects.service'
import { OperationGuard } from '../modules/security/operation-guard'
import { AiCredentialsService } from '../modules/ai-credentials/ai-credentials.service'
import { DrizzleAiCredentialsRepository } from '../modules/ai-credentials/ai-credentials.drizzle-repository'
import { AccountAiCredentialResolver,SystemOnlyAiCredentialResolver } from '../modules/ai-credentials/credential-resolver'
import { HttpsCredentialHttpTransport } from '../modules/ai-credentials/credential-http-transport'
import { DrizzlePlatformSettingsRepository } from '../modules/ai-credentials/platform-settings.drizzle-repository'
import { PlatformSettingsService } from '../modules/ai-credentials/platform-settings.service'
import { DrizzleSecurityRepository } from '../modules/security/security.drizzle-repository'
import { SecurityService } from '../modules/security/security.service'
import { AiSdkScriptModelGateway,OpenAiCompatibleScriptModelFactory,ScriptModelBindingResolver } from '../modules/screenwriting/capability/ai-sdk-model-gateway'
import { ScriptModelProgressService } from '../modules/screenwriting/services/script-model-progress.service'
import { ScriptCastService } from '../modules/screenwriting/services/script-cast.service'
import { DrizzleScriptCheckpointCommitter } from '../modules/screenwriting/checkpoint-committer'
import { DrizzleScriptStageOperations } from '../modules/screenwriting/stage-operations.drizzle-repository'
import { ScriptStepRunner } from '../modules/screenwriting/engine/step-runner'
import { DrizzleScriptCandidateMaterializer } from '../modules/screenwriting/candidate-materializer.drizzle-repository'
import { DrizzleScreenwritingPlaybooksRepository } from '../modules/screenwriting/playbooks.drizzle-repository'
import { DrizzleScreenwritingRuntimeRepository } from '../modules/screenwriting/runtime.drizzle-repository'
import { DrizzleScreenwritingRepository } from '../modules/screenwriting/screenwriting.drizzle-repository'
import { InMemoryScriptEventBus, type ScriptEventBus } from '../modules/screenwriting/screenwriting-event-bus'
import { ScriptLiveTextPublisher } from '../modules/screenwriting/services/script-live-text'
import type { ScreenwritingRouteServices } from '../modules/screenwriting/screenwriting.routes'
import { ScriptDocumentsService } from '../modules/screenwriting/services/script-documents.service'
import { ScriptLlmTraceService } from '../modules/screenwriting/services/script-llm-trace.service'
import { ScriptPlaybooksService } from '../modules/screenwriting/services/script-playbooks.service'
import { ScriptStagesService } from '../modules/screenwriting/services/script-stages.service'
import { ScriptRevisionsService } from '../modules/screenwriting/services/script-revisions.service'
import { ScriptEpisodeStructureService } from '../modules/screenwriting/services/script-episode-structure.service'
import { ScriptsService } from '../modules/screenwriting/services/scripts.service'
import { ScriptAttachmentService } from '../modules/screenwriting/script-attachments'
import { DrizzleStoryAssetsRepository } from '../modules/story-assets/story-assets.drizzle-repository'
import { DrizzleSeriesRepository } from '../modules/series/series.drizzle-repository'
import { EpisodeAssetsService } from '../modules/series/episode-assets.service'
import { EpisodeExportService } from '../modules/series/episode-export.service'
import { EpisodesService } from '../modules/series/episodes.service'
import { StoryDocumentsService } from '../modules/series/story-documents.service'
import { ScriptBatchesService } from '../modules/series/script-batches.service'
import { BusStyleProfileWorkflowEventPublisher } from '../modules/agent/style-profile-workflow-event-publisher'
import { BusStoryAssetWorkflowEventPublisher } from '../modules/story-assets/story-asset-workflow-event-publisher'
import { StoryAssetsService } from '../modules/story-assets/story-assets.service'
import { TaskConfigAssembler } from '../modules/tasks/config/task-config-assembler'
import { ModelRegistry } from '../modules/tasks/models/model-registry'
import { TaskModelCatalogService } from '../modules/tasks/models/model-catalog.service'
import { ProviderRouter } from '../modules/tasks/routing/provider-router'
import { registerTaskModels } from '../modules/tasks/models/register-models'
import { DrizzleAdminImpersonationRepository } from '../modules/admin/admin-impersonation.drizzle-repository'
import { AdminImpersonationService } from '../modules/admin/admin-impersonation.service'
import { DrizzleAdminPricingRepository } from '../modules/admin/admin-pricing.drizzle-repository'
import { AdminPricingService } from '../modules/admin/admin-pricing.service'
import { PlatformPriceableModelSource, llmModelIdsFrom } from '../modules/admin/priceable-models'
import { OutputPostProcessor } from '../modules/tasks/output/output-post-processor'
import { TaskOutputFinalizer } from '../modules/tasks/output/task-output-finalizer'
import { FfmpegVideoFrameGenerator } from '../modules/tasks/output/video-frame-generator'
import { MediaResolvingTaskProvider } from '../modules/tasks/providers/media-resolving-task-provider'
import { ProviderMediaUrlResolver } from '../modules/tasks/providers/provider-media-url-resolver'
import { DrizzleTaskEventLog } from '../modules/tasks/task-events'
import { DrizzleTaskRepository } from '../modules/tasks/tasks.drizzle-repository'
import { TasksService } from '../modules/tasks/tasks.service'
import type { TaskStatusPublisher } from '../modules/tasks/task-status-publisher'
import { DrizzleWorkflowRunEventLog } from '../modules/workflows/workflow-events'
import { InMemoryWorkflowEventBus, type WorkflowEventBus } from '../modules/workflows/workflow-event-bus'
import { BusWorkflowRunEventPublisher } from '../modules/workflows/workflow-run-event-publisher'
import { WorkflowMediaResolver } from '../modules/workflows/media/workflow-media-resolver'
import { DrizzleWorkflowYjsRepository } from '../modules/workflows/collaboration/drizzle-workflow-yjs.repository'
import {
DrizzleWorkflowDefinitionRepository,
DrizzleWorkflowNodeTaskRepository,
DrizzleWorkflowPreviewRepository,
DrizzleWorkflowRunNodeStateRepository,
DrizzleWorkflowRunRepository,
} from '../modules/workflows/workflows.drizzle-repository'
import { WorkflowsService } from '../modules/workflows/workflows.service'
import { WorkflowNodeFormContextResolver } from '../modules/workflows/node-form-context-resolver'
import { WorkflowCanvasNodeFacts } from '../modules/workflows/canvas-node-facts'
import { chainRegistry } from '../modules/agent/chains'
import { WorkflowPreviewHydrator } from '../modules/workflows/workflow-preview-hydrator'
import { WorkflowYjsRoomService } from '../modules/workflows/collaboration/workflow-yjs-room.service'
import { ReferenceRepository } from '../modules/reference-video/reference.repository'
import { ReferenceVideoService } from '../modules/reference-video/reference-video.service'

/** How long an unused registration is kept in case the next shot needs the same image. */
const MEDIA_REVIEW_RELEASE_GRACE_SECONDS = 10 * 60

export interface MediaReviewServices {
  bindings: MediaReviewBindingsService
  availability: RealPersonAvailabilityService
  engine: MediaReviewEngine
}

export interface AppDependencies {
  knowledgeModelProfilesService?: KnowledgeModelProfilesService
  knowledgeIngestionService?: KnowledgeIngestionService
  knowledgeExtractionService?: KnowledgeExtractionService
  knowledgeLabService?: KnowledgeLabService
  knowledgePublicationService?: KnowledgePublicationService
  knowledgeUsageService?: KnowledgeUsageService
  knowledgeWorker?: KnowledgeWorker
  knowledgeModel?: PlatformKnowledgeModel
  knowledgeCalls?: DrizzleKnowledgePlatformCallsRepository
  knowledgeAdminService?: KnowledgeAdminService
  knowledgeGraphService?: KnowledgeGraphService
  closeDatabase?: (timeoutSeconds: number) => Promise<void>
  abortScriptCalls?: () => void
  accessAuthorizer: AccessAuthorizer
  collaborationResourceAccess: CollaborationResourceAccess
  accountManagementService: AccountManagementService
  accountsService: AccountsService
  adminImpersonationService: AdminImpersonationService
  adminPricingService: AdminPricingService
  adminTasksService: AdminTasksService
  platformPacksService: PlatformPacksService
  authPolicyService?: AuthPolicyService
  adminUsersService: AdminUsersService
  aiCredentialsService?: AiCredentialsService
  agentChainsService: AgentChainsService
  agentPlansService: AgentPlansService
  compilePreflightService: CompilePreflightService
  assetLibraryService: AssetLibraryService
  billingService: BillingService
  chatEventBus: ChatEventBus
  chatService: ChatService
  collaborationService: CollaborationService
  generationProfileService: GenerationProfileService
  agentContextSettingsService: AgentContextSettingsService
  llmTraceService: LlmTraceService
  promptModulesService: PromptModulesService
  styleProfileService: StyleProfileService
  styleLibraryService?: StyleLibraryService
  mediaObjectService: MediaObjectService
  modelCatalogService: TaskModelCatalogService
  episodeAssetsService: EpisodeAssetsService
  episodeExportService: EpisodeExportService
  episodesService: EpisodesService
  operationGuard: OperationGuard
  projectsService: ProjectsService
  moguReferralService?: MoguReferralService
  accountGenerationDefaultsService?: AccountGenerationDefaultsService
  systemSettingsService?: SystemSettingsService
  platformChannelsService?: PlatformChannelsService
  /** Channel health and configuration subscriptions; started and stopped with the server. */
  routing?: { start(): void; stop(): void }
  /** 真人素材备案: connection settings, real-person availability, and the scheduler's registration work. */
  mediaReview?: MediaReviewServices
  languageModelsService?: LanguageModelsService
  platformLanguageModelsService?: PlatformLanguageModelsService
  modelPreferencesService?: ModelPreferencesService
  languageModelMediaProbe?: LanguageModelMediaProbe
  runtimeTuningService: RuntimeTuningService
  growth?: { membershipImports?: MembershipImportService; analytics?: GrowthAnalyticsService; settings: GrowthSettingsService; quota: QuotaService; invites: InvitesService; membership: MembershipService; commerce: MembershipCommerceService }
  vouchers?: VoucherService
  /** The creative market (docs/design/creative-market): routes, administration, the scheduler phase. */
  market?: MarketModule
  /** Free chat (docs/design/free-chat): routes and the scheduler phase. */
  freeChat?: FreeChatModule
  productHelp?: ProductHelpModule
  /** Agents (docs/design/agent-plaza): routes and the scheduler phase. */
  agents?: AgentModule
  /** Compositions: finished clips joined into one video on the platform itself. */
  mediaCompositions?: MediaCompositionsService
  mediaPreviews?: MediaPreviewService
  referenceVideos?: ReferenceVideoService
  /** Buying credits with money, and whether an account sees credits at all. */
  creditTopUp?: CreditTopUpService
  community?: CommunityService
  workspacePromotions?: WorkspacePromotionsService
  userActivityService?: UserActivityService
  /** Payment methods and the payment kernel; its scheduler pass settles and withdraws open payments. */
  payments?: { methods: PaymentMethodsService; service: PaymentsService }
  platformSettingsService?: PlatformSettingsService
  securityService: SecurityService
  scriptBatchesService: ScriptBatchesService
  studioOperationsService: StudioOperationsService
  studioWorkbenchService: StudioWorkbenchService
  screenwritingServices: ScreenwritingRouteServices
  storyAssetImageSyncService?: StoryAssetImageSyncService
  storyAssetsService: StoryAssetsService
  storyDocumentsService: StoryDocumentsService
  storage: ObjectStorage
  storageLifecycleService: StorageLifecycleService
  tasksService: TasksService
  trustProxyHeaders: boolean
  trustedProxyHops: number
  workflowEventBus: WorkflowEventBus
  workflowYjsRoomService: WorkflowYjsRoomService
  workflowsService: WorkflowsService
}

export const createAppDependencies = (): AppDependencies => {
  const db = createDbClient()
  // With several replicas, realtime events, canvas collaboration and in-flight replies cross
  // replicas through Redis. Without it the API runs as before, as a single replica.
  const realtimeBridge = apiEnv.redisUrl ? new RedisRealtimeBridge(apiEnv.redisUrl, apiEnv.redisPrefix) : undefined
  const bridged = <E>(local: { publish(event: E): void; subscribe(key: string, listener: (event: E) => void): () => void },
    namespace: string, keyOf: (event: E) => string) =>
    realtimeBridge ? new BridgedEventBus(local, realtimeBridge, namespace, keyOf) : local
  const knowledgeGraphService = new KnowledgeGraphService(new DrizzleKnowledgeGraphRepository(db))
  const knowledgeContentRepository = new DrizzleKnowledgeContentRepository(db)
  const knowledgeDocumentStore = new PlatformKnowledgeDocumentStore(createObjectStorage('platform'))
  const knowledgeAdminService = new KnowledgeAdminService(knowledgeContentRepository, knowledgeDocumentStore)
  const aiCredentialsRepository = new DrizzleAiCredentialsRepository(db)
  const platformSettingsService = new PlatformSettingsService(
    new DrizzlePlatformSettingsRepository(db),
    {
      byokEnabled: apiEnv.byokEnabled,
      systemCredentialsEnabled: apiEnv.systemCredentialsEnabled,
    },
  )
  const unavailableSecretBox: SecretBox = {
    open: () => { throw new Error('BYOK secret encryption is not configured.') },
    seal: () => { throw new Error('BYOK secret encryption is not configured.') },
  }
  const hasByokKeyring = Boolean(
    apiEnv.secretEncryptionKeyCurrentVersion && apiEnv.secretEncryptionKeys,
  )
  const secretBox = hasByokKeyring
    ? new AesGcmSecretBox(parseSecretKeyring(
        apiEnv.secretEncryptionKeyCurrentVersion!,
        apiEnv.secretEncryptionKeys!,
      ))
    : unavailableSecretBox
  const knowledgeProfiles = new DrizzleKnowledgeModelProfilesRepository(db)
  const knowledgeModelProfilesService = new KnowledgeModelProfilesService(knowledgeProfiles, hasByokKeyring ? secretBox : undefined)
  const moguReferralService = new MoguReferralService(new DrizzleMoguReferralRepository(db))
  const systemSettingsRepository = new DrizzleSystemSettingsRepository(db)
  const languageModelsService = new LanguageModelsService(new DrizzleLanguageModelsRepository(db))
  const systemSettingsService = new SystemSettingsService(systemSettingsRepository, systemSettingsDefaults(), hasByokKeyring, apiEnv.allowedOrigins)
  // Channel pools: several keys and endpoints per provider, split by weight, failing over by health.
  // Memory alone runs a single replica correctly; with Redis, health, configuration changes and
  // traffic numbers are shared by every replica.
  const channelHealth = new ChannelHealth(realtimeBridge ? { bridge: realtimeBridge } : {})
  const routeTelemetry: RouteTelemetry = realtimeBridge ? new RedisRouteTelemetry(realtimeBridge, apiEnv.redisPrefix) : new InMemoryRouteTelemetry()
  const platformChannelsRepository = new DrizzlePlatformChannelsRepository(db)
  const bootstrapChannels = environmentChannels()
  const channelDirectory = new PlatformChannelDirectory(platformChannelsRepository, secretBox, () => bootstrapChannels, realtimeBridge ? { bridge: realtimeBridge } : {})
  // What each route's upstream proved about its models (real output ceiling, window, parameter name).
  const modelCapabilities = new ModelCapabilityRegistry(new DrizzleModelCapabilityStore(db),
    { onError: error => appLogger.warn({ error }, 'Model capability record could not be stored.') })
  const routing: RoutingRuntime = {
    rotation: new WeightedRotation(),
    health: channelHealth,
    telemetry: routeTelemetry,
    platformStatus: new PlatformChannelStatusRecorder(platformChannelsRepository),
    capabilities: modelCapabilities,
  }
  const platformChannelsService = new PlatformChannelsService(platformChannelsRepository, channelDirectory, systemSettingsService, secretBox, new FetchChannelTransport(), channelHealth, routeTelemetry, modelCapabilities)
  // Membership quotas and invitations, behind a master switch that is off by default. Off,
  // every request path runs its original code: callers test the in-memory switch first.
  // Limits are decided in PostgreSQL per call, so replicas agree without coordination.
  // Turning growth back on settles invitations whose phone check happened while it was off.
  const growthSettingsService = new GrowthSettingsService(db, {
    ...(realtimeBridge ? { bridge: realtimeBridge } : {}),
    onEnabled: () => void invitesService.settleStranded(),
    // Accounts that predate growth start their trial the moment it is switched on.
    onActivate: async tx => { await membershipCommerceService.startTrials(tx) },
  })
  const quotaRepository = new DrizzleQuotaRepository(db, () => growthSettingsService.requireMembership())
  const quotaService = new QuotaService(quotaRepository, () => growthSettingsService.quotaActive(), {
    requireMembership: () => growthSettingsService.requireMembership(),
  })
  const voucherService = new VoucherService(new DrizzleVoucherRepository(db), hasByokKeyring ? secretBox : null, accountId => quotaService.forget(accountId))
  const invitesService = new InvitesService(new DrizzleInvitesRepository(db), () => growthSettingsService.invitePolicy(),
    accountId => quotaService.forget(accountId), appLogger, () => growthSettingsService.enabled(), client => authRateLimiter.inviteLookup(client))
  const membershipService = new MembershipService(db, growthSettingsService, () => quotaRepository.ensureDefaultTier(), {
    platformQuotaBytes: PLATFORM_STORAGE_QUOTA_BYTES,
    // Read when the console asks, long after the storage lifecycle below exists.
    overageGraceDays: async () => {
      const { policy } = await storageLifecycleService.resolvePolicy()
      return policy.overageCleanupEnabled ? policy.overageGraceDays : undefined
    },
  })
  // Payments know nothing of memberships: an order is one subject type among future others.
  const paymentsRepository = new PaymentsRepository(db)
  const paymentMethodsService = new PaymentMethodsService(db, paymentsRepository, new PaymentGatewayRegistry([new AlipayGateway(), new WechatPayGateway()]), secretBox, hasByokKeyring)
  const paymentSubjects = new PaymentSubjectRegistry()
  const paymentsService = new PaymentsService(paymentsRepository, paymentMethodsService, paymentSubjects)
  // Market policy is read on request paths from memory; it rides on the runtime-tuning refresh below.
  const marketSettings = createMarketSettings(db, realtimeBridge)
  const communitySettings = createCommunitySettings(db, realtimeBridge)
  const workspacePromotionsSettings = createWorkspacePromotionsSettings(db, realtimeBridge)
  const creditTopUpService = new CreditTopUpService(db, paymentsService, paymentMethodsService, {
    platformAiEnabled: async () => (await platformSettingsService.getPublicSettings()).systemCredentialsEnabled,
    marketEnabled: () => marketSettings.current().enabled,
  }, realtimeBridge ? { bridge: realtimeBridge } : {})
  const membershipCommerceService = new MembershipCommerceService(db, paymentsService, paymentMethodsService, growthSettingsService, {
    ensureDefaultTier: () => quotaRepository.ensureDefaultTier(),
    forget: accountId => quotaService.forget(accountId),
    creditsAccess: accountId => creditTopUpService.creditsAccess(accountId),
  })
  paymentSubjects.register(MEMBERSHIP_ORDER_SUBJECT, membershipCommerceService)
  paymentSubjects.register(CREDIT_TOP_UP_SUBJECT, creditTopUpService)
  // The workbenches are built before the market; they hold ports that reach it once attached.
  const marketBridge = createMarketBridge()
  // Environment values are the defaults; an administrator's saved limits replace them on every replica.
  // The growth switches ride on this refresh's own query instead of polling separately.
  const runtimeTuningService = new RuntimeTuningService(systemSettingsRepository, undefined, {
    ...(realtimeBridge ? { bridge: realtimeBridge } : {}),
    companion: {
      keys: [...GROWTH_SETTING_KEYS, MARKET_POLICY_KEY, CREDIT_TOP_UP_SETTING_KEY, COMMUNITY_SETTING_KEY, WORKSPACE_PROMOTIONS_SETTING_KEY],
      apply: rows => {
        growthSettingsService.applyRows(rows)
        marketSettings.applyRows(rows)
        creditTopUpService.applyRows(rows)
        communitySettings.applyRows(rows)
        workspacePromotionsSettings.applyRows(rows)
      },
    },
  })
  const tuning = () => runtimeTuningService.current()
  const credentialTransport = new HttpsCredentialHttpTransport()
  const aiCredentialsService = new AiCredentialsService(
    aiCredentialsRepository,
    secretBox,
    platformSettingsService,
    credentialTransport,
    undefined,
    channelHealth,
    modelCapabilities,
  )
  const credentialResolver = hasByokKeyring
    ? new AccountAiCredentialResolver(aiCredentialsRepository, secretBox, platformSettingsService)
    : new SystemOnlyAiCredentialResolver(platformSettingsService)
  const accountsRepository = new DrizzleAccountsRepository(db)
  const collaborationRepository = new DrizzleCollaborationRepository(db)
  const accessAuthorizer = new CollaborationAccessAuthorizer(collaborationRepository)
  const runs = new DrizzleWorkflowRunRepository(db)
  const repositories = {
    pricingRepository: new DrizzlePricingRepository(db),
    mediaObjectRepository: new DrizzleMediaObjectRepository(db),
    assetLibraryRepository: new DrizzleAssetLibraryRepository(db),
    billingRepository: new DrizzleBillingRepository(db),
    chatRepository: new DrizzleChatRepository(db),
    agentPlansRepository: new DrizzleAgentPlansRepository(db),
    agentLlmCallsRepository: new DrizzleAgentLlmCallsRepository(db),
    styleProfilesRepository: new DrizzleStyleProfilesRepository(db),
    generationProfilesRepository: new DrizzleGenerationProfilesRepository(db),
    contextSettingsRepository: new DrizzleAgentContextSettingsRepository(db),
    promptModulesRepository: new DrizzlePromptModulesRepository(db),
    projectRepository: new DrizzleProjectRepository(db),
    productionLifecycleRepository: new DrizzleProductionLifecycleRepository(db),
    adminImpersonationRepository: new DrizzleAdminImpersonationRepository(db),
    adminPricingRepository: new DrizzleAdminPricingRepository(db),
    adminStorageRepository: new DrizzleAdminStorageRepository(db),
    storageRepository: new DrizzleStorageRepository(db),
    adminTasksRepository: new DrizzleAdminTasksRepository(db),
    adminUsersRepository: new DrizzleAdminUsersRepository(db, () => growthSettingsService.enabled()),
    securityRepository: new DrizzleSecurityRepository(db),
    storyAssetsRepository: new DrizzleStoryAssetsRepository(db),
    seriesRepository: new DrizzleSeriesRepository(db),
    taskEventLog: new DrizzleTaskEventLog(db),
    taskRepository: new DrizzleTaskRepository(db),
    workflowRunEventLog: new DrizzleWorkflowRunEventLog(db),
    workflowRepositories: {
      definitions: new DrizzleWorkflowDefinitionRepository(db),
      nodeStates: new DrizzleWorkflowRunNodeStateRepository(db),
      nodeTasks: new DrizzleWorkflowNodeTaskRepository(db),
      runs,
    },
  }

  const collaborationResourceAccess = new CollaborationResourceAccess(
    accessAuthorizer,
    repositories.workflowRepositories.nodeTasks,
  )

  const pricingService = new PricingService(repositories.pricingRepository)
  const objectiveModelBudget = new DrizzleObjectiveModelBudget(db, verifyModelDelegation)
  // What people on the platform's AI may switch a conversation or script to, and at what price.
  const platformLanguageModelsService = new PlatformLanguageModelsService({
    catalogue: languageModelsService,
    settings: systemSettingsService,
    pricing: pricingService,
    source: async accountId => (await credentialResolver.resolveActive({ accountId, capability: 'llm' })).source,
    served: config => platformServes(channelDirectory, config, languageModelsService),
  })
  const modelPreferencesService = new ModelPreferencesService({
    repository: new DrizzleModelPreferencesRepository(db), catalogue: languageModelsService,
    credentials: credentialResolver, connections: aiCredentialsRepository, platform: platformLanguageModelsService,
    settings: systemSettingsService, projects: repositories.projectRepository, workflows: repositories.workflowRepositories.definitions,
  })
  const screenwritingRepository = new DrizzleScreenwritingRepository(db)
  const screenwritingEventBus: ScriptEventBus = bridged(new InMemoryScriptEventBus(), 'script', event => event.scriptId)
  const screenwritingRuntimeRepository = new DrizzleScreenwritingRuntimeRepository(db, false, screenwritingEventBus)
  const screenwritingPlaybooksRepository = new DrizzleScreenwritingPlaybooksRepository(db)
  const storage = createObjectStorage()
  const attachmentTexts = new DrizzleAttachmentTextRepository(db)
  const mediaObjectService = new MediaObjectService(
    repositories.mediaObjectRepository,
    storage,
    new FetchRemoteMediaFetcher(),
  )
  // One budget for this process's local video work, so jobs together never outgrow the scratch disk.
  const scratch = scratchSpaceFrom({ ...(apiEnv.scratchDir ? { dir: apiEnv.scratchDir } : {}), ...(apiEnv.scratchLimitMb ? { limitMb: apiEnv.scratchLimitMb } : {}) })
  void scratch.check().then(problem => {
    if (problem) appLogger.error({ scratchDir: scratch.root }, `Scratch space is unusable: ${problem}. Final cuts and reference analysis will fail until it is fixed.`)
  })
  const mediaViewing = new MediaViewingService({ media: mediaObjectService, repository: new DrizzleViewingRepository(db), scratch, maxBytes: apiEnv.referenceVideoMaxBytes })
  // Guard is supplied after account/security composition has finished below.
  let prepareMediaDuration: (accountId: string, id: string) => Promise<number>
  const editing = new EditingService(new EditingRepository(db), { duration: (scope, id) => prepareMediaDuration(scope.accountId, id) })
  const referenceVideoService = new ReferenceVideoService({
    repository: new ReferenceRepository(db), media: mediaObjectService, maxBytes: apiEnv.referenceVideoMaxBytes, scratch,
  })
  const communityService = new CommunityService(communitySettings, communityMedia(mediaObjectService))
  const workspacePromotionsService = new WorkspacePromotionsService(workspacePromotionsSettings, workspacePromotionMedia(mediaObjectService))
  const accountManagementService = new AccountManagementService(accountsRepository, storage, mediaObjectService, undefined,
    createDrizzleStorageEntitlementReader(db))
  const storageLifecycleService = new StorageLifecycleService(
    repositories.storageRepository,
    storage,
    (accountId) => accountManagementService.getStorageOverviewForAccount(accountId),
    appLogger,
    { overage: new DrizzleStorageOverageStore(db), platformQuotaBytes: accountManagementService.defaultStorageQuotaBytes,
      runtimeRetention: new RuntimeRetentionService(db) },
  )
  const billingService = new BillingService(repositories.billingRepository, {
    getStorageOverview: (accountId) => accountManagementService.getStorageOverviewForAccount(accountId),
  }, {
    taskRepository: repositories.taskRepository,
    workflowNodeTasks: repositories.workflowRepositories.nodeTasks,
  })
  const securityConfig = {
    authLockout: {
      durationMinutes: apiEnv.authLockoutDurationMinutes,
      enabled: apiEnv.authLockoutEnabled,
      threshold: apiEnv.authLockoutThreshold,
      windowMinutes: apiEnv.authLockoutWindowMinutes,
    },
    registrationIpRateLimit: {
      blockMinutes: apiEnv.registrationIpBlockMinutes,
      limit: apiEnv.registrationIpLimit,
      windowMinutes: apiEnv.registrationIpWindowMinutes,
    },
  }
  const smsReady = Boolean(apiEnv.sms.secret && apiEnv.sms.accessKeyId && apiEnv.sms.accessKeySecret && apiEnv.sms.signName && apiEnv.sms.templateCode)
  const aliyunReady = Boolean(apiEnv.smsCaptcha.accessKeyId && apiEnv.smsCaptcha.accessKeySecret && apiEnv.aliyunCaptchaPublicConfig)
  const authPolicyService = new AuthPolicyService(new DrizzleAuthPolicyRepository(db), {
    ...apiEnv.authConfig, captchaProvider: apiEnv.captchaProvider, sms: apiEnv.sms,
    registrationIp: securityConfig.registrationIpRateLimit, passwordLockout: securityConfig.authLockout,
  }, { sms: smsReady, altcha: Boolean(apiEnv.sms.secret), aliyun: aliyunReady }, apiEnv.sms.secret ?? '', apiEnv.aliyunCaptchaPublicConfig)
  const securityService = new SecurityService(repositories.securityRepository, securityConfig, authPolicyService)
  const operationGuard = new OperationGuard(
    repositories.securityRepository,
    billingService,
    accountManagementService,
  )
  mediaObjectService.setOperationGuard(operationGuard)
  // The platform default and the two pack services need each other: the
  // packs read the default, the default reads a pack to promote it. It
  // is built first with no sources, then given them once they exist.
  const platformPacksService = new PlatformPacksService(new DrizzlePlatformPacksRepository(db))
  const scriptPlaybooksService = new ScriptPlaybooksService(
    screenwritingPlaybooksRepository,
    false,
    platformPacksService,
    marketBridge.scriptMethods,
  )
  const scriptLlmTraceService = new ScriptLlmTraceService(db, pricingService, billingService, quotaService)
  const scriptsService = new ScriptsService(screenwritingRepository, screenwritingRuntimeRepository, scriptPlaybooksService, scriptLlmTraceService, modelPreferencesService)
  const modelAdmission = new DrizzleModelProviderQueue(db, {
    limits: () => ({ concurrency: tuning().platformModel.concurrency, maximumWaiting: tuning().platformModel.maxWaiting }),
  })
  // A user's own key needs no cross-process lease: its quota is the user's, and an
  // in-process queue spends no database round trip per model call.
  const userModelAdmission = new ModelProviderQueue(() => ({ concurrency: tuning().userModel.concurrency, maximumWaiting: tuning().userModel.maxWaiting }))
  const knowledgeCalls = new DrizzleKnowledgePlatformCallsRepository(db)
  const knowledgeModel = new PlatformKnowledgeModel(knowledgeProfiles, knowledgeCalls, hasByokKeyring ? secretBox : undefined, platformSettingsService, credentialTransport, modelAdmission, new DrizzleModelProviderQueue(db, { concurrency: 2, maximumWaiting: 16 }), { dailyUsd: apiEnv.knowledgeDailyBudgetUsd, jobUsd: apiEnv.knowledgeJobBudgetUsd })
  const knowledgeJobs = new DrizzleKnowledgeJobsRepository(db)
  const knowledgeIngestionRepository = new DrizzleKnowledgeIngestionRepository(db)
  const knowledgeExtractionRepository = new DrizzleKnowledgeExtractionRepository(db)
  const knowledgeRuntime = new KnowledgeRuntimeService(new DrizzleKnowledgeRuntimeRepository(db), knowledgeModel, platformSettingsService, apiEnv.knowledgeRuntimeEnabled, event => appLogger.info({ ...event, code: 'KNOWLEDGE_RETRIEVAL' }, 'Knowledge retrieval completed.'))
  const knowledgeLabRepository = new DrizzleKnowledgeLabRepository(db)
  const initialKnowledgeIndexer = new InitialKnowledgeIndexer(db)
  const knowledgeWorker = new KnowledgeWorker(knowledgeJobs, { ingest: new IngestKnowledgeSource(knowledgeJobs, knowledgeIngestionRepository, knowledgeDocumentStore), extract: new ExtractKnowledgeSource(knowledgeJobs, knowledgeExtractionRepository, knowledgeModel), index: new BuildKnowledgeIndex(knowledgeJobs, new DrizzleKnowledgeIndexRepository(db), knowledgeModel), evaluate: new EvaluateKnowledge(knowledgeJobs, knowledgeLabRepository, knowledgeRuntime) }, { prepare: () => initialKnowledgeIndexer.reconcile(), report: (_error, jobId) => appLogger.error({ code: 'KNOWLEDGE_WORKER_FAILED', jobId }, 'Knowledge task worker failed.') })
  const knowledgeIngestionService = new KnowledgeIngestionService(knowledgeIngestionRepository, knowledgeJobs, knowledgeContentRepository, knowledgeDocumentStore, () => { void knowledgeWorker.tick() })
  const knowledgeExtractionService = new KnowledgeExtractionService(knowledgeExtractionRepository, new DrizzleKnowledgeCandidatesRepository(db), () => { void knowledgeWorker.tick() })
  const knowledgeLabService = new KnowledgeLabService(knowledgeLabRepository, knowledgeRuntime, () => { void knowledgeWorker.tick() })
  const knowledgePublicationService = new KnowledgePublicationService(new DrizzleKnowledgePublicationRepository(db), () => { void knowledgeWorker.tick() }, apiEnv.knowledgeRuntimeEnabled)
  const knowledgeUsageService = new KnowledgeUsageService(new DrizzleKnowledgeUsageRepository(db), { dailyUsd: apiEnv.knowledgeDailyBudgetUsd, jobUsd: apiEnv.knowledgeJobBudgetUsd })
  const scriptModelFactory = new OpenAiCompatibleScriptModelFactory({
    admission: modelAdmission,
    executionLimits: defaultModelExecutionLimits(),
    structuredOutputMode: apiEnv.scriptAiStructuredOutputMode,
    ...(apiEnv.aiApiKey ? { apiKey: apiEnv.aiApiKey } : {}),
    ...(apiEnv.aiBaseUrl ? { baseUrl: apiEnv.aiBaseUrl } : {}),
    ...(apiEnv.scriptAiFastModel ? { fastModel: apiEnv.scriptAiFastModel } : {}),
    ...(apiEnv.scriptAiJudgeModel ? { judgeModel: apiEnv.scriptAiJudgeModel } : {}),
    ...(apiEnv.scriptAiMainModel ? { mainModel: apiEnv.scriptAiMainModel } : {}),
    providerName: apiEnv.aiProviderName,
    timeoutMs: apiEnv.aiTimeoutMs,
  })
  const scriptModelBindingResolver = new ScriptModelBindingResolver(
    credentialResolver,
    scriptModelFactory,
    credentialTransport,
    aiCredentialsService,
    apiEnv.aiTimeoutMs,
    systemSettingsService,
    userModelAdmission,
    quotaService,
    { directory: channelDirectory, runtime: routing, languageModels: languageModelsService, preferences: modelPreferencesService },
  )
  const scriptModelProgress = new ScriptModelProgressService(db, screenwritingEventBus)
  const scriptModelGateway = new AiSdkScriptModelGateway(
    scriptModelFactory,
    scriptLlmTraceService,
    scriptModelBindingResolver,
    (trace, progress) => scriptModelProgress.record(trace, progress),
  )
  const scriptDocumentsService = new ScriptDocumentsService(
    screenwritingRepository,
    scriptModelGateway,
    credentialResolver,
    operationGuard,
  )
  const scriptStepRunner = new ScriptStepRunner(
    screenwritingRuntimeRepository,
    scriptDocumentsService,
    scriptModelGateway,
    credentialResolver,
    operationGuard,
    new DrizzleScriptCandidateMaterializer(db, screenwritingEventBus),
    new ScriptLiveTextPublisher(screenwritingEventBus),
  )
  const scriptCastService = new ScriptCastService(db, scriptModelGateway, credentialResolver, operationGuard, screenwritingRuntimeRepository)
  const scriptAttachmentService = new ScriptAttachmentService(mediaObjectService, attachmentTexts)
  const scriptCheckpointCommitter = new DrizzleScriptCheckpointCommitter(db, screenwritingEventBus)
  const scriptStagesService = new ScriptStagesService(
      screenwritingRepository,
      screenwritingRuntimeRepository,
      scriptDocumentsService,
      scriptsService,
      scriptStepRunner,
      scriptPlaybooksService,
      scriptCheckpointCommitter,
      new DrizzleScriptStageOperations(db, screenwritingEventBus),
      scriptCastService,
      scriptAttachmentService,
      marketBridge.scriptTrials,
    )
  const scriptRevisionsService = new ScriptRevisionsService(db, screenwritingRepository, screenwritingRuntimeRepository, scriptDocumentsService,
    scriptStagesService, scriptCheckpointCommitter, scriptModelGateway, credentialResolver, operationGuard)
  const screenwritingServices: ScreenwritingRouteServices = {
    attachments: scriptAttachmentService,
    cast: scriptCastService,
    documents: scriptDocumentsService,
    events: screenwritingEventBus,
    progress: scriptModelProgress,
    playbooks: scriptPlaybooksService,
    scripts: scriptsService,
    stages: scriptStagesService,
    revisions: scriptRevisionsService,
    structure: new ScriptEpisodeStructureService(db, scriptRevisionsService, scriptStagesService),
  }
  const modelRegistry = registerTaskModels(new ModelRegistry())
  const modelCatalogService = new TaskModelCatalogService(
    modelRegistry,
    pricingService,
    credentialResolver,
    {
      isConfigured: async ({ kind, model, provider }) => {
        if (provider === 'dev') return true
        if (!isMediaSystemProvider(provider)) return false
        const config = await systemSettingsService.resolve(provider)
        const models = kind === 'image_generation' ? config.imageModels : config.videoModels
        // On, and at least one enabled channel with a key serves it.
        return (!models.length || models.includes(model)) && (await channelDirectory.candidates(provider, model)).length > 0
      },
    },
  )
  const taskConfigAssembler = new TaskConfigAssembler(modelRegistry)
  const providerMediaUrlResolver = new ProviderMediaUrlResolver(
    mediaObjectService,
    apiEnv.providerMediaUrlExpiresSeconds,
  )
  const channelSelector = new ChannelSelector({ callers: registerModelCallers(new CallerRegistry()), credentials: credentialResolver, channels: channelDirectory, settings: systemSettingsService, planner: routing })
  // 真人素材备案 (docs/design/media-review): settings live on connections, each upstream registers
  // media its own way, and real-person tasks wait in `preparing` until theirs are ready.
  const mediaReviewRepository = new DrizzleMediaReviewRepository(db)
  const reviewDrivers = new ReviewDriverRegistry([new VolcengineReviewDriver(), new MoguReviewDriver()])
  const reviewConnections = new AiConnectionsForReview({ credentials: aiCredentialsRepository, resolver: credentialResolver, channels: channelDirectory, settings: systemSettingsService, secretBox })
  const mediaReviewBindingsService = new MediaReviewBindingsService(mediaReviewRepository, reviewDrivers, reviewConnections, secretBox)
  const realPersonAvailabilityService = new RealPersonAvailabilityService(mediaReviewRepository, reviewDrivers, reviewConnections)
  // Late-bound: whether a canvas is in real-person mode is a generation-profile answer, and that
  // service is built after the task service it ultimately serves.
  let realPersonMode: (accountId: string, workflowId: string) => Promise<boolean> = async () => false
  const mediaReviewPort = new MediaReviewTaskPort(mediaReviewRepository, reviewDrivers, channelSelector, {
    realPersonMode: (accountId, workflowId) => realPersonMode(accountId, workflowId),
    mediaFacts: async (accountId, ids) => new Map((await Promise.all([...new Set(ids)].map(id => repositories.mediaObjectRepository.findById(accountId, id))))
      .flatMap(media => media ? [[media.id, { mimeType: media.mimeType, byteSize: media.byteSize, width: media.width, height: media.height }] as const] : [])),
  })
  const mediaReviewEngine = new MediaReviewEngine(mediaReviewRepository, mediaReviewBindingsService, mediaObjectService, {
    releaseGraceSeconds: () => MEDIA_REVIEW_RELEASE_GRACE_SECONDS,
  })
  const taskProvider = new MediaResolvingTaskProvider(
    new ProviderRouter(modelRegistry, channelSelector, { ...routing, credentials: aiCredentialsService }, mediaReviewPort),
    providerMediaUrlResolver,
    mediaReviewPort,
  )
  const outputFinalizer = new TaskOutputFinalizer(mediaObjectService)
  const outputPostProcessor = new OutputPostProcessor(new FfmpegVideoFrameGenerator(mediaObjectService, scratch))
  // Late-bound on purpose: the task lifecycle announces every settled task, and the workflow
  // service is what knows which canvas node that task belongs to -- but it is built from
  // `tasksService`, so the two cannot both be constructor arguments of each other.
  let settledTaskPublisher: TaskStatusPublisher | undefined
  const tasksService = new TasksService(
    repositories.taskRepository,
    pricingService,
    taskProvider,
    modelRegistry,
    outputFinalizer,
    outputPostProcessor,
    repositories.taskEventLog,
    billingService,
    operationGuard,
    credentialResolver,
    { publishTaskStatusUpdates: async (tasks) => settledTaskPublisher?.publishTaskStatusUpdates(tasks) },
    {
      tuning: () => tuning().tasks,
      quota: quotaService,
      providerRequestTimeoutMs: async provider => isMediaSystemProvider(provider) ? (await systemSettingsService.resolve(provider)).timeoutMs : undefined,
      mediaReview: mediaReviewPort,
    },
  )
  const workflowMediaResolver = new WorkflowMediaResolver(mediaObjectService, tasksService)
  const workflowEventBus: WorkflowEventBus = bridged(new InMemoryWorkflowEventBus(), 'workflow', event => event.workflowId)
  const localChatEvents = new InMemoryChatEventBus()
  realtimeBridge?.onResubscribed(() => localChatEvents.resynchronize(AGENT_REF_NAMESPACE))
  const chatEventBus: ChatEventBus = bridged(localChatEvents, 'chat', event => event.threadId)
  const collaborationService = new CollaborationService(
    collaborationRepository,
    accessAuthorizer,
    new BusCollaborationAccessChangePublisher(workflowEventBus),
  )
  // Composed in two halves around chat and the workflow services (see agent-composition.ts).
  const agentCore = createAgentCore({ chatRepository: repositories.chatRepository, sessionsPerAccount: () => tuning().chat.agentRunsPerAccount, modelBudget: objectiveModelBudget })
  const busRunEventPublisher = new BusWorkflowRunEventPublisher(workflowEventBus)
  const workflowRunEventPublisher: typeof busRunEventPublisher = Object.assign(Object.create(busRunEventPublisher) as typeof busRunEventPublisher, {
    publishRunStatus(input: Parameters<typeof busRunEventPublisher.publishRunStatus>[0]) {
      busRunEventPublisher.publishRunStatus(input)
      agentCore.onWorkflowRunStatus(input.runId, input.status)
    },
  })
  const storyAssetWorkflowEventPublisher = new BusStoryAssetWorkflowEventPublisher(
    workflowEventBus,
    repositories.projectRepository,
  )
  const styleProfileWorkflowEventPublisher = new BusStyleProfileWorkflowEventPublisher(
    workflowEventBus,
    repositories.projectRepository,
  )
  const workflowYjsRoomService = new WorkflowYjsRoomService(
    new DrizzleWorkflowYjsRepository(db),
    undefined,
    {
      canvasMediaReferenceProjector: {
        project: (input) => storageLifecycleService.projectCanvasReferences(input),
      },
      onSnapshotSaved: async ({ timestamp, version, workflowId }) => {
        await repositories.workflowRepositories.definitions.touch(workflowId, timestamp, version)
      },
      ...(realtimeBridge ? { relay: realtimeBridge } : {}),
    },
  )
  const storyAssetImageSyncStore = new StoryAssetImageSyncStore(db)
  const storyAssetImageSyncService = new StoryAssetImageSyncService(storyAssetImageSyncStore, storyAssetWorkflowEventPublisher)
  // An agent's image job waits for its images to reach their asset states; tell it when they have.
  storyAssetImageSyncService.observeSettled(jobIds => agentCore.onImageSyncSettled(jobIds))
  const workflowsService = new WorkflowsService(
    repositories.workflowRepositories,
    tasksService,
    taskConfigAssembler,
    workflowMediaResolver,
    workflowYjsRoomService,
    repositories.workflowRunEventLog,
    workflowRunEventPublisher,
    workflowEventBus,
    credentialResolver,
    operationGuard,
    repositories.seriesRepository,
  )
  workflowsService.useLanguageModelPolicy(modelPreferencesService)
  workflowsService.useContinuationTailRegistration(input => mediaReviewPort.preregister(input))
  settledTaskPublisher = { publishTaskStatusUpdates: async tasks => {
    storyAssetImageSyncService.notifyTasksSettled(tasks)
    await workflowsService.publishTaskStatusUpdates(tasks)
  } }
  const assetLibraryService = new AssetLibraryService(
    repositories.assetLibraryRepository,
    mediaObjectService,
    repositories.projectRepository,
    storageLifecycleService,
  )
  const storyAssetsService = new StoryAssetsService(
    repositories.storyAssetsRepository,
    mediaObjectService,
    repositories.projectRepository,
    repositories.workflowRepositories.definitions,
    storyAssetWorkflowEventPublisher,
  )
  const projectsService = new ProjectsService(
    repositories.projectRepository,
    repositories.workflowRepositories.definitions,
    new WorkflowPreviewHydrator(
      new DrizzleWorkflowPreviewRepository(db),
    ),
    collaborationRepository,
    repositories.productionLifecycleRepository,
    {
      moveWorkflowAssetsToProject: (accountId, workflowId, projectId) =>
        storyAssetsService.moveWorkflowAssetsToProject(accountId, workflowId, projectId),
      restoreWorkflowAssetsFromProject: (input) =>
        storyAssetsService.restoreWorkflowAssetsFromProject(input),
    },
    repositories.seriesRepository,
  )
  const scriptBatchesService = new ScriptBatchesService(
    repositories.seriesRepository,
    repositories.projectRepository,
    scriptsService,
  )
  const storyDocumentsService = new StoryDocumentsService(
    repositories.seriesRepository,
    repositories.projectRepository,
    repositories.workflowRepositories.definitions,
    scriptBatchesService,
    async document => {
      if (document.docType !== 'storyboard') return
      const episode = document.episodeId ? await repositories.seriesRepository.findEpisode(document.accountId, document.episodeId) : undefined
      const workflowId = episode?.workflowId ?? (document.scope.type === 'workflow' ? document.scope.id : undefined)
      const workflow = workflowId ? await repositories.workflowRepositories.definitions.findById(workflowId) : undefined
      if (workflow) await workflowYjsRoomService.snapshotForWorkflow(workflow)
    },
  )
  const episodesService = new EpisodesService(
    repositories.seriesRepository,
    repositories.projectRepository,
    storyDocumentsService,
    {
      // An episode canvas is an ordinary empty project workflow: the
      // server creates the row, never canvas content.
      createEpisodeCanvas: async (accountId, projectId, name, idempotencyKey) => {
        const workflow = await workflowsService.createWorkflow({ edges: [], name, nodes: [] }, accountId, idempotencyKey)
        if (!idempotencyKey) await projectsService.addWorkflow(accountId, projectId, workflow.id)
        return { workflowId: workflow.id }
      },
      renameEpisodeCanvas: async (accountId, workflowId, name) => {
        await workflowsService.updateWorkflow(workflowId, { name }, accountId)
      },
    },
    repositories.productionLifecycleRepository,
  )
  const episodeAssetsService = new EpisodeAssetsService(
    repositories.seriesRepository,
    repositories.storyAssetsRepository,
    storyAssetWorkflowEventPublisher,
  )
  const episodeExportService = new EpisodeExportService(mediaObjectService, collaborationResourceAccess)
  projectsService.useLanguageModelPolicy(modelPreferencesService)
  const accountGenerationDefaultsService = new AccountGenerationDefaultsService(systemSettingsRepository, modelRegistry, modelCatalogService)
  const generationProfileService = new GenerationProfileService(
    repositories.generationProfilesRepository,
    modelRegistry,
    repositories.projectRepository,
    repositories.workflowRepositories.definitions,
    modelCatalogService,
    realPersonAvailabilityService,
    accountGenerationDefaultsService,
    { enabled: async () => apiEnv.aiQualityReviewEnabled
      && ((await systemSettingsService.resolve('llm').catch(() => undefined))?.qualityReview ?? defaultQualityReviewSettings()).enabled },
  )
  realPersonMode = (accountId, workflowId) => generationProfileService.realPersonMode(accountId, workflowId)
  const agentContextSettingsService = new AgentContextSettingsService(repositories.contextSettingsRepository)
  const promptModulesService = new PromptModulesService(
    repositories.promptModulesRepository,
    platformPacksService,
    marketBridge.agent,
  )
  const platformPackSources = {
    agent: { snapshot: (accountId: string, packageId: string) => promptModulesService.promotableSnapshot(accountId, packageId) },
    script: { snapshot: (accountId: string, playbookId: string) => scriptPlaybooksService.promotableSnapshot(accountId, playbookId) },
  } satisfies import('../modules/admin/platform-packs.service').PlatformPackSources
  const styleProfileService = new StyleProfileService(
    repositories.styleProfilesRepository,
    repositories.projectRepository,
    repositories.workflowRepositories.definitions,
    styleProfileWorkflowEventPublisher,
    repositories.seriesRepository,
  )
  const styleLibraryService = new StyleLibraryService(
    new DrizzleStyleLibraryRepository(db),
    styleProfileService,
    accessAuthorizer,
    mediaObjectService,
  )
  const agentPlansService = new AgentPlansService(repositories.agentPlansRepository, async (plan, locale) => {
    if (!plan.projectId && !plan.workflowId) throw new HttpError(422, 'ASSET_PLAN_RECOVERY_UNSUPPORTED', 'This plan has no asset scope.')
    const scope = plan.projectId ? { type: 'project' as const, id: plan.projectId }
      : { type: 'workflow' as const, id: plan.workflowId! }
    const assets = await repositories.storyAssetsRepository.listAssets({ accountId: plan.accountId, scope })
    const calls = plan.assistantMessageId && plan.threadId
      ? await repositories.agentLlmCallsRepository.listByMessage({ accountId: plan.accountId, messageId: plan.assistantMessageId, threadId: plan.threadId }) : []
    return recoverAssetPlan({ plan, assets, modelRegistry, locale,
      extractionResponses: calls.filter(call => call.runId === plan.assistantRunId && ['extract.generate', 'extract.repair'].includes(call.stepId))
        .map(call => call.responseText),
    })
  })
  const aiModelFactory = new OpenAiCompatibleChatModelFactory({
    admission: modelAdmission,
    executionLimits: defaultModelExecutionLimits(),
    timeoutMs: apiEnv.aiTimeoutMs,
    structuredOutputMode: apiEnv.scriptAiStructuredOutputMode,
    apiKey: apiEnv.aiApiKey,
    baseUrl: apiEnv.aiBaseUrl,
    model: apiEnv.aiModel,
    providerName: apiEnv.aiProviderName,
  })
  const llmTraceService = new LlmTraceService(repositories.agentLlmCallsRepository, pricingService, billingService, quotaService, objectiveModelBudget)
  const snapshotCanvas = async (accountId: string, workflowId: string) => {
    const workflow = await repositories.workflowRepositories.definitions.findById(workflowId)
    if (!workflow || workflow.accountId !== accountId) {
      return { nodes: [], shotBindings: {} }
    }
    const snapshot = await workflowYjsRoomService.snapshotForWorkflow(workflow)
    return { nodes: snapshot.nodes, shotBindings: snapshot.shotBindings }
  }
  const workflowSnapshotReader = {
    snapshotRuntime: (accountId: string, workflowId: string) => workflowsService.listNodeRuntime(workflowId, accountId),
    snapshotCanvas,
    snapshotNodes: async (accountId: string, workflowId: string) => (await snapshotCanvas(accountId, workflowId)).nodes,
  }
  const compilePreflightService = new CompilePreflightService(
    storyAssetsService,
    storyDocumentsService,
    episodesService,
    episodeAssetsService,
    workflowSnapshotReader,
  )
  const agentModelBindingResolver = new AiChatModelBindingResolver(
    credentialResolver,
    aiModelFactory,
    credentialTransport,
    aiCredentialsService,
    apiEnv.aiTimeoutMs,
    systemSettingsService,
    userModelAdmission,
    quotaService,
    { directory: channelDirectory, runtime: routing, languageModels: languageModelsService, preferences: modelPreferencesService },
  )
  const freeChatCore = createFreeChatCore(db, realtimeBridge, platformPacksService, {
    windowTokens: (model, context) => context
      ? agentModelBindingResolver.contextWindowTokens(context.accountId, model, context.credentialSource)
      : Promise.resolve(undefined),
  })
  platformPacksService.useSources({ ...platformPackSources, freeChat: { snapshot: (accountId, packId) => freeChatCore.presets.promotableSnapshot(accountId, packId) } })
  const chatService = new ChatService(
    repositories.chatRepository,
    mediaObjectService,
    chatEventBus,
    new AgentResponder({
      // The environment switch removes the review entirely; the administrator tunes it at runtime.
      ...(apiEnv.aiQualityReviewEnabled ? { qualityReview: { settings: async () =>
        (await systemSettingsService.resolve('llm').catch(() => undefined))?.qualityReview ?? defaultQualityReviewSettings(),
      enabledFor: (accountId, workflowId) => generationProfileService.qualityReview(accountId, workflowId) } } : {}),
      replyTriage: true,
      agentReasoning: () => ({ turn: tuning().agent.turnReasoningEffort, chain: tuning().agent.chainReasoningEffort }),
      qualityReviewMessageReader: { findMessage: async (accountId, threadId, messageId) => {
        const thread = await repositories.chatRepository.findThreadById(accountId, threadId)
        return thread ? repositories.chatRepository.findMessageById({ threadId, messageId }) : undefined
      } },
      knowledgeRuntime: apiEnv.knowledgeRuntimeEnabled ? knowledgeRuntime : disabledKnowledgeRuntime,
      agentPlansService,
      attachmentReader: new ChatAttachmentReader(mediaObjectService, { attachmentTexts }),
      contextSettingsService: agentContextSettingsService,
      episodeAssetsService,
      episodesService,
      scriptBatchesService,
      generationProfileService,
      storyDocumentsService,
      llmTrace: llmTraceService,
      modelFactory: aiModelFactory,
      modelRegistry,
      projectRepository: repositories.projectRepository,
      promptModulesService,
      storyAssetsRepository: repositories.storyAssetsRepository,
      storyAssetsService,
      styleProfileService,
      styleProfilesRepository: repositories.styleProfilesRepository,
      styleProfileEventPublisher: styleProfileWorkflowEventPublisher,
      scriptBatchReader: scriptBatchesService,
      timeoutMs: apiEnv.aiTimeoutMs,
      workflowSnapshotReader,
      referenceVideos: referenceVideoService,
      mediaViewing,
      languageModelFacts: async modelId => {
        const entry = (await languageModelsService.catalog()).find(model => model.id === modelId)
        return entry ? { ...(entry.vision !== undefined ? { vision: entry.vision } : {}), ...(entry.video !== undefined ? { video: entry.video } : {}) } : undefined
      },
    }, agentModelBindingResolver, (id, purpose) => knowledgeModel.resolveRunModel(id, purpose), id => knowledgeModel.resolveQueryEmbedding(id)),
    {
      assistantRunStaleMs: Math.max(apiEnv.aiTimeoutMs * 2, 60_000),
      attachmentTexts,
      assistantRunTimeoutMs: apiEnv.chatRunTimeoutMs,
      maxConcurrentRuns: () => tuning().chat.maxConcurrentRuns,
      ...freeChatCore.chatOptions,
      ...agentCore.chatOptions,
      conversationRunsPerAccount: () => tuning().chat.freeChatRunsPerAccount,
      ...(realtimeBridge ? { realtime: { bridge: realtimeBridge, liveStreams: new RedisChatLiveStreamStore(realtimeBridge, apiEnv.redisPrefix) } } : {}),
      credentialResolver,
      documentSink: storyDocumentsService,
      operationGuard,
      marketTrials: marketBridge.chatTrials,
      nodeFormContextResolver: new WorkflowNodeFormContextResolver(
        workflowSnapshotReader,
        repositories.workflowRepositories.nodeTasks,
        tasksService,
        mediaObjectService,
      ),
      canvasNodeFacts: new WorkflowCanvasNodeFacts(workflowSnapshotReader, repositories.workflowRepositories.nodeTasks, storyDocumentsService),
      chainAccepts: chainKey => {
        try { return chainRegistry.get(chainKey).definition.accepts ?? ['canvas'] } catch { return undefined }
      },
    },
  )
  // Every conversation choice must be routable under the account's current AI source.
  chatService.useLanguageModelPolicy(modelPreferencesService)

  const market = createMarketModule({
    db,
    settings: marketSettings,
    sources: new Map<MarketKind, MarketPackSource>([
      ['studio', new StudioPackSource(db, repositories.promptModulesRepository)],
      ['script', new ScriptPackSource(db, scriptPlaybooksService)],
    ]),
    membership: membershipReader(db, growthSettingsService),
    media: coverMedia(mediaObjectService),
    risk: riskReader(db),
    sessions: trialSessions(db, { chat: () => chatService }),
  })
  marketBridge.attach({ purchases: market.routes.purchases, trials: market.routes.trials })

  const smsRepository = new DrizzleSmsRepository(db)
  // Also throttles anonymous invitation-code lookups for the invites service built above.
  const authRateLimiter = new AuthRateLimiter(smsRepository)
  const altcha = apiEnv.sms.secret ? new AltchaCaptchaService(smsRepository, apiEnv.sms.secret) : undefined
  const aliyunCaptcha = aliyunReady ? new AliyunSmsCaptchaVerifier({
    accessKeyId: apiEnv.smsCaptcha.accessKeyId!, accessKeySecret: apiEnv.smsCaptcha.accessKeySecret!,
    sceneId: apiEnv.smsCaptcha.sceneId!, region: apiEnv.smsCaptcha.region,
  }) : undefined
  const smsService = smsReady ? new SmsService(smsRepository,
    new AliyunSmsSender({
      accessKeyId: apiEnv.sms.accessKeyId!, accessKeySecret: apiEnv.sms.accessKeySecret!,
      signName: apiEnv.sms.signName!, templateCode: apiEnv.sms.templateCode!,
    }),
    { ...apiEnv.sms, secret: apiEnv.sms.secret! },
    { verify: async (token, client) => {
      const provider = (await authPolicyService.get()).captchaProvider
      return provider === 'altcha' ? (await altcha?.verify(token, client)) ?? false
        : provider === 'aliyun' ? (await aliyunCaptcha?.verify(token)) ?? false : true
    } },
    undefined,
    appLogger,
    authPolicyService,
  ) : undefined
  const accountsService = new AccountsService(accountsRepository, {
    onAccountCreated: (accountId) => assetLibraryService.seedAccount(accountId),
    onUserRegistered: async ({ accountId, userId, inviteCode, inviteChannel, phoneVerified, client }) => {
      // Recorded first: the avatar is re-derivable, an invitation is not.
      if (inviteCode && growthSettingsService.enabled()) {
        await invitesService.onRegistered({ accountId, userId, inviteCode, inviteChannel, phoneVerified: phoneVerified ?? false, ipAddress: client?.ipAddress })
      }
      await membershipCommerceService.grantTrial(accountId)
      await accountManagementService.ensureGeneratedAvatar({ accountId, userId })
    },
    onPhoneVerified: async ({ userId }) => { if (growthSettingsService.enabled()) await invitesService.onPhoneVerified(userId) },
    invitationsEnabled: () => growthSettingsService.enabled(),
  }, appLogger, securityService, apiEnv.authConfig, smsService, authRateLimiter, authPolicyService, altcha, repositories.adminImpersonationRepository)
  const freeChat = freeChatCore.attach({ runtime: chatService, accounts: accountsService, operationGuard })
  const productHelp = createProductHelp({
    db, accounts: accountsService, credentials: credentialResolver, bindings: agentModelBindingResolver,
    platformSettings: platformSettingsService, systemSettings: systemSettingsService, channels: channelDirectory,
    languageModels: languageModelsService, pricing: pricingService, billing: billingService, quota: quotaService,
    guard: operationGuard, media: mediaObjectService,
  })
  const mediaCompositions = new MediaCompositionsService(new DrizzleMediaCompositionsRepository(db), mediaObjectService, { observers: [agentCore.onCompositionSettled], scratch })
  const mediaPreviews = new MediaPreviewService({ db, media: mediaObjectService, scratch, guard: operationGuard })
  prepareMediaDuration = async (accountId, id) => {
    const media = await mediaObjectService.getReadyMediaObject(accountId,id)
    return media.kind==='audio' ? (await mediaViewing.audio(accountId,id)).durationMs : mediaPreviews.duration(accountId, id)
  }
  const agents = agentCore.attach({
    executionMode: executionRollout(apiEnv.agentExecutionRollout, apiEnv.nodeEnv),
    isolatedWatch: watchRollout(apiEnv.agentWatchRollout),
    db, chat: chatService, chatRepository: repositories.chatRepository, accounts: accountsService, operationGuard,
    projects: projectsService, episodes: episodesService, documents: storyDocumentsService, assets: storyAssetsService, episodeAssets: episodeAssetsService,
    styles: styleProfileService, plans: agentPlansService, workflows: workflowsService,
    workflowDefinitions: repositories.workflowRepositories.definitions, canvasRooms: workflowYjsRoomService,
    editing,
    ensurePreviews: (accountId, userId, workflowId, ids) => mediaPreviews.ensure(accountId, userId, workflowId, ids),
    tasks: tasksService, compositions: mediaCompositions, generationProfiles: generationProfileService, modelRegistry,
    imageBindings: storyAssetImageSyncStore,
    references: referenceVideoService,
    imageCandidates: storyAssetImageSyncService,
    measureAudio:(accountId,id)=>mediaViewing.audio(accountId,id),
    mediaDuration: async (accountId, mediaObjectId) => (await mediaObjectService.getReadyMediaObject(accountId, mediaObjectId).catch(() => undefined))?.durationSeconds,
    generationAccess: async (accountId, capability, provider, model) => {
      try { await credentialResolver.resolveActive({ accountId, capability, provider, model }); return undefined }
      catch (error) { return error instanceof HttpError ? error.code : undefined }
    },
  })
  const adminUsersService = new AdminUsersService(
    repositories.adminUsersRepository,
    billingService,
    {
      defaultQuotaBytes: accountManagementService.defaultStorageQuotaBytes,
      lifecycle: storageLifecycleService,
      readOverview: (accountId) => accountManagementService.getStorageOverviewForAccount(accountId),
      readQuotaWithoutOverride: (accountId) => accountManagementService.getStorageQuotaWithoutOverride(accountId),
      repository: repositories.adminStorageRepository,
    },
    securityService,
  )
  const adminTasksService = new AdminTasksService(repositories.adminTasksRepository, mediaObjectService)
  const adminImpersonationService = new AdminImpersonationService(
    repositories.adminImpersonationRepository,
    repositories.adminUsersRepository,
    securityService,
  )
  // The price book reads the registry and the resolved LLM configuration rather
  // than a list of its own, so what an operator can price is exactly what the
  // runtime can run and charge for.
  const adminPricingService = new AdminPricingService(
    repositories.adminPricingRepository,
    new PlatformPriceableModelSource(modelRegistry, {
      // The configured models, and every catalogue model the platform offers people to pick.
      listModelIds: async () => {
        const config = await systemSettingsService.resolve('llm')
        const offered = (await languageModelsService.catalog()).filter(model => model.enabled && model.platform).map(model => model.id)
        return llmModelIdsFrom(await systemSettingsService.listModelOptions(), [
          config.chatModel,
          config.mainModel,
          config.fastModel,
          config.judgeModel,
          ...offered,
          // The help assistant's embedding model is billed per query in credits, so it is priced here too.
          await productHelp.embeddingModel().catch(() => undefined),
        ])
      },
      resolveProviderName: async () => (await systemSettingsService.resolve('llm')).providerName,
      displayNames: async () => new Map((await languageModelsService.catalog()).flatMap(model => model.displayName ? [[model.id, model.displayName] as const] : [])),
    }, knowledgeModel),
    pricingService,
    securityService,
  )

  const studioWorkbenchService = new StudioWorkbenchService(repositories.seriesRepository, scriptBatchesService, repositories.chatRepository, styleProfileService, episodesService)
  const studioOperationsService = new StudioOperationsService(repositories.seriesRepository, scriptBatchesService, chatService, repositories.chatRepository, studioWorkbenchService)

  return {
    // Rooms and background work are already closed: stop cross-replica delivery with the pool.
    closeDatabase: timeout => { realtimeBridge?.close(); return db.$client.end({ timeout }) },
    abortScriptCalls: () => scriptModelGateway.abort(),
    studioOperationsService,
    platformChannelsService,
    mediaReview: { bindings: mediaReviewBindingsService, availability: realPersonAvailabilityService, engine: mediaReviewEngine },
    languageModelsService,
    platformLanguageModelsService,
    modelPreferencesService,
    languageModelMediaProbe: (accountId, model, kind) => agentModelBindingResolver.probeMedia(accountId, model, kind),
    routing: {
      start: () => { channelHealth.start(); channelDirectory.start() },
      stop: () => { channelHealth.stop(); channelDirectory.stop() },
    },
    studioWorkbenchService,
    accessAuthorizer,
    collaborationResourceAccess,
    accountManagementService,
    accountsService,
    adminTasksService,
    platformPacksService,
    adminImpersonationService,
    adminPricingService,
    adminUsersService,
    authPolicyService,
    aiCredentialsService,
    agentChainsService: new AgentChainsService(),
    agentPlansService,
    assetLibraryService,
    billingService,
    chatEventBus,
    chatService,
    collaborationService,
    generationProfileService,
    agentContextSettingsService,
    compilePreflightService,
    llmTraceService,
    promptModulesService,
    styleProfileService,
    styleLibraryService,
    mediaObjectService,
    modelCatalogService,
    operationGuard,
    episodeAssetsService,
    episodeExportService,
    episodesService,
    projectsService,
    platformSettingsService,
    systemSettingsService,
    accountGenerationDefaultsService,
    moguReferralService,
    runtimeTuningService,
    growth: { membershipImports: new MembershipImportService(new DrizzleMembershipImportRepository(db), id => quotaService.forget(id)), analytics: new GrowthAnalyticsService(new DrizzleGrowthAnalyticsRepository(db)), settings: growthSettingsService, quota: quotaService, invites: invitesService, membership: membershipService, commerce: membershipCommerceService },
    vouchers: voucherService,
    userActivityService: new UserActivityService(new DrizzleUserActivityRepository(db)),
    payments: { methods: paymentMethodsService, service: paymentsService },
    market,
    freeChat,
    productHelp,
    agents,
    mediaCompositions,
    mediaPreviews,
    referenceVideos: referenceVideoService,
    creditTopUp: creditTopUpService,
    community: communityService,
    workspacePromotions: workspacePromotionsService,
    securityService,
    scriptBatchesService,
    screenwritingServices,
    storyAssetImageSyncService,
    storyAssetsService,
    storyDocumentsService,
    storage,
    storageLifecycleService,
    tasksService,
    knowledgeModelProfilesService,
    knowledgeIngestionService,
    knowledgeExtractionService,
    knowledgeLabService,
    knowledgePublicationService,
    knowledgeUsageService,
    knowledgeWorker,
    knowledgeModel,
    knowledgeCalls,
    knowledgeAdminService,
    knowledgeGraphService,
    trustProxyHeaders: apiEnv.trustProxyHeaders,
    trustedProxyHops: apiEnv.trustedProxyHops,
    workflowEventBus,
    workflowYjsRoomService,
    workflowsService,
  }
}
