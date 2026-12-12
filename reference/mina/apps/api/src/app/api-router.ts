import { createMembershipImportRoutes } from '../modules/growth/membership-import.routes'
import type { MembershipImportService } from '../modules/growth/membership-import.service'
import { createGrowthAnalyticsRoutes } from '../modules/growth/growth-analytics.routes'
import type { GrowthAnalyticsService } from '../modules/growth/growth-analytics.service'
import { createUserActivityRoutes } from '../modules/user-activity/user-activity.routes'
import type { UserActivityService } from '../modules/user-activity/user-activity.service'
import type { MoguReferralService } from '../modules/ai-upstreams/mogu-referral.service'
import { createAdminMoguReferralRoutes, createMoguPortalRoutes } from '../modules/ai-upstreams/mogu-referral.routes'
import type { AccountGenerationDefaultsService } from '../modules/system-settings/account-generation-defaults.service'
import { createAccountGenerationDefaultsRoutes } from '../modules/system-settings/account-generation-defaults.routes'
import type { ModelPreferencesService } from '../modules/language-models/model-preferences.service'
import type { KnowledgeLabService } from '../modules/knowledge/knowledge-lab.service'
import type { KnowledgePublicationService } from '../modules/knowledge/knowledge-publication.service'
import type { KnowledgeModelProfilesService } from '../modules/knowledge/knowledge-model-profiles.service'
import type { KnowledgeIngestionService } from '../modules/knowledge/knowledge-ingestion.service'
import type { KnowledgeExtractionService } from '../modules/knowledge/knowledge-extraction.service'
import type { KnowledgeUsageService } from '../modules/knowledge/knowledge-usage.service'
import type { KnowledgeGraphService } from '../modules/knowledge/knowledge-graph.service'
import { createStudioRoutes } from '../modules/series/studio.routes'
import { createKnowledgeAdminRoutes } from '../modules/knowledge/knowledge-admin.routes'
import type { KnowledgeAdminService } from '../modules/knowledge/knowledge-admin.service'
import type { StudioOperationsService } from '../modules/series/studio-operations.service'
import type { StudioWorkbenchService } from '../modules/series/studio-workbench.service'
import { createSystemSettingsRoutes } from '../modules/system-settings/system-settings.routes'
import type { PlatformChannelsService } from '../modules/ai-routing/platform-channels.service'
import type { SystemSettingsService } from '../modules/system-settings/system-settings.service'
import type { RuntimeTuningService } from '../modules/system-settings/runtime-tuning.service'
import { createAdminAuthRoutes } from '../modules/admin/admin-auth.routes'
import type { AdminImpersonationService } from '../modules/admin/admin-impersonation.service'
import { createAdminPricingRoutes } from '../modules/admin/admin-pricing.routes'
import type { AdminPricingService } from '../modules/admin/admin-pricing.service'
import type { AuthPolicyService } from '../modules/security/auth-policy.service'
import { createAccountGrowthRoutes, createAdminGrowthRoutes, createPublicInviteRoutes, type GrowthRouteServices } from '../modules/growth/growth.routes'
import type { PaymentMethodsService } from '../modules/payments/payment-methods.service'
import { createAdminPaymentRoutes, createPaymentNotifyRoutes } from '../modules/payments/payments.routes'
import type { PaymentsService } from '../modules/payments/payments.service'
import { Hono } from 'hono'
import { createAdminMarketRoutes } from '../modules/market/admin-market.routes'
import { createMarketRoutes } from '../modules/market/market.routes'
import type { MarketModule } from './market-composition'
import type { FreeChatModule } from './free-chat-composition'
import type { AgentModule } from './agent-composition'
import { createMediaCompositionRoutes } from '../modules/media-compose/media-compositions.routes'
import type { MediaCompositionsService } from '../modules/media-compose/media-compositions.service'
import { createReferenceVideoRoutes } from '../modules/reference-video/reference-video.routes'
import type { StoryAssetImageSyncService } from '../modules/story-assets/story-asset-image-sync.service'
import type { ReferenceVideoService } from '../modules/reference-video/reference-video.service'
import { createAdminCreditTopUpRoutes, createCreditTopUpRoutes } from '../modules/billing/credit-top-up.routes'
import type { CreditTopUpService } from '../modules/billing/credit-top-up.service'
import { createAdminVoucherRoutes, createVoucherRoutes } from '../modules/growth/voucher.routes'
import type { VoucherService } from '../modules/growth/voucher.service'
import { createAdminCommunityRoutes, createCommunityRoutes } from '../modules/community/community.routes'
import type { CommunityService } from '../modules/community/community.service'
import type { ProductHelpModule } from './product-help-composition'
import { createAdminWorkspacePromotionsRoutes, createWorkspacePromotionsRoutes } from '../modules/workspace-promotions/workspace-promotions.routes'
import type { WorkspacePromotionsService } from '../modules/workspace-promotions/workspace-promotions.service'

