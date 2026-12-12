import { AccountGenerationDefaultsService } from '../modules/system-settings/account-generation-defaults.service'
import { StudioOperationsService } from '../modules/series/studio-operations.service'
import { StudioWorkbenchService } from '../modules/series/studio-workbench.service'
import type { AuthConfig } from '@mina/contracts/modules/accounts'
import type { SmsService } from '../modules/accounts/sms/sms.service'
import { AuthRateLimiter } from '../modules/accounts/sms/auth-rate-limiter'
import { FakeSmsRepository } from './doubles/accounts/fake-sms.repository'
import { createApp } from '../app/create-app'
import { AesGcmSecretBox,parseSecretKeyring } from '../lib/crypto/secret-box'
import { AccountManagementService } from '../modules/accounts/account-management.service'
import { AccountsService } from '../modules/accounts/accounts.service'
import { AdminImpersonationService } from '../modules/admin/admin-impersonation.service'
import { AdminPricingService } from '../modules/admin/admin-pricing.service'
import { PlatformPriceableModelSource } from '../modules/admin/priceable-models'
import { AdminTasksService } from '../modules/admin/admin-tasks.service'
import { PlatformPacksService } from '../modules/admin/platform-packs.service'
import { FakePlatformPacksRepository } from './doubles/admin/fake-platform-packs.repository'
import { AdminUsersService } from '../modules/admin/admin-users.service'
import { MediaObjectService } from '../modules/media/media-object.service'
import { BillingService } from '../modules/billing/billing.service'
import { InMemoryChatEventBus } from '../modules/chat/chat-event-bus'
import { ChatService, type LanguageModelChoicePolicy } from '../modules/chat/chat.service'
import { FakeAttachmentTextRepository } from './doubles/media/fake-attachment-text.repository'
import type { AssistantChatResponder } from '../modules/chat/assistant-responder'
import { PricingService } from '../modules/pricing/pricing.service'
import type { PricingRule } from '@mina/contracts/modules/pricing'
import { TaskConfigAssembler } from '../modules/tasks/config/task-config-assembler'
import { TaskModelCatalogService } from '../modules/tasks/models/model-catalog.service'
import { ModelRegistry } from '../modules/tasks/models/model-registry'
import { ProviderRouter } from '../modules/tasks/routing/provider-router'
import { registerTaskModels } from '../modules/tasks/models/register-models'
import { OutputPostProcessor } from '../modules/tasks/output/output-post-processor'
import { TaskOutputFinalizer } from '../modules/tasks/output/task-output-finalizer'
import { DeterministicVideoFrameGenerator } from '../modules/tasks/output/video-frame-generator'
import { MediaResolvingTaskProvider } from '../modules/tasks/providers/media-resolving-task-provider'
import { ProviderMediaUrlResolver } from '../modules/tasks/providers/provider-media-url-resolver'
import { TasksService } from '../modules/tasks/tasks.service'
import { WorkflowMediaResolver } from '../modules/workflows/media/workflow-media-resolver'
import { InMemoryWorkflowEventBus } from '../modules/workflows/workflow-event-bus'
import { BusWorkflowRunEventPublisher } from '../modules/workflows/workflow-run-event-publisher'
import { WorkflowsService } from '../modules/workflows/workflows.service'
import { WorkflowNodeFormContextResolver } from '../modules/workflows/node-form-context-resolver'
import {
FakeAssetLibraryRepository,
FakeAccountsRepository,
FakeAiCredentialsRepository,
FakeAgentPlansRepository,
FakeBillingRepository,
FakeChatRepository,
FakeCollaborationRepository,
FakeGenerationProfilesRepository,
FakePromptModulesRepository,
FakeMediaObjectRepository,
FakeObjectStorage,
FakePricingRepository,
FakePlatformSettingsRepository,
FakeProjectRepository,
FakeProductionLifecycleRepository,
FakeSecurityRepository,
FakeScreenwritingPlaybooksRepository,
FakeScreenwritingRepository,
FakeScreenwritingRuntimeRepository,
FakeStoryAssetsRepository,
FakeTaskEventLog,
FakeTaskRepository,
FakeWorkflowDefinitionRepository,
FakeWorkflowNodeTaskRepository,
FakeWorkflowPreviewRepository,
FakeWorkflowRunEventLog,
FakeWorkflowRunRepository,
FakeWorkflowYjsRepository,
} from './doubles'
import { FakeAdminImpersonationRepository } from './doubles/admin/fake-admin-impersonation.repository'
import { FakeAdminPricingRepository } from './doubles/admin/fake-admin-pricing.repository'
import { FakeAdminStorageRepository } from './doubles/admin/fake-admin-storage.repository'
import { FakeStorageRepository } from './doubles/storage/fake-storage.repository'
import { StorageLifecycleService } from '../modules/storage/storage-lifecycle.service'
import { FakeAdminTasksRepository } from './doubles/admin/fake-admin-tasks.repository'
import { FakeAdminUsersRepository } from './doubles/admin/fake-admin-users.repository'
import { WorkflowYjsRoomService } from '../modules/workflows/collaboration/workflow-yjs-room.service'
import { CollaborationAccessAuthorizer } from '../modules/collaboration/access-authorizer'
import { CollaborationService } from '../modules/collaboration/collaboration.service'
import { CollaborationResourceAccess } from '../modules/collaboration/resource-access'
import { BusCollaborationAccessChangePublisher } from '../modules/collaboration/collaboration-access-event-publisher'
import { ProjectsService } from '../modules/projects/projects.service'
import { AssetLibraryService } from '../modules/assets/asset-library.service'
import { WorkflowPreviewHydrator } from '../modules/workflows/workflow-preview-hydrator'
import { BusStoryAssetWorkflowEventPublisher } from '../modules/story-assets/story-asset-workflow-event-publisher'
import { StoryAssetsService } from '../modules/story-assets/story-assets.service'
import { AgentChainsService } from '../modules/agent/services/agent-chains.service'
import { AgentPlansService } from '../modules/agent/services/agent-plans.service'
import { GenerationProfileService } from '../modules/agent/services/generation-profile.service'
import { PromptModulesService } from '../modules/agent/services/prompt-modules.service'
import { AgentContextSettingsService } from '../modules/agent/services/context-settings.service'
import { CompilePreflightService } from '../modules/agent/services/compile-preflight.service'
import { StyleProfileService } from '../modules/agent/services/style-profile.service'
import { FakeAgentContextSettingsRepository } from './doubles/agent/fake-context-settings.repository'
import { FakeStyleProfilesRepository } from './doubles/agent/fake-style-profiles.repository'
import { FakeAgentLlmCallsRepository } from './doubles/agent/fake-llm-calls.repository'
import { LlmTraceService } from '../modules/agent/services/llm-trace.service'
import { OperationGuard } from '../modules/security/operation-guard'
import { FakeSeriesRepository } from './doubles/series/fake-series.repository'
import { EpisodeAssetsService } from '../modules/series/episode-assets.service'
import { EpisodesService } from '../modules/series/episodes.service'
import { StoryDocumentsService } from '../modules/series/story-documents.service'
import { ScriptBatchesService } from '../modules/series/script-batches.service'
import { EpisodeExportService } from '../modules/series/episode-export.service'
import { SecurityService } from '../modules/security/security.service'
import type { ScriptModelGateway } from '../modules/screenwriting/capability/model-gateway'
import { ScriptStepRunner } from '../modules/screenwriting/engine/step-runner'
import { ScriptDocumentsService } from '../modules/screenwriting/services/script-documents.service'
import { ScriptPlaybooksService } from '../modules/screenwriting/services/script-playbooks.service'
import { ScriptStagesService } from '../modules/screenwriting/services/script-stages.service'
import { ScriptAttachmentService } from '../modules/screenwriting/script-attachments'
import { ScriptsService } from '../modules/screenwriting/services/scripts.service'
import { InMemoryScriptEventBus } from '../modules/screenwriting/screenwriting-event-bus'
import { AiCredentialsService } from '../modules/ai-credentials/ai-credentials.service'
import { AccountAiCredentialResolver } from '../modules/ai-credentials/credential-resolver'
import { PlatformSettingsService } from '../modules/ai-credentials/platform-settings.service'
import type { SystemSettingsService } from '../modules/system-settings/system-settings.service'
import { ChannelSelector } from '../modules/tasks/routing/channel-selector'
import { CallerRegistry } from '../modules/tasks/api-formats/caller-registry'
import { registerModelCallers } from '../modules/tasks/api-formats/register-callers'
import type { PlatformChannelsService } from '../modules/ai-routing/platform-channels.service'
import { platformChannelsFixture } from './doubles/ai-routing/platform-channels-fixture'
import { standaloneRoutingRuntime } from '../modules/ai-routing/routing-runtime'
import { RuntimeTuningService } from '../modules/system-settings/runtime-tuning.service'
import { FakeSystemSettingsRepository } from './doubles/system-settings/fake-system-settings.repository'