import { createAccountManagementRoutes } from '../modules/accounts/account-management.routes'
import type { AccountManagementService } from '../modules/accounts/account-management.service'
import { createAccountsRoutes } from '../modules/accounts/accounts.routes'
import type { AccountsService } from '../modules/accounts/accounts.service'
import { createAdminRoutes } from '../modules/admin/admin.routes'
import type { AdminTasksService } from '../modules/admin/admin-tasks.service'
import type { PlatformPacksService } from '../modules/admin/platform-packs.service'
import type { AdminUsersService } from '../modules/admin/admin-users.service'
import { createAgentRoutes } from '../modules/agent/agent.routes'
import type { AgentChainsService } from '../modules/agent/services/agent-chains.service'
import type { AgentPlansService } from '../modules/agent/services/agent-plans.service'
import type { GenerationProfileService } from '../modules/agent/services/generation-profile.service'
import type { LlmTraceService } from '../modules/agent/services/llm-trace.service'
import type { PromptModulesService } from '../modules/agent/services/prompt-modules.service'
import type { AgentContextSettingsService } from '../modules/agent/services/context-settings.service'
import type { CompilePreflightService } from '../modules/agent/services/compile-preflight.service'
import type { StyleProfileService } from '../modules/agent/services/style-profile.service'
import { createStyleLibraryRoutes } from '../modules/style-library/style-library.routes'
import type { StyleLibraryService } from '../modules/style-library/style-library.service'
import { createAssetLibraryRoutes } from '../modules/assets/asset-library.routes'
import type { AssetLibraryService } from '../modules/assets/asset-library.service'
import { createBillingRoutes } from '../modules/billing/billing.routes'
import type { BillingService } from '../modules/billing/billing.service'
import { createChatRoutes } from '../modules/chat/chat.routes'
import type { ChatEventBus } from '../modules/chat/chat-event-bus'
import type { ChatService } from '../modules/chat/chat.service'
import { createCollaborationRoutes } from '../modules/collaboration/collaboration.routes'
import type { AccessAuthorizer } from '../modules/collaboration/access-authorizer'
import type { CollaborationService } from '../modules/collaboration/collaboration.service'
import type { CollaborationResourceAccess } from '../modules/collaboration/resource-access'
import { createHealthRoutes } from '../modules/health/health.routes'
import { createAiCredentialsRoutes } from '../modules/ai-credentials/ai-credentials.routes'
import { createAdminMediaReviewRoutes, createMediaReviewRoutes } from '../modules/media-review/media-review.routes'
import { createAdminLanguageModelRoutes, createLanguageModelRoutes, type LanguageModelMediaProbe } from '../modules/language-models/language-models.routes'
import type { LanguageModelsService } from '../modules/language-models/language-models.service'
import type { PlatformLanguageModelsService } from '../modules/language-models/platform-language-models.service'
import type { MediaReviewServices } from './dependencies'
import type { AiCredentialsService } from '../modules/ai-credentials/ai-credentials.service'
import { createPlatformSettingsRoutes } from '../modules/ai-credentials/platform-settings.routes'
import type { PlatformSettingsService } from '../modules/ai-credentials/platform-settings.service'
import { createMediaRoutes } from '../modules/media/media.routes'
import type { MediaObjectService } from '../modules/media/media-object.service'
import { createProjectsRoutes } from '../modules/projects/projects.routes'
import type { ProjectsService } from '../modules/projects/projects.service'
import type { OperationGuard } from '../modules/security/operation-guard'
import { createAccountStorageRoutes } from '../modules/storage/account-storage.routes'
import type { StorageLifecycleService } from '../modules/storage/storage-lifecycle.service'
import { createScreenwritingRoutes, type ScreenwritingRouteServices } from '../modules/screenwriting/screenwriting.routes'
import { createStoryAssetsRoutes } from '../modules/story-assets/story-assets.routes'
import { createSeriesRoutes } from '../modules/series/series.routes'
import type { StoryAssetsService } from '../modules/story-assets/story-assets.service'
import type { TaskModelCatalogService } from '../modules/tasks/models/model-catalog.service'
import { createTasksRoutes } from '../modules/tasks/tasks.routes'
import { createWorkflowRunsRoutes } from '../modules/workflows/workflow-runs.routes'
import { createWorkflowCollaborationRoutes } from '../modules/workflows/workflow-collaboration.routes'
import { createWorkflowEventsRoutes } from '../modules/workflows/workflow-events.routes'
import { createWorkflowsRoutes } from '../modules/workflows/workflows.routes'
import type { WorkflowEventBus } from '../modules/workflows/workflow-event-bus'
import type { WorkflowYjsRoomService } from '../modules/workflows/collaboration/workflow-yjs-room.service'
import type { TasksService } from '../modules/tasks/tasks.service'
import type { WorkflowsService } from '../modules/workflows/workflows.service'
import type { EpisodeAssetsService } from '../modules/series/episode-assets.service'
import type { EpisodesService } from '../modules/series/episodes.service'
import type { StoryDocumentsService } from '../modules/series/story-documents.service'
import type { ScriptBatchesService } from '../modules/series/script-batches.service'
import type { EpisodeExportService } from '../modules/series/episode-export.service'