export interface CreateTestAppOptions {
  accountGenerationDefaultsRepository?: FakeSystemSettingsRepository
  systemSettingsService?: SystemSettingsService
  platformChannelsService?: PlatformChannelsService
  runtimeTuningService?: RuntimeTuningService
  assistantChatResponder?: AssistantChatResponder
  assistantRunMaxAttempts?: number
  byokEnabled?: boolean
  authConfig?: Partial<AuthConfig>
  smsService?: SmsService
  smsRepository?: FakeSmsRepository
  registrationEnabled?: boolean
  defaultRegisteredCreditBalance?: number
  pricingRules?: PricingRule[] | undefined
  /** Which models a conversation may switch to; any model when absent. */
  languageModelPolicy?: LanguageModelChoicePolicy
  trustProxyHeaders?: boolean
  trustedProxyHops?: number
}

export const createTestApp = (options: CreateTestAppOptions = {}) => {
  const accountsRepository = new FakeAccountsRepository()
  const aiCredentialsRepository = new FakeAiCredentialsRepository()
  const platformSettingsRepository = new FakePlatformSettingsRepository()
  const platformSettingsService = new PlatformSettingsService(
    platformSettingsRepository,
    {
      byokEnabled: options.byokEnabled ?? false,
      systemCredentialsEnabled: true,
    },
  )
  const secretBox = new AesGcmSecretBox(parseSecretKeyring(
    '1',
    `1:${Buffer.alloc(32, 11).toString('base64')}`,
  ))
  const aiCredentialsService = new AiCredentialsService(
    aiCredentialsRepository,
    secretBox,
    platformSettingsService,
    {
      async request() {
        return { status: 200, headers: {}, body: Buffer.from('{"data":[]}') }
      },
    },
    async () => {},
  )
  const credentialResolver = new AccountAiCredentialResolver(
    aiCredentialsRepository,
    secretBox,
    platformSettingsService,
  )
  const billingRepository = new FakeBillingRepository()
  const securityRepository = new FakeSecurityRepository()
  const storage = new FakeObjectStorage()
  const taskRepository = new FakeTaskRepository()
  const mediaObjectRepository = new FakeMediaObjectRepository()
  const attachmentTexts = new FakeAttachmentTextRepository(mediaObjectRepository)
  const mediaObjectService = new MediaObjectService(
    mediaObjectRepository,
    storage,
    {
      fetch: async () => {
        throw new Error('fetcher not configured')
      },
    },
  )
  const modelRegistry = registerTaskModels(new ModelRegistry())
  const pricingRepository = new FakePricingRepository(options.pricingRules)
  const pricingService = new PricingService(pricingRepository)
  const modelCatalogService = new TaskModelCatalogService(modelRegistry, pricingService, credentialResolver)
  const accountManagementService = new AccountManagementService(accountsRepository, storage, mediaObjectService)
  const storageRepository = new FakeStorageRepository(mediaObjectRepository)
  const storageLifecycleService = new StorageLifecycleService(
    storageRepository,
    storage,
    (accountId) => accountManagementService.getStorageOverviewForAccount(accountId),
  )
  const runs = new FakeWorkflowRunRepository()
  const nodeTasks = new FakeWorkflowNodeTaskRepository(runs, taskRepository)
  const billingService = new BillingService(billingRepository, {
    getStorageOverview: (accountId) => accountManagementService.getStorageOverviewForAccount(accountId),
  }, {
    taskRepository,
    workflowNodeTasks: nodeTasks,
  })
  const securityService = new SecurityService(securityRepository, {
    authLockout: {
      durationMinutes: 15,
      enabled: true,
      threshold: 3,
      windowMinutes: 15,
    },
    registrationIpRateLimit: {
      blockMinutes: 1440,
      limit: 3,
      windowMinutes: 60,
    },
  })
  const operationGuard = new OperationGuard(securityRepository, billingService, accountManagementService)
  mediaObjectService.setOperationGuard(operationGuard)
  const tasksService = new TasksService(
    taskRepository,
    pricingService,
    new MediaResolvingTaskProvider(
      new ProviderRouter(
        modelRegistry,
        new ChannelSelector({ callers: registerModelCallers(new CallerRegistry()), credentials: credentialResolver, planner: standaloneRoutingRuntime() }),
        { credentials: aiCredentialsService },
      ),
      new ProviderMediaUrlResolver(mediaObjectService, 14_400),
    ),
    modelRegistry,
    new TaskOutputFinalizer(mediaObjectService),
    new OutputPostProcessor(new DeterministicVideoFrameGenerator(mediaObjectService)),
    new FakeTaskEventLog(),
    billingService,
    operationGuard,
    credentialResolver,
  )
  const workflowEventBus = new InMemoryWorkflowEventBus()
  const chatEventBus = new InMemoryChatEventBus()
  const workflowDefinitions = new FakeWorkflowDefinitionRepository()
  const workflowYjsRoomService = new WorkflowYjsRoomService(
    new FakeWorkflowYjsRepository(),
    undefined,
    {
      canvasMediaReferenceProjector: {
        project: (input) => storageLifecycleService.projectCanvasReferences(input),
      },
      onSnapshotSaved: async ({ timestamp, version, workflowId }) => {
        await workflowDefinitions.touch(workflowId, timestamp, version)
      },
    },
  )
  const seriesRepository = new FakeSeriesRepository()
  const workflowsService = new WorkflowsService(
    {
      definitions: workflowDefinitions,
      nodeStates: runs,
      nodeTasks,
      runs,
    },
    tasksService,
    new TaskConfigAssembler(modelRegistry),
    new WorkflowMediaResolver(mediaObjectService, tasksService),
    workflowYjsRoomService,
    new FakeWorkflowRunEventLog(),
    new BusWorkflowRunEventPublisher(workflowEventBus),
    workflowEventBus,
    credentialResolver,
    operationGuard,
    seriesRepository,
  )
  const projectRepository = new FakeProjectRepository(workflowDefinitions)
  const collaborationRepository = new FakeCollaborationRepository(workflowDefinitions, projectRepository, accountsRepository)
  const accessAuthorizer = new CollaborationAccessAuthorizer(collaborationRepository)
  const collaborationService = new CollaborationService(
    collaborationRepository,
    accessAuthorizer,
    new BusCollaborationAccessChangePublisher(workflowEventBus),
  )
  const collaborationResourceAccess = new CollaborationResourceAccess(accessAuthorizer, nodeTasks)
  const assetLibraryService = new AssetLibraryService(
    new FakeAssetLibraryRepository(mediaObjectService),
    mediaObjectService,
    projectRepository,
    storageLifecycleService,
  )
  const storyAssetsRepository = new FakeStoryAssetsRepository()
  const storyAssetsService = new StoryAssetsService(
    storyAssetsRepository,
    mediaObjectService,
    projectRepository,
    workflowDefinitions,
    new BusStoryAssetWorkflowEventPublisher(workflowEventBus, projectRepository),
  )
  const generationProfilesRepository = new FakeGenerationProfilesRepository()
  const accountGenerationDefaultsService = new AccountGenerationDefaultsService(options.accountGenerationDefaultsRepository ?? new FakeSystemSettingsRepository(), modelRegistry, modelCatalogService)
  const generationProfileService = new GenerationProfileService(
    generationProfilesRepository,
    modelRegistry,
    projectRepository,
    workflowDefinitions,
    modelCatalogService,
    undefined,
    accountGenerationDefaultsService,
  )
  const platformPacksService = new PlatformPacksService(new FakePlatformPacksRepository())
  const promptModulesService = new PromptModulesService(new FakePromptModulesRepository(), platformPacksService)
  const agentContextSettingsService = new AgentContextSettingsService(new FakeAgentContextSettingsRepository())
  const styleProfileService = new StyleProfileService(
    new FakeStyleProfilesRepository(),
    projectRepository,
    workflowDefinitions,
    undefined,
    seriesRepository,
  )
  const agentPlansRepository = new FakeAgentPlansRepository()
  const agentPlansService = new AgentPlansService(agentPlansRepository)
  const agentLlmCallsRepository = new FakeAgentLlmCallsRepository()
  const llmTraceService = new LlmTraceService(agentLlmCallsRepository)
  const productionLifecycleRepository = new FakeProductionLifecycleRepository(
    projectRepository,
    workflowDefinitions,
    seriesRepository,
    storyAssetsRepository,
  )
  const projectServiceWithSharedRepo = new ProjectsService(
    projectRepository,
    workflowDefinitions,
    new WorkflowPreviewHydrator(new FakeWorkflowPreviewRepository(runs, nodeTasks, taskRepository, mediaObjectService)),
    collaborationRepository,
    productionLifecycleRepository,
    {
      moveWorkflowAssetsToProject: (accountId, workflowId, projectId) =>
        storyAssetsService.moveWorkflowAssetsToProject(accountId, workflowId, projectId),
      restoreWorkflowAssetsFromProject: (input) =>
        storyAssetsService.restoreWorkflowAssetsFromProject(input),
    },
    seriesRepository,
  )

  const scriptBatchesService = new ScriptBatchesService(seriesRepository, projectRepository)
  const storyDocumentsService = new StoryDocumentsService(
    seriesRepository,
    projectRepository,
    workflowDefinitions,
    scriptBatchesService,
  )
  const episodesService = new EpisodesService(
    seriesRepository,
    projectRepository,
    storyDocumentsService,
    {
      createEpisodeCanvas: async (accountId, projectId, name, idempotencyKey) => {
        const workflow = await workflowsService.createWorkflow({ edges: [], name, nodes: [] }, accountId, idempotencyKey)
        if (!await projectRepository.findWorkflowMembership(accountId, workflow.id)) await projectServiceWithSharedRepo.addWorkflow(accountId, projectId, workflow.id)
        return { workflowId: workflow.id }
      },
      renameEpisodeCanvas: async () => {},
    },
    productionLifecycleRepository,
  )
  const episodeAssetsService = new EpisodeAssetsService(seriesRepository, storyAssetsRepository)
  const episodeExportService = new EpisodeExportService(mediaObjectService, collaborationResourceAccess)
  const compilePreflightService = new CompilePreflightService(
    storyAssetsService,
    storyDocumentsService,
    episodesService,
    episodeAssetsService,
  )
  const screenwritingRepository = new FakeScreenwritingRepository()
  const screenwritingEventBus = new InMemoryScriptEventBus()
  const screenwritingRuntime = new FakeScreenwritingRuntimeRepository(screenwritingEventBus)
  const screenwritingPlaybooks = new FakeScreenwritingPlaybooksRepository()
  const scriptPlaybooksService = new ScriptPlaybooksService(screenwritingPlaybooks, false, platformPacksService)
  platformPacksService.useSources({
    agent: { snapshot: (accountId, packageId) => promptModulesService.promotableSnapshot(accountId, packageId) },
    script: { snapshot: (accountId, playbookId) => scriptPlaybooksService.promotableSnapshot(accountId, playbookId) },
  })
  const unavailableScriptModel: ScriptModelGateway = {
    async generateCreativeText() { throw new Error('SCRIPT_AI_NOT_CONFIGURED') },
    async extractStructuredData() { throw new Error('SCRIPT_AI_NOT_CONFIGURED') },
  }
  const scriptDocumentsService = new ScriptDocumentsService(
    screenwritingRepository,
    unavailableScriptModel,
    credentialResolver,
    operationGuard,
  )
  const scriptsService = new ScriptsService(screenwritingRepository, screenwritingRuntime, scriptPlaybooksService)
  const scriptAttachmentService = new ScriptAttachmentService(mediaObjectService, attachmentTexts)
  const screenwritingServices = {
    attachments: scriptAttachmentService,
    documents: scriptDocumentsService,
    events: screenwritingEventBus,
    playbooks: scriptPlaybooksService,
    scripts: scriptsService,
    stages: new ScriptStagesService(
      screenwritingRepository,
      screenwritingRuntime,
      scriptDocumentsService,
      scriptsService,
      new ScriptStepRunner(
        screenwritingRuntime,
        scriptDocumentsService,
        unavailableScriptModel,
        credentialResolver,
        operationGuard,
      ),
      scriptPlaybooksService,
      undefined, undefined, undefined, scriptAttachmentService,
    ),
  }
  scriptBatchesService.setScriptExportReader(scriptsService)

  const adminImpersonationRepository = new FakeAdminImpersonationRepository()
  const accountsService = new AccountsService(accountsRepository, {
    onAccountCreated: async (accountId) => {
      billingRepository.seedBalance(accountId, options.defaultRegisteredCreditBalance ?? 1000)
      await assetLibraryService.seedAccount(accountId)
    },
    onUserRegistered: async ({ accountId, userId }) => {
      await accountManagementService.ensureGeneratedAvatar({ accountId, userId })
    },
  }, { error: () => undefined }, securityService, { registrationEnabled: options.registrationEnabled ?? true, ...options.authConfig }, options.smsService,
    new AuthRateLimiter(options.smsRepository ?? new FakeSmsRepository()), undefined, undefined, adminImpersonationRepository)
  const adminUsersRepository = new FakeAdminUsersRepository(
    accountsRepository,
    securityRepository,
    billingRepository,
  )
  const adminStorageRepository = new FakeAdminStorageRepository(accountsRepository)
  const adminUsersService = new AdminUsersService(
    adminUsersRepository,
    billingService,
    {
      defaultQuotaBytes: accountManagementService.defaultStorageQuotaBytes,
      lifecycle: storageLifecycleService,
      readOverview: (accountId) => accountManagementService.getStorageOverviewForAccount(accountId),
      repository: adminStorageRepository,
    },
    securityService,
  )
  const adminTasksRepository = new FakeAdminTasksRepository(taskRepository, accountsRepository, billingRepository)
  const adminTasksService = new AdminTasksService(adminTasksRepository, mediaObjectService)
  const adminImpersonationService = new AdminImpersonationService(
    adminImpersonationRepository,
    adminUsersRepository,
    securityService,
  )
  const adminPricingRepository = new FakeAdminPricingRepository(pricingRepository)
  const adminPricingService = new AdminPricingService(
    adminPricingRepository,
    new PlatformPriceableModelSource(modelRegistry),
    pricingService,
    securityService,
  )
  const chatRepository = new FakeChatRepository(seriesRepository)
  const chatService = new ChatService(
    chatRepository,
    mediaObjectService,
    chatEventBus,
    options.assistantChatResponder,
    {
      assistantRetryBaseMs: 1,
      attachmentTexts,
      assistantRetryMaxMs: 1,
      ...(options.assistantRunMaxAttempts === undefined ? {} : {
        assistantRunMaxAttempts: options.assistantRunMaxAttempts,
      }),
      credentialResolver,
      documentSink: storyDocumentsService,
      operationGuard,
      nodeFormContextResolver: new WorkflowNodeFormContextResolver(
        {
          snapshotNodes: async (accountId, workflowId) => {
            const workflow = await workflowDefinitions.findById(workflowId)
            if (!workflow || workflow.accountId !== accountId) return []
            return (await workflowYjsRoomService.snapshotForWorkflow(workflow)).nodes
          },
        },
        nodeTasks,
        tasksService,
        mediaObjectService,
      ),
    },
  )
  if (options.languageModelPolicy) chatService.useLanguageModelPolicy(options.languageModelPolicy)


  const studioWorkbenchService = new StudioWorkbenchService(seriesRepository, scriptBatchesService, chatRepository, styleProfileService, episodesService)
  const studioOperationsService = new StudioOperationsService(seriesRepository, scriptBatchesService, chatService, chatRepository, studioWorkbenchService)
  const app = createApp({
    accountGenerationDefaultsService,
    ...(options.systemSettingsService ? {
      systemSettingsService: options.systemSettingsService,
      platformChannelsService: options.platformChannelsService ?? platformChannelsFixture(options.systemSettingsService).service,
    } : {}),
    runtimeTuningService: options.runtimeTuningService ?? new RuntimeTuningService(new FakeSystemSettingsRepository()),
    studioWorkbenchService, studioOperationsService,
    accessAuthorizer,
    collaborationResourceAccess,
    accountManagementService,
    accountsService,
    adminImpersonationService,
    adminPricingService,
    adminTasksService,
    platformPacksService,
    adminUsersService,
    aiCredentialsService,
    agentChainsService: new AgentChainsService(),
    agentPlansService,
    agentContextSettingsService,
    compilePreflightService,
    assetLibraryService,
    billingService,
    chatEventBus,
    chatService,
    collaborationService,
    generationProfileService,
    llmTraceService,
    promptModulesService,
    styleProfileService,
    mediaObjectService,
    modelCatalogService,
    operationGuard,
    episodeAssetsService,
    episodeExportService,
    episodesService,
    projectsService: projectServiceWithSharedRepo,
    platformSettingsService,
    securityService,
    scriptBatchesService,
    screenwritingServices,
    storageLifecycleService,
    storyAssetsService,
    storyDocumentsService,
    storage,
    tasksService,
    trustProxyHeaders: options.trustProxyHeaders ?? false,
    trustedProxyHops: options.trustedProxyHops ?? 1,
    workflowEventBus,
    workflowYjsRoomService,
    workflowsService,
  })
  return Object.assign(app, {
    studioWorkbenchService, studioOperationsService, chatRepository,
    screenwritingServices,
    screenwritingRuntime,
    accountsRepository,
    accountsService,
    adminImpersonationRepository,
    adminImpersonationService,
    adminPricingRepository,
    adminPricingService,
    pricingService,
    adminStorageRepository,
    storageRepository,
    storageLifecycleService,
    adminTasksRepository,
    adminTasksService,
    platformPacksService,
    adminUsersRepository,
    adminUsersService,
    aiCredentialsRepository,
    agentLlmCallsRepository,
    agentPlansRepository,
    billingRepository,
    collaborationRepository,
    collaborationService,
    mediaObjectRepository,
    mediaObjectService,
    taskRepository,
    workflowEventBus,
    generationProfilesRepository,
    projectRepository,
    securityRepository,
    seriesRepository,
    storage,
    storyAssetsRepository,
    async runBackgroundCycleForTest() {
      await tasksService.startQueuedTasks()
      await tasksService.pollAsyncTasks()
      await workflowsService.reconcileRunningRuns()
      await chatService.reconcileAssistantRuns()
      await screenwritingServices.stages.reconcileStepRuns()
    },
  })
}