export interface ApiRouterDependencies {
  knowledgeModelProfilesService?: KnowledgeModelProfilesService
  knowledgeIngestionService?: KnowledgeIngestionService
  knowledgeExtractionService?: KnowledgeExtractionService
  knowledgeLabService?: KnowledgeLabService
  knowledgePublicationService?: KnowledgePublicationService
  knowledgeUsageService?: KnowledgeUsageService
  knowledgeAdminService?: KnowledgeAdminService
  knowledgeGraphService?: KnowledgeGraphService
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
  assetLibraryService: AssetLibraryService
  billingService: BillingService
  chatEventBus: ChatEventBus
  chatService: ChatService
  collaborationService: CollaborationService
  agentChainsService: AgentChainsService
  agentPlansService: AgentPlansService
  generationProfileService: GenerationProfileService
  agentContextSettingsService: AgentContextSettingsService
  compilePreflightService: CompilePreflightService
  llmTraceService: LlmTraceService
  promptModulesService: PromptModulesService
  styleProfileService: StyleProfileService
  styleLibraryService?: StyleLibraryService
  mediaObjectService: MediaObjectService
  modelCatalogService: TaskModelCatalogService
  operationGuard: OperationGuard
  episodeAssetsService: EpisodeAssetsService
  episodesService: EpisodesService
  projectsService: ProjectsService
  accountGenerationDefaultsService?: AccountGenerationDefaultsService
  systemSettingsService?: SystemSettingsService
  platformChannelsService?: PlatformChannelsService
  /** 真人素材备案; the routes are absent without it. */
  mediaReview?: Pick<MediaReviewServices, 'bindings' | 'availability'>
  /** The language-model catalogue; the routes are absent without it. */
  languageModelsService?: LanguageModelsService
  platformLanguageModelsService?: PlatformLanguageModelsService
  modelPreferencesService?: ModelPreferencesService
  languageModelMediaProbe?: LanguageModelMediaProbe
  /** Membership quotas and invitations; the routes are absent without it. */
  growth?: Omit<GrowthRouteServices, 'readUser'> & { analytics?: GrowthAnalyticsService; membershipImports?: MembershipImportService }
  userActivityService?: UserActivityService
  payments?: { methods: PaymentMethodsService; service: PaymentsService }
  market?: MarketModule
  /** Free chat (docs/design/free-chat); the routes are absent without it. */
  freeChat?: FreeChatModule
  /** Agents (docs/design/agent-plaza); the routes are absent without it. */
  agents?: AgentModule
  mediaCompositions?: MediaCompositionsService
  referenceVideos?: ReferenceVideoService
  storyAssetImageSyncService?: Pick<StoryAssetImageSyncService, 'candidates' | 'adopt'>
  creditTopUp?: CreditTopUpService
  vouchers?: VoucherService
  /** The community page's channels; the routes are absent without it. */
  community?: CommunityService
  /** The help assistant (docs/design/assistants/02); the routes are absent without it. */
  productHelp?: ProductHelpModule
  workspacePromotions?: WorkspacePromotionsService
  runtimeTuningService?: RuntimeTuningService
  moguReferralService?: MoguReferralService
  platformSettingsService?: PlatformSettingsService
  storageLifecycleService: StorageLifecycleService
  storyAssetsService: StoryAssetsService
  storyDocumentsService: StoryDocumentsService
  scriptBatchesService: ScriptBatchesService
  studioOperationsService?: StudioOperationsService
  studioWorkbenchService?: StudioWorkbenchService
  screenwritingServices: ScreenwritingRouteServices
  tasksService: TasksService
  workflowEventBus: WorkflowEventBus
  workflowYjsRoomService: WorkflowYjsRoomService
  workflowsService: WorkflowsService
  episodeExportService: EpisodeExportService
}

export const createApiRouter = ({
  knowledgeModelProfilesService,
  knowledgeIngestionService,
  knowledgeExtractionService,
  knowledgeLabService,
  knowledgePublicationService,
  knowledgeUsageService,
  knowledgeAdminService,
  knowledgeGraphService,
  accessAuthorizer,
  collaborationResourceAccess,
  accountManagementService,
  accountsService,
  adminImpersonationService,
  adminPricingService,
  adminTasksService,
  platformPacksService,
  adminUsersService,
  authPolicyService,
  aiCredentialsService,
  assetLibraryService,
  billingService,
  chatEventBus,
  chatService,
  collaborationService,
  agentChainsService,
  agentPlansService,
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
  episodesService,
  projectsService,
  accountGenerationDefaultsService,
  systemSettingsService,
  platformChannelsService,
  mediaReview,
  languageModelsService,
  platformLanguageModelsService,
  modelPreferencesService,
  languageModelMediaProbe,
  runtimeTuningService,
  growth,
  userActivityService,
  payments,
  market,
  freeChat,
  agents,
  mediaCompositions,
  referenceVideos,
  storyAssetImageSyncService,
  creditTopUp,
  vouchers,
  community,
  productHelp,
  workspacePromotions,
  platformSettingsService,
  moguReferralService,
  storageLifecycleService,
  storyAssetsService,
  storyDocumentsService,
  scriptBatchesService,
  studioOperationsService,
  studioWorkbenchService,
  screenwritingServices,
  tasksService,
  workflowEventBus,
  workflowYjsRoomService,
  workflowsService,
  episodeExportService,
}: ApiRouterDependencies): Hono => {
  const router = new Hono()
    .basePath('/api')
    .route('/account/storage', createAccountStorageRoutes(storageLifecycleService, accountsService))
    .route('/account', createAccountManagementRoutes(accountManagementService, accountsService, accessAuthorizer, billingService, operationGuard))
    .route('/admin/pricing', createAdminPricingRoutes(adminPricingService, accountsService))
    .route('/admin', createAdminRoutes(adminUsersService, accountsService, adminTasksService, platformPacksService, adminImpersonationService))
    .route('/agent', createAgentRoutes(agentChainsService, agentPlansService, generationProfileService, agentContextSettingsService, promptModulesService, styleProfileService, accountsService, accessAuthorizer, compilePreflightService))
    .route('/auth', createAccountsRoutes(accountsService))
    .route('/assets', createAssetLibraryRoutes(assetLibraryService, accountsService, operationGuard))
    .route('/billing', createBillingRoutes(billingService, accountsService))
    .route('/chat', createChatRoutes(chatService, chatEventBus, accountsService, accessAuthorizer, llmTraceService, agentPlansService, operationGuard))
    .route('/collab', createCollaborationRoutes(collaborationService, accountsService))
    .route('/health', createHealthRoutes())
    .route('/', createMediaRoutes(mediaObjectService, accountsService, accessAuthorizer, collaborationResourceAccess, operationGuard))
    .route('/projects', createProjectsRoutes(projectsService, accountsService, accessAuthorizer))
    .route('/', createStoryAssetsRoutes(storyAssetsService, accountsService, storyAssetImageSyncService))
    .route('/', studioWorkbenchService && studioOperationsService ? createStudioRoutes(studioWorkbenchService, studioOperationsService, accountsService, accessAuthorizer) : new Hono())
    .route('/', createSeriesRoutes(episodesService, storyDocumentsService, scriptBatchesService, episodeAssetsService, accountsService, accessAuthorizer, episodeExportService))
    .route('/', createScreenwritingRoutes(screenwritingServices, accountsService, operationGuard))
    .route('/tasks', createTasksRoutes(tasksService, modelCatalogService, accountsService, collaborationResourceAccess, operationGuard))
    .route('/workflows', createWorkflowsRoutes(workflowsService, accountsService, accessAuthorizer, operationGuard, episodeExportService))
    .route('/workflows', createWorkflowCollaborationRoutes(workflowsService, accountsService, accessAuthorizer, workflowYjsRoomService))
    .route('/workflows', createWorkflowEventsRoutes(workflowEventBus, accessAuthorizer, accountsService))
    .route('/workflow-runs', createWorkflowRunsRoutes(workflowsService, accountsService, accessAuthorizer))

  if (knowledgeAdminService) router.route('/admin/knowledge', createKnowledgeAdminRoutes(knowledgeAdminService, accountsService, knowledgeGraphService, knowledgeModelProfilesService, knowledgeIngestionService, knowledgeExtractionService, knowledgeUsageService, knowledgePublicationService, knowledgeLabService))
  if (styleLibraryService) router.route('/style-library', createStyleLibraryRoutes(styleLibraryService, accountsService, accessAuthorizer))
  if (growth) {
    const services: GrowthRouteServices = { ...growth, readUser: async (actor, userId) => (await adminUsersService.getUserDetail(actor, userId)).user }
    router.route('/account', createAccountGrowthRoutes(services, accountsService))
    router.route('/admin/growth', createAdminGrowthRoutes(services, accountsService))
    if (growth.membershipImports) router.route('/admin/growth/membership-import', createMembershipImportRoutes(growth.membershipImports, accountsService))
    if (growth.analytics) router.route('/admin/growth', createGrowthAnalyticsRoutes(growth.analytics, accountsService))
    router.route('/invites', createPublicInviteRoutes(services))
  }
  if (userActivityService) router.route('/admin/user-activity', createUserActivityRoutes(userActivityService, accountsService))
  if (userActivityService) router.route('/user-activity', createUserActivityRoutes(userActivityService, accountsService, true))
  if (freeChat) router.route('/free-chat', freeChat.routes)
  if (agents) router.route('/agents', agents.routes)
  if (mediaCompositions) router.route('/media-compositions', createMediaCompositionRoutes(mediaCompositions, accountsService))
  if (referenceVideos) router.route('/references', createReferenceVideoRoutes(referenceVideos, accountsService))
  if (market) {
    router.route('/market', createMarketRoutes(market.routes, accountsService))
    router.route('/admin/market', createAdminMarketRoutes(market.admin, accountsService))
  }
  if (creditTopUp) {
    router.route('/billing/credits', createCreditTopUpRoutes(creditTopUp, accountsService))
    router.route('/admin/billing/credit-top-up', createAdminCreditTopUpRoutes(creditTopUp, accountsService))
  }
  if (vouchers) {
    router.route('/vouchers', createVoucherRoutes(vouchers, accountsService))
    router.route('/admin/vouchers', createAdminVoucherRoutes(vouchers, accountsService))
  }
  if (community) {
    router.route('/community', createCommunityRoutes(community))
    router.route('/admin/community', createAdminCommunityRoutes(community, accountsService))
  }
  if (productHelp) {
    router.route('/help', productHelp.routes)
    router.route('/admin/help', productHelp.adminRoutes)
  }
  if (workspacePromotions) {
    router.route('/workspace-promotions', createWorkspacePromotionsRoutes(workspacePromotions, accountsService))
    router.route('/admin/workspace-promotions', createAdminWorkspacePromotionsRoutes(workspacePromotions, accountsService))
  }
  if (payments) {
    router.route('/payments/notify', createPaymentNotifyRoutes(payments.service))
    router.route('/admin/payments', createAdminPaymentRoutes(payments.methods, payments.service, accountsService))
  }
  if (moguReferralService) {
    router.route('/ai-upstreams/mogu/portal', createMoguPortalRoutes(moguReferralService, accountsService))
    router.route('/admin/ai-upstreams/mogu', createAdminMoguReferralRoutes(moguReferralService, accountsService))
  }
  if (accountGenerationDefaultsService) router.route('/admin/system-settings/account-generation-defaults', createAccountGenerationDefaultsRoutes(accountGenerationDefaultsService, accountsService))
  if (systemSettingsService && runtimeTuningService && platformChannelsService) router.route('/admin/system-settings', createSystemSettingsRoutes(systemSettingsService, accountsService, runtimeTuningService, platformChannelsService))
  if (authPolicyService) router.route('/admin/auth', createAdminAuthRoutes(authPolicyService, accountsService))
  if (aiCredentialsService) {
    router.route('/account/ai-credentials', createAiCredentialsRoutes(aiCredentialsService, accountsService))
  }
  if (mediaReview) {
    router.route('/media-review', createMediaReviewRoutes(mediaReview.bindings, mediaReview.availability, accountsService))
    router.route('/admin/media-review', createAdminMediaReviewRoutes(mediaReview.bindings, accountsService))
  }
  if (languageModelsService) {
    router.route('/language-models', createLanguageModelRoutes(languageModelsService, accountsService, platformLanguageModelsService, modelPreferencesService, languageModelMediaProbe))
    router.route('/admin/language-models', createAdminLanguageModelRoutes(languageModelsService, accountsService))
  }
  if (platformSettingsService) {
    router.route('/platform/ai-settings', createPlatformSettingsRoutes(platformSettingsService, accountsService, async actor => ({
      ...(growth ? { growthEnabled: growth.settings.enabled() } : {}),
      ...(market ? { marketEnabled: market.enabled() } : {}),
      ...(creditTopUp ? { creditsVisible: (await creditTopUp.creditsAccess(actor.accountId)).visible } : {}),
      ...(community ? { communityVisible: community.visible() } : {}),
    })))
  }
  return router
}
