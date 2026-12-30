import type { MembershipImportPreview, MembershipImportExecute, MembershipImportBatch, MembershipImportBatchList } from '@mina/contracts/modules/growth'
import type {
  AccountVoucherRedemption, CreateVoucherBatch, VoucherBatch, VoucherBatchCreated, VoucherBatchList,
  VoucherBatchListQuery, VoucherRedemptionList, VoucherRedemptionQuery, VoucherRedemptionResult,
} from '@mina/contracts/modules/growth'
import type { GrowthAnalyticsQuery, GrowthOverviewResponse, GrowthMemberQuery, GrowthMemberListResponse } from '@mina/contracts/modules/growth'
import type { UserActivityQuery, UserActivityOverviewResponse, UserActivityUserQuery, UserActivityUsersResponse, UserActivityVisitUsersQuery, UserActivityVisitUsersResponse } from '@mina/contracts/modules/admin'
import type { MoguPortalLink, MoguReferralSettings, MoguUserInvite, SaveMoguReferralSettings } from '@mina/contracts/schemas/mogu-referral'
import type { AccountGenerationDefaultsView, SaveAccountGenerationDefaults } from '@mina/contracts/modules/admin'
import type { CreateStudioOperation, StudioOverview, StudioOperation, StudioNumberingRepair, StudioSplitConfirmationPreview } from '@mina/contracts/modules/series/studio'
import type {
  AdminImpersonationGrantListResponse,
  AdminImpersonationLinkResponse,
  CreateAdminImpersonationLinkInput,
  RedeemImpersonationLinkInput,
  AdminPricingCatalogResponse,
  AdminPricingRuleListQuery,
  AdminPricingRuleListResponse,
  AdminPricingRuleResponse,
  BlockAdminUserInput,
  CreateAdminPricingRuleInput,
  UnblockAdminUserInput,
  UpdateAdminPricingRuleInput,
} from '@mina/contracts/modules/admin'
import type { AdminStorageObjectAction } from '@mina/contracts/modules/admin'
import type {
  StartStorageCleanupInput,
  StorageCleanupPreviewResponse,
  StorageCleanupRunListQuery,
  StorageCleanupRunListResponse,
  StorageCleanupRunResponse,
  StorageMutationResponse,
  StorageObjectIdsInput,
  StorageObjectListQuery,
  StorageObjectListResponse,
  StorageObjectUsageResponse,
  StorageOrphanScanInput,
  StorageOrphanScanResponse,
  StorageRetentionPolicyResponse,
  StorageUsageResponse,
  UpdateStorageRetentionPolicyInput,
  RuntimeRetentionResponse, RuntimeRetentionPreviewResponse, RuntimeRetentionRunsResponse, UpdateRuntimeRetentionPolicyInput,
} from '@mina/contracts/modules/storage'
import type { AddSystemModel, SystemModelOptions } from '@mina/contracts/modules/admin'
import type {
  AccountMembershipCatalogResponse,
  AdminMembershipOrderListQuery,
  AdminMembershipOrderListResponse,
  AdminMembershipOrderResponse,
  CreateMembershipOrder,
  MembershipAccessView,
  MembershipOrderListQuery,
  MembershipOrderListResponse,
  MembershipOrderResponse,
  SaveMembershipAccess,
  AccountInvitationListQuery,
  AccountInvitationListResponse,
  AccountInviteOverviewResponse,
  AccountMembershipResponse,
  GrowthSwitchView,
  InvitePolicyView,
  MembershipTierListResponse,
  MembershipTierResponse,
  PublicInvite,
  QuotaEnforcementView,
  ReorderMembershipTiers,
  SaveGrowthSwitch,
  SaveInvitePolicy,
  SaveMembershipTier,
  SaveQuotaEnforcement,
  UpdateAdminUserMembership,
} from '@mina/contracts/modules/growth'
import type {
  AdminPaymentResponse,
  PaymentMethodListResponse,
  PaymentMethodResponse,
  SavePaymentMethod,
  SetPaymentMethodEnabled,
  TestPaymentMethodResponse,
  UpdatePaymentMethod,
} from '@mina/contracts/modules/payments'
import type { BrowserAccessView, CreateAdminUserInput, CreatePlatformBundle, CreatePlatformChannel, DiscoverPlatformUpstreamModels, RuntimeTuningView, SaveBrowserAccess, SavePlatformModelRoute, SaveRuntimeTuning, SaveSystemProvider, SystemProvider, SystemSettingsOverview, TestPlatformChannelResponse, UpdatePlatformBundle, UpdatePlatformChannel } from '@mina/contracts/modules/admin'
import type { AdminAuthOverview, AdminUserAuth, AdminIpAuth, UpdateAuthPolicy } from '@mina/contracts/modules/admin'
import type {
  PlatformPackKind,
  PlatformPackListResponse,
  PlatformPackResponse,
  PromotePlatformPackRequest,
} from '@mina/contracts/modules/admin'
import type {
  AssetFolderListResponse,
  AssetFolderResponse,
  AssetLibraryItemResponse,
  AssetLibraryListResponse,
  AssetSourceProjectListResponse,
  AssetTagListResponse,
  AssetTagResponse,
  CreateAssetFolderInput,
  CreateAssetFolderWithItemsInput,
  CreateAssetFromMediaObjectInput,
  CreateAssetTagInput,
  CreateTextAssetInput,
  DeleteAssetResponse,
  ListAssetFoldersQuery,
  ListAssetLibraryItemsQuery,
  ListAssetTagsQuery,
  UpdateAssetFolderInput,
  UpdateAssetLibraryItemInput,
  UpdateAssetTagInput,
} from '@mina/contracts/modules/assets'
import type {
  AccountBillingOverview,
  AccountProfileResponse,
  ChangePasswordInput,
  ChangePasswordResponse,
  AuthConfig,
  AuthResponse,
  LoginInput,
  LogoutResponse,
  RegisterInput,
  SendPhoneBindingCodeInput,
  SendPasswordSetupCodeInput,
  SetInitialPasswordInput,
  BindPhoneInput,
  AccountAuthMethods,
  SendSmsCodeInput,
  SendSmsCodeResponse,
  SmsLoginInput,
  SmsRegisterInput,
  UpdateAccountPreferencesInput,
  UpdateAccountProfileInput,
} from '@mina/contracts/modules/accounts'
import type {
  AdjustAdminUserCreditsInput,
  AdminCreditAdjustmentResponse,
  AdminStorageObjectListQuery,
  AdminStorageObjectListResponse,
  AdminTaskAggregateQuery,
  AdminTaskAggregateResponse,
  AdminTaskDetailResponse,
  AdminTaskListQuery,
  AdminTaskListResponse,
  AdminUserBillingOverviewResponse,
  AdminUserDetailResponse,
  AdminUserListQuery,
  AdminUserListResponse,
  AdminUserResponse,
  AdminUserStorageOverviewResponse,
  UpdateAdminUserRiskInput,
  UpdateAdminUserAiProcessInput,
  UpdateAdminUserRoleInput,
  UpdateAdminUserStatusInput,
  UpdateAdminUserStorageQuotaInput,
} from '@mina/contracts/modules/admin'
import type {
  AiCapabilitySettingResponse,
  AiCredential,
  AiCredentialResponse,
  CreateAiCredential,
  CreateAiCredentialBundleInput,
  DiscoverUpstreamModels,
  UpdateAiCredentialBundle,
  DeleteAiCredentialResponse,
  RetireAiCredential,
  RevokeAiCredential,
  UpdateAiCapabilitySetting,
  UpdateAiCredential,
  VerifyAiCredentialResponse,
} from '@mina/contracts/modules/ai-credentials'
import type {
  AiCredentialOverviewResponse,
  PlatformAiReadinessResponse,
  PublicAiPlatformSettingsResponse,
  UpdatePlatformAiSettings,
} from '@mina/contracts/modules/ai-credentials/platform'
import type {
  MediaReviewAvailability,
  MediaReviewBinding,
  SaveMediaReviewBinding,
} from '@mina/contracts/modules/media-review'
import type {
  CreateLanguageModel,
  AccountLanguageModelsResponse,
  LanguageModelPreferencesQuery,
  UpdateLanguageModelPreferences,
  MediaProbeRequest,
  MediaProbeResponse,
  LanguageModelEntry,
  LanguageModelListResponse,
  PlatformLanguageModelsResponse,
  ReorderLanguageModels,
  UpdateLanguageModel,
} from '@mina/contracts/modules/language-models'
import type { ChainCatalogResponse } from '@mina/contracts/modules/agent/chain'
import type {
  CompilePreflightRequest,
  CompilePreflightResponse,
} from '@mina/contracts/modules/agent/compile-preflight'
import type {
  AcceptInviteResponse,
  CollaboratorListResponse,
  CreateInviteInput,
  InviteListResponse,
  InviteResponse,
  ListInvitesQuery,
  RemoveCollaboratorInput,
  RemoveCollaboratorResponse,
  ResourceRefQuery,
  RevokeInviteResponse,
  UpdateCollaboratorInput,
  UserAvatarContentQuery,
} from '@mina/contracts/modules/collaboration'
import type {
  AgentContextSettingsResponse,
  UpsertAgentContextSettingsRequest,
} from '@mina/contracts/modules/agent/context-settings'
import type {
  GenerationProfileLayerQuery,
  GenerationProfileLayerResponse,
  GenerationProfileQuery,
  GenerationProfileResponse,
  UpsertGenerationProfileLayerRequest,
  UpsertGenerationProfileRequest,
} from '@mina/contracts/modules/agent/generation-profile'
import type { AgentPlanResponse } from '@mina/contracts/modules/agent/plan-graph'
import type {
  CreatePromptPackageRequest,
  ImportPromptPackageRequest,
  PromptPackageDeleteResponse,
  PromptPackageExportResponse,
  PromptPackageListResponse,
  PromptPackageModuleListResponse,
  PromptPackagePreviewResponse,
  PromptPackageResponse,
  UpdatePromptPackageRequest,
} from '@mina/contracts/modules/agent/prompt-package'
import type {
  AppendPromptModuleSuggestionRequest,
  ReplacePromptModulesRequest,
} from '@mina/contracts/modules/agent/prompt-module'
import type { StoryAssetImageCandidate,
  AssetScopeResponse,
} from '@mina/contracts/modules/story-assets'
import type {
  DeleteStyleProfileResponse,
  StyleProfileResponse,
  StyleRevision,
  StyleProfileScopeQuery,
  RestoreStyleProfileRequest,
  UpsertStyleProfileRequest,
} from '@mina/contracts/modules/agent/style-profile'
import type {
  ApplyStyleLibraryRequest,
  StyleLibraryAdminInput,
  StyleLibraryAdminListResponse,
  StyleLibraryDeleteResponse,
  StyleLibraryListQuery,
  StyleLibraryListResponse,
  StyleLibraryResponse,
  StyleLibraryTagAdminInput,
  StyleLibraryTagResponse,
  StyleLibraryTagsResponse,
} from '@mina/contracts/modules/style-library'
import type {
  BindStoryAssetImageRequest,
  BindStoryAssetVoiceRequest,
  CreateStoryAssetVariantRequest,
  CreateStoryAssetRequest,
  DeleteStoryAssetResponse,
  ListStoryAssetsQuery,
  MergeStoryAssetsRequest,
  MergeStoryAssetsResponse,
  MoveWorkflowStoryAssetsRequest,
  MoveWorkflowStoryAssetsResponse,
  StoryAssetListResponse,
  StoryAssetResponse,
  UpdateStoryAssetImageRequest,
  UpdateStoryAssetProductionRecipeRequest,
  UpdateStoryAssetRequest,
  UpdateStoryAssetVariantRequest,
} from '@mina/contracts/modules/story-assets'
import type {
  ChatMessageListResponse,
  ChatMessageResponse,
  ChatThreadListResponse,
  ChatThreadResponse,
  CreateChatMessageInput,
  CreateChatThreadInput,
  ListChatMessagesQuery,
  ListChatThreadsQuery,
  UpdateChatThreadInput,
} from '@mina/contracts/modules/chat'
import type {
  BillingOverviewResponse,
  BillingTrendQuery,
  BillingTrendResponse,
  BillingTransactionDetailResponse,
  BillingTransactionListResponse,
  BillingTransactionsQuery,
} from '@mina/contracts/modules/billing'
import type { AgentMessageTraceResponse } from '@mina/contracts/modules/agent/llm-trace'
import type {
  CancelTaskResponse,
  CreateTaskInput,
  EstimateTaskCostInput,
  TaskListQuery,
  TaskListResponse,
  TaskCostEstimateResponse,
  TaskResourceListResponse,
  TaskResponse,
} from '@mina/contracts/modules/tasks'
import type { TaskModelCatalogResponse } from '@mina/contracts/modules/tasks/model-catalog'
import type {
  CompletePresignedMediaUploadInput,
  CreateMediaObjectInput,
  CreatePresignedMediaUploadInput,
  CreatePresignedMediaUploadResponse,
  GetMediaObjectResponse,
  MediaObjectKind,
  MediaObjectResponse,
} from '@mina/contracts/modules/media/media-object'
import type {
  AddWorkflowToProjectInput,
  CreateProjectFromWorkflowsInput,
  CreateProjectInput,
  DeleteProjectResponse,
  ProjectResponse,
  ProjectsOverviewResponse,
  RemoveWorkflowFromProjectResponse,
  UpdateProjectInput,
} from '@mina/contracts/modules/projects'
import type {
  CancelWorkflowRunResponse,
  CreateWorkflowInput,
  CreateWorkflowRunInput,
  DeleteWorkflowResponse,
  UpdateWorkflowInput,
  WorkflowListResponse,
  WorkflowMediaGalleryExportRequest,
  WorkflowMediaGalleryManifest,
  WorkflowNodeTaskHistoryQuery,
  WorkflowNodeTaskHistoryResponse,
  WorkflowResponse,
  WorkflowRunListQuery,
  WorkflowRunListResponse,
  WorkflowRunResponse,
} from '@mina/contracts/modules/workflows'
import type {
  CreateEpisodeRequest,
  DeleteEpisodeResponse,
  EpisodeExportRequest,
  EpisodeListResponse,
  EpisodeResponse,
  UpdateEpisodeRequest,
  WorkflowEpisodeResponse,
} from '@mina/contracts/modules/series/episode'
import type {
  EpisodeAssetListResponse,
  EpisodeAssetMembershipResponse,
  EpisodeAssetUsage,
} from '@mina/contracts/modules/series/episode-asset'
import type {
  ApplyStoryDocumentProposalResponse,
  CreateStoryDocumentInput,
  ListStoryDocumentRevisionsQuery,
  ListStoryDocumentsQuery,
  PinWorkflowStoryboardRequest,
  SaveStoryDocumentInput,
  StoryDocumentDiff,
  StoryDocumentHistoryResponse,
  StoryDocumentListResponse,
  StoryDocumentProposal,
  StoryDocumentProposalDecision,
  StoryDocumentResponse,
  StoryDocumentRevisionListResponse,
  StoryDocumentVersion,
} from '@mina/contracts/modules/series/story-document'
import type {
  CreateScriptBatchRequest,
  ScriptBatchListResponse,
  ScriptBatchResponse,
} from '@mina/contracts/modules/series/script-batch'
import type { Hono } from 'hono'
import type { BlankEnv } from 'hono/types'

type JsonEndpoint<Input, Output, Status extends number = 200> = {
  input: Input
  output: Output
  outputFormat: 'json'
  status: Status
}

type RedirectEndpoint<Input, Status extends number = 302> = {
  input: Input
  output: {}
  outputFormat: 'redirect'
  status: Status
}

type BinaryEndpoint<Input, Status extends number = 200> = {
  input: Input
  output: string
  outputFormat: 'text'
  status: Status
}

type CreateMediaObjectForm = CreateMediaObjectInput & {
  file: File
  // Optional canvas context: homes the upload on the workflow owner account.
  workflowId?: string
}

type AccountAvatarForm = {
  file: File
}

type PrivateContentQuery = {
  _r?: number | string
  v?: string
}

type CreateAssetUploadForm = {
  description?: string
  displayName?: string
  file: File
  folderId?: string
  homeProjectId?: string
  kind?: Exclude<MediaObjectKind, 'file'>
  tagIds?: string | string[]
}

type ClientSchema = {
  '/api/style-library': {
    $get: JsonEndpoint<{ query?: StyleLibraryListQuery }, StyleLibraryListResponse>
  }
  '/api/style-library/:templateId': {
    $get: JsonEndpoint<{ param: { templateId: string } }, StyleLibraryResponse>
  }
  '/api/style-library/tags': {
    $get: JsonEndpoint<{}, StyleLibraryTagsResponse>
  }
  '/api/style-library/:templateId/media/:mediaId': {
    $get: RedirectEndpoint<{ param: { templateId: string; mediaId: string } }>
  }
  '/api/style-library/admin/:templateId/media/:mediaId': {
    $get: RedirectEndpoint<{ param: { templateId: string; mediaId: string } }>
  }
  '/api/style-library/:templateId/apply/:projectId': {
    $post: JsonEndpoint<{ param: { templateId: string; projectId: string }; json: ApplyStyleLibraryRequest }, { item: import('@mina/contracts/modules/agent/style-profile').StyleProfile }>
  }
  '/api/style-library/admin/list': {
    $get: JsonEndpoint<{}, StyleLibraryAdminListResponse>
  }
  '/api/style-library/admin/tags': {
    $get: JsonEndpoint<{}, StyleLibraryTagsResponse>
    $post: JsonEndpoint<{ json: StyleLibraryTagAdminInput }, StyleLibraryTagResponse, 201>
  }
  '/api/style-library/admin/tags/:tagId': {
    $put: JsonEndpoint<{ param: { tagId: string }; json: StyleLibraryTagAdminInput }, StyleLibraryTagResponse>
    $delete: JsonEndpoint<{ param: { tagId: string } }, StyleLibraryDeleteResponse>
  }
  '/api/style-library/admin': {
    $post: JsonEndpoint<{ json: StyleLibraryAdminInput }, StyleLibraryResponse, 201>
  }
  '/api/style-library/admin/:templateId': {
    $put: JsonEndpoint<{ param: { templateId: string }; json: StyleLibraryAdminInput }, StyleLibraryResponse>
    $delete: JsonEndpoint<{ param: { templateId: string } }, StyleLibraryDeleteResponse>
  }
  '/api/style-library/admin/:templateId/permanent': {
    $delete: JsonEndpoint<{ param: { templateId: string } }, StyleLibraryDeleteResponse>
  }
  '/api/ai-upstreams/mogu/portal': {
    $get: JsonEndpoint<{}, MoguPortalLink>
  }
  '/api/admin/ai-upstreams/mogu': {
    $get: JsonEndpoint<{}, MoguReferralSettings>
    $put: JsonEndpoint<{ json: SaveMoguReferralSettings }, MoguReferralSettings>
  }
  '/api/admin/ai-upstreams/mogu/users/:userId': {
    $get: JsonEndpoint<{ param: { userId: string } }, MoguUserInvite>
    $put: JsonEndpoint<{ param: { userId: string }; json: MoguUserInvite }, MoguUserInvite>
  }
  '/api/account/membership': {
    $get: JsonEndpoint<{}, AccountMembershipResponse>
  }
  '/api/account/membership/plans': {
    $get: JsonEndpoint<{}, AccountMembershipCatalogResponse>
  }
  '/api/account/membership/orders': {
    $get: JsonEndpoint<{ query?: Partial<MembershipOrderListQuery> }, MembershipOrderListResponse>
    $post: JsonEndpoint<{ json: CreateMembershipOrder }, MembershipOrderResponse, 201>
  }
  '/api/account/membership/orders/:orderId': {
    $get: JsonEndpoint<{ param: { orderId: string }; query?: { sync?: 'true' | 'false' } }, MembershipOrderResponse>
  }
  '/api/account/membership/orders/:orderId/cancel': {
    $post: JsonEndpoint<{ param: { orderId: string } }, MembershipOrderResponse>
  }
  '/api/account/invites': {
    $get: JsonEndpoint<{}, AccountInviteOverviewResponse>
  }
  '/api/account/invites/invitations': {
    $get: JsonEndpoint<{ query?: Partial<AccountInvitationListQuery> }, AccountInvitationListResponse>
  }
  '/api/account/invites/rotate': {
    $post: JsonEndpoint<{}, AccountInviteOverviewResponse>
  }
  '/api/vouchers/redeem': {
    $post: JsonEndpoint<{ json: { code: string } }, { item: VoucherRedemptionResult }>
  }
  '/api/vouchers/redemptions': {
    $get: JsonEndpoint<{ query?: { cursor?: string } }, { items: AccountVoucherRedemption[]; nextCursor?: string }>
  }
  '/api/admin/vouchers/batches': {
    $post: JsonEndpoint<{ json: CreateVoucherBatch }, { item: VoucherBatchCreated }, 201>
    $get: JsonEndpoint<{ query?: VoucherBatchListQuery }, VoucherBatchList>
  }
  '/api/admin/vouchers/batches/:batchId': {
    $get: JsonEndpoint<{ param: { batchId: string } }, { item: VoucherBatch }>
  }
  '/api/admin/vouchers/batches/:batchId/revoke': {
    $post: JsonEndpoint<{ param: { batchId: string } }, { success: true; revokedCount: number }>
  }
  '/api/admin/vouchers/redemptions': {
    $get: JsonEndpoint<{ query?: VoucherRedemptionQuery }, VoucherRedemptionList>
  }
  '/api/invites/:code': {
    $get: JsonEndpoint<{ param: { code: string } }, PublicInvite>
  }
  '/api/admin/growth/switch': {
    $get: JsonEndpoint<{}, GrowthSwitchView>
    $put: JsonEndpoint<{ json: SaveGrowthSwitch }, GrowthSwitchView>
  }
  '/api/admin/growth/membership-import/inspect': {
    $post: JsonEndpoint<{ form: { file: File } }, { worksheets: string[] }>
  }
  '/api/admin/growth/membership-import/preview': {
    $post: JsonEndpoint<{ form: { file: File; tierId: string; worksheet: string } }, MembershipImportPreview>
  }
  '/api/admin/growth/membership-import/batches': {
    $post: JsonEndpoint<{ json: MembershipImportExecute }, { item: MembershipImportBatch }, 201>
    $get: JsonEndpoint<{ query: { cursor?: string } }, MembershipImportBatchList>
  }
  '/api/admin/growth/membership-import/batches/:batchId': {
    $get: JsonEndpoint<{ param: { batchId: string } }, { item: MembershipImportBatch }>
  }
  '/api/admin/growth/membership-import/batches/:batchId/run': {
    $post: JsonEndpoint<{ param: { batchId: string } }, { item: MembershipImportBatch }>
  }
  '/api/admin/growth/tiers': {
    $get: JsonEndpoint<{}, MembershipTierListResponse>
    $post: JsonEndpoint<{ json: SaveMembershipTier }, MembershipTierResponse, 201>
  }
  '/api/admin/growth/tiers/order': {
    $put: JsonEndpoint<{ json: ReorderMembershipTiers }, { success: true }>
  }
  '/api/admin/growth/tiers/:tierId': {
    $put: JsonEndpoint<{ param: { tierId: string }; json: SaveMembershipTier }, MembershipTierResponse>
    $delete: JsonEndpoint<{ param: { tierId: string } }, { success: true }>
  }
  '/api/admin/growth/tiers/:tierId/default': {
    $post: JsonEndpoint<{ param: { tierId: string } }, { success: true }>
  }
  '/api/admin/growth/enforcement': {
    $put: JsonEndpoint<{ json: SaveQuotaEnforcement }, QuotaEnforcementView>
  }
  '/api/admin/growth/invite-policy': {
    $get: JsonEndpoint<{}, InvitePolicyView>
    $put: JsonEndpoint<{ json: SaveInvitePolicy }, InvitePolicyView>
  }
  '/api/admin/growth/access': {
    $get: JsonEndpoint<{}, MembershipAccessView>
    $put: JsonEndpoint<{ json: SaveMembershipAccess }, MembershipAccessView>
  }
  '/api/admin/growth/overview': {
    $get: JsonEndpoint<{ query?: GrowthAnalyticsQuery }, GrowthOverviewResponse>
  }
  '/api/admin/user-activity/overview': {
    $get: JsonEndpoint<{ query?: UserActivityQuery }, UserActivityOverviewResponse>
  }
  '/api/admin/user-activity/users': {
    $get: JsonEndpoint<{ query: UserActivityUserQuery }, UserActivityUsersResponse>
  }
  '/api/admin/user-activity/visitors': {
    $get: JsonEndpoint<{ query: UserActivityVisitUsersQuery }, UserActivityVisitUsersResponse>
  }
  '/api/user-activity/visit': {
    $post: JsonEndpoint<{}, { recorded: boolean }>
  }
  '/api/admin/growth/members': {
    $get: JsonEndpoint<{ query?: GrowthMemberQuery }, GrowthMemberListResponse>
  }
  '/api/admin/growth/orders': {
    $get: JsonEndpoint<{ query?: Partial<AdminMembershipOrderListQuery> }, AdminMembershipOrderListResponse>
  }
  '/api/admin/growth/orders/:orderId': {
    $get: JsonEndpoint<{ param: { orderId: string } }, AdminMembershipOrderResponse>
  }
  '/api/admin/growth/orders/:orderId/cancel': {
    $post: JsonEndpoint<{ param: { orderId: string } }, AdminMembershipOrderResponse>
  }
  '/api/admin/payments/methods': {
    $get: JsonEndpoint<{}, PaymentMethodListResponse>
    $post: JsonEndpoint<{ json: SavePaymentMethod }, PaymentMethodResponse, 201>
  }
  '/api/admin/payments/methods/:methodId': {
    $put: JsonEndpoint<{ param: { methodId: string }; json: UpdatePaymentMethod }, PaymentMethodResponse>
    $delete: JsonEndpoint<{ param: { methodId: string }; query: { revision: number } }, { success: true }>
  }
  '/api/admin/payments/methods/:methodId/enabled': {
    $put: JsonEndpoint<{ param: { methodId: string }; json: SetPaymentMethodEnabled }, PaymentMethodResponse>
  }
  '/api/admin/payments/methods/:methodId/test': {
    $post: JsonEndpoint<{ param: { methodId: string } }, TestPaymentMethodResponse>
  }
  '/api/admin/payments/:paymentId': {
    $get: JsonEndpoint<{ param: { paymentId: string } }, AdminPaymentResponse>
  }
  '/api/admin/payments/:paymentId/sync': {
    $post: JsonEndpoint<{ param: { paymentId: string } }, AdminPaymentResponse>
  }
  '/api/admin/growth/users/:userId/membership': {
    $put: JsonEndpoint<{ param: { userId: string }; json: UpdateAdminUserMembership }, AdminUserResponse>
  }
  '/api/account/me': {
    $get: JsonEndpoint<{}, AccountProfileResponse>
  }
  '/api/account/profile': {
    $patch: JsonEndpoint<{ json: UpdateAccountProfileInput }, AccountProfileResponse>
  }
  '/api/account/avatar': {
    $post: JsonEndpoint<{ form: AccountAvatarForm }, AccountProfileResponse>
  }
  '/api/account/avatar/content': {
    $get: RedirectEndpoint<{ query?: PrivateContentQuery }>
  }
  '/api/account/users/:userId/avatar/content': {
    $get: RedirectEndpoint<{ param: { userId: string }; query: UserAvatarContentQuery }>
  }
  '/api/account/password': {
    $patch: JsonEndpoint<{ json: ChangePasswordInput }, ChangePasswordResponse>
  }
  '/api/account/preferences': {
    $patch: JsonEndpoint<{ json: UpdateAccountPreferencesInput }, AccountProfileResponse>
  }
  '/api/account/storage': {
    $get: JsonEndpoint<{}, StorageUsageResponse>
  }
  '/api/account/storage/objects': {
    $get: JsonEndpoint<{ query?: StorageObjectListQuery }, StorageObjectListResponse>
  }
  '/api/account/storage/objects/:mediaObjectId/usage': {
    $get: JsonEndpoint<{ param: { mediaObjectId: string } }, StorageObjectUsageResponse>
  }
  '/api/account/storage/objects/delete': {
    $post: JsonEndpoint<{ json: StorageObjectIdsInput }, StorageMutationResponse>
  }
  '/api/account/storage/objects/restore': {
    $post: JsonEndpoint<{ json: StorageObjectIdsInput }, StorageMutationResponse>
  }
  '/api/account/storage/objects/expire': {
    $post: JsonEndpoint<{ json: StorageObjectIdsInput }, StorageMutationResponse>
  }
  '/api/account/storage/trash/empty': {
    $post: JsonEndpoint<{}, StorageMutationResponse>
  }
  '/api/account/billing': {
    $get: JsonEndpoint<{}, AccountBillingOverview>
  }
  '/api/account/ai-credentials': {
    $get: JsonEndpoint<{}, AiCredentialOverviewResponse>
    $post: JsonEndpoint<{ json: CreateAiCredential }, AiCredentialResponse, 201>
  }
  '/api/account/ai-credentials/bundles': {
    $post: JsonEndpoint<{ json: CreateAiCredentialBundleInput }, { items: AiCredential[] }, 201>
  }
  '/api/account/ai-credentials/bundles/models': {
    $post: JsonEndpoint<{ json: DiscoverUpstreamModels }, { models: string[]; errorCode?: string }>
  }
  '/api/account/ai-credentials/bundles/:bundleId': {
    $patch: JsonEndpoint<{ json: UpdateAiCredentialBundle; param: { bundleId: string } }, { items: AiCredential[] }>
  }
  '/api/account/ai-credentials/:credentialId': {
    $patch: JsonEndpoint<{ json: UpdateAiCredential; param: { credentialId: string } }, AiCredentialResponse>
    $delete: JsonEndpoint<{ param: { credentialId: string } }, DeleteAiCredentialResponse>
  }
  '/api/account/ai-credentials/:credentialId/verify': {
    $post: JsonEndpoint<{ param: { credentialId: string } }, VerifyAiCredentialResponse>
  }
  '/api/account/ai-credentials/:credentialId/retire': {
    $post: JsonEndpoint<{ json: RetireAiCredential; param: { credentialId: string } }, AiCredentialResponse>
  }
  '/api/account/ai-credentials/:credentialId/restore': {
    $post: JsonEndpoint<{ param: { credentialId: string } }, AiCredentialResponse>
  }
  '/api/account/ai-credentials/:credentialId/revoke': {
    $post: JsonEndpoint<{ json: RevokeAiCredential; param: { credentialId: string } }, AiCredentialResponse>
  }
  '/api/account/ai-credentials/settings/:capability': {
    $patch: JsonEndpoint<{
      json: UpdateAiCapabilitySetting
      param: { capability: 'image' | 'video' | 'llm' }
    }, AiCapabilitySettingResponse>
  }
  '/api/media-review/availability': {
    $get: JsonEndpoint<{}, MediaReviewAvailability>
  }
  '/api/media-review/bindings': {
    $get: JsonEndpoint<{}, { items: MediaReviewBinding[] }>
  }
  '/api/media-review/bindings/:credentialId': {
    $put: JsonEndpoint<{ json: SaveMediaReviewBinding; param: { credentialId: string } }, { item: MediaReviewBinding }>
    $delete: JsonEndpoint<{ param: { credentialId: string } }, { success: true }>
  }
  '/api/media-review/bindings/:credentialId/check': {
    $post: JsonEndpoint<{ param: { credentialId: string } }, { item: MediaReviewBinding }>
  }
  '/api/admin/media-review/bindings': {
    $get: JsonEndpoint<{}, { items: MediaReviewBinding[] }>
  }
  '/api/admin/media-review/bindings/:channelId': {
    $put: JsonEndpoint<{ json: SaveMediaReviewBinding; param: { channelId: string } }, { item: MediaReviewBinding }>
    $delete: JsonEndpoint<{ param: { channelId: string } }, { success: true }>
  }
  '/api/admin/media-review/bindings/:channelId/check': {
    $post: JsonEndpoint<{ param: { channelId: string } }, { item: MediaReviewBinding }>
  }
  '/api/language-models': {
    $get: JsonEndpoint<{}, LanguageModelListResponse>
  }
  '/api/language-models/preferences': {
    $get: JsonEndpoint<{ query?: LanguageModelPreferencesQuery }, AccountLanguageModelsResponse>
    $put: JsonEndpoint<{ json: UpdateLanguageModelPreferences }, AccountLanguageModelsResponse>
  }
  '/api/language-models/probe': {
    $post: JsonEndpoint<{ json: MediaProbeRequest }, MediaProbeResponse>
  }
  '/api/language-models/platform': {
    $get: JsonEndpoint<{}, PlatformLanguageModelsResponse>
  }
  '/api/admin/language-models': {
    $get: JsonEndpoint<{}, LanguageModelListResponse>
    $post: JsonEndpoint<{ json: CreateLanguageModel }, { item: LanguageModelEntry }, 201>
  }
  '/api/admin/language-models/order': {
    $put: JsonEndpoint<{ json: ReorderLanguageModels }, LanguageModelListResponse>
  }
  '/api/admin/language-models/:modelId': {
    $put: JsonEndpoint<{ json: UpdateLanguageModel; param: { modelId: string } }, { item: LanguageModelEntry }>
    $delete: JsonEndpoint<{ param: { modelId: string } }, { success: true }>
  }
  '/api/admin/auth/settings': {
    $get: JsonEndpoint<{}, AdminAuthOverview>
    $put: JsonEndpoint<{ json: UpdateAuthPolicy }, AdminAuthOverview>
  }
  '/api/admin/auth/users/:userId': {
    $get: JsonEndpoint<{ param: { userId: string } }, AdminUserAuth>
  }
  '/api/admin/auth/users/:userId/reset': {
    $post: JsonEndpoint<{ param: { userId: string }; json: { scope: 'phone' | 'password'; reason: string } }, AdminUserAuth>
  }
  '/api/admin/auth/ip': {
    $get: JsonEndpoint<{ query: { ip: string } }, AdminIpAuth>
  }
  '/api/admin/auth/ip/reset': {
    $post: JsonEndpoint<{ json: { ip: string; reason: string } }, AdminIpAuth>
  }
  '/api/admin/packs': {
    $get: JsonEndpoint<{}, PlatformPackListResponse>
  }
  '/api/admin/packs/:kind/promote': {
    $post: JsonEndpoint<{
      json: PromotePlatformPackRequest
      param: { kind: PlatformPackKind }
    }, PlatformPackResponse>
  }
  '/api/admin/packs/:kind/reset': {
    $post: JsonEndpoint<{ param: { kind: PlatformPackKind } }, PlatformPackResponse>
  }
  '/api/admin/system-settings': {
    $get: JsonEndpoint<{}, SystemSettingsOverview>
  }
  '/api/admin/system-settings/account-generation-defaults': {
    $get: JsonEndpoint<{}, AccountGenerationDefaultsView>
    $put: JsonEndpoint<{ json: SaveAccountGenerationDefaults }, AccountGenerationDefaultsView>
  }
  '/api/admin/system-settings/models': {
    $get: JsonEndpoint<{}, SystemModelOptions>
    $post: JsonEndpoint<{ json: AddSystemModel }, SystemModelOptions>
  }
  '/api/admin/system-settings/browser-access': {
    $get: JsonEndpoint<{}, BrowserAccessView>
    $put: JsonEndpoint<{ json: SaveBrowserAccess }, BrowserAccessView>
    $delete: JsonEndpoint<{ json: { expectedRevision: number } }, BrowserAccessView>
  }
  '/api/admin/system-settings/runtime-tuning': {
    $get: JsonEndpoint<{}, RuntimeTuningView>
    $put: JsonEndpoint<{ json: SaveRuntimeTuning }, RuntimeTuningView>
    $delete: JsonEndpoint<{ json: { expectedRevision: number } }, RuntimeTuningView>
  }
  '/api/admin/system-settings/:provider': {
    $put: JsonEndpoint<{ param: { provider: SystemProvider }; json: SaveSystemProvider }, SystemSettingsOverview>
    $delete: JsonEndpoint<{ param: { provider: SystemProvider }; json: { expectedRevision: number } }, SystemSettingsOverview>
  }
  '/api/admin/system-settings/:provider/channels': {
    $post: JsonEndpoint<{ param: { provider: SystemProvider }; json: CreatePlatformChannel }, SystemSettingsOverview, 201>
  }
  '/api/admin/system-settings/:provider/routes': {
    $put: JsonEndpoint<{ param: { provider: SystemProvider }; json: SavePlatformModelRoute }, SystemSettingsOverview>
  }
  '/api/admin/system-settings/bundles': {
    $post: JsonEndpoint<{ json: CreatePlatformBundle }, SystemSettingsOverview, 201>
  }
  '/api/admin/system-settings/bundles/models': {
    $post: JsonEndpoint<{ json: DiscoverPlatformUpstreamModels }, { models: string[]; errorCode?: string }>
  }
  '/api/admin/system-settings/bundles/:bundleId': {
    $patch: JsonEndpoint<{ param: { bundleId: string }; json: UpdatePlatformBundle }, SystemSettingsOverview>
    $delete: JsonEndpoint<{ param: { bundleId: string } }, SystemSettingsOverview>
  }
  '/api/admin/system-settings/channels/:channelId': {
    $patch: JsonEndpoint<{ param: { channelId: string }; json: UpdatePlatformChannel }, SystemSettingsOverview>
    $delete: JsonEndpoint<{ param: { channelId: string }; json: { expectedRevision: number } }, SystemSettingsOverview>
  }
  '/api/admin/system-settings/channels/:channelId/test': {
    $post: JsonEndpoint<{ param: { channelId: string } }, TestPlatformChannelResponse>
  }
  '/api/admin/users': {
    $post: JsonEndpoint<{ json: CreateAdminUserInput }, AdminUserResponse>
    $get: JsonEndpoint<{ query?: AdminUserListQuery }, AdminUserListResponse>
  }
  '/api/admin/users/:userId': {
    $get: JsonEndpoint<{ param: { userId: string } }, AdminUserDetailResponse>
  }
  '/api/admin/users/:userId/status': {
    $patch: JsonEndpoint<{ json: UpdateAdminUserStatusInput; param: { userId: string } }, AdminUserResponse>
  }
  '/api/admin/users/:userId/impersonation': {
    $post: JsonEndpoint<{
      json: CreateAdminImpersonationLinkInput
      param: { userId: string }
    }, AdminImpersonationLinkResponse>
    $get: JsonEndpoint<{ param: { userId: string } }, AdminImpersonationGrantListResponse>
  }
  '/api/admin/users/:userId/impersonation/:grantId': {
    $delete: JsonEndpoint<{ param: { grantId: string; userId: string } }, { revoked: boolean }>
  }
  '/api/admin/users/:userId/block': {
    $post: JsonEndpoint<{ json: BlockAdminUserInput; param: { userId: string } }, AdminUserResponse>
    $delete: JsonEndpoint<{ json: UnblockAdminUserInput; param: { userId: string } }, AdminUserResponse>
  }
  '/api/admin/pricing/models': {
    $get: JsonEndpoint<{}, AdminPricingCatalogResponse>
  }
  '/api/admin/pricing/rules': {
    $get: JsonEndpoint<{ query?: AdminPricingRuleListQuery }, AdminPricingRuleListResponse>
    $post: JsonEndpoint<{ json: CreateAdminPricingRuleInput }, AdminPricingRuleResponse>
  }
  '/api/admin/pricing/rules/:ruleId': {
    $patch: JsonEndpoint<{
      json: UpdateAdminPricingRuleInput
      param: { ruleId: string }
    }, AdminPricingRuleResponse>
    $delete: JsonEndpoint<{ param: { ruleId: string } }, { deleted: boolean }>
  }
  '/api/admin/users/:userId/risk': {
    $patch: JsonEndpoint<{ json: UpdateAdminUserRiskInput; param: { userId: string } }, AdminUserResponse>
  }
  '/api/admin/users/:userId/role': {
    $patch: JsonEndpoint<{ json: UpdateAdminUserRoleInput; param: { userId: string } }, AdminUserResponse>
  }
  '/api/admin/users/:userId/ai-process': {
    $patch: JsonEndpoint<{ json: UpdateAdminUserAiProcessInput; param: { userId: string } }, AdminUserResponse>
  }
  '/api/admin/users/:userId/credits': {
    $post: JsonEndpoint<{ json: AdjustAdminUserCreditsInput; param: { userId: string } }, AdminCreditAdjustmentResponse>
  }
  '/api/admin/users/:userId/billing/overview': {
    $get: JsonEndpoint<{ param: { userId: string } }, AdminUserBillingOverviewResponse>
  }
  '/api/admin/users/:userId/billing/trend': {
    $get: JsonEndpoint<{ param: { userId: string }; query: BillingTrendQuery }, BillingTrendResponse>
  }
  '/api/admin/users/:userId/billing/transactions': {
    $get: JsonEndpoint<{ param: { userId: string }; query?: BillingTransactionsQuery }, BillingTransactionListResponse>
  }
  '/api/admin/users/:userId/billing/transactions/:transactionId': {
    $get: JsonEndpoint<{ param: { transactionId: string; userId: string } }, BillingTransactionDetailResponse>
  }
  '/api/admin/users/:userId/storage': {
    $get: JsonEndpoint<{ param: { userId: string } }, AdminUserStorageOverviewResponse>
  }
  '/api/admin/users/:userId/storage/objects': {
    $get: JsonEndpoint<{ param: { userId: string }; query?: AdminStorageObjectListQuery }, AdminStorageObjectListResponse>
  }
  '/api/admin/users/:userId/storage/quota': {
    $patch: JsonEndpoint<{ json: UpdateAdminUserStorageQuotaInput; param: { userId: string } }, AdminUserStorageOverviewResponse>
  }
  '/api/admin/users/:userId/storage/objects/delete': {
    $post: JsonEndpoint<{ json: AdminStorageObjectAction; param: { userId: string } }, StorageMutationResponse>
  }
  '/api/admin/users/:userId/storage/objects/restore': {
    $post: JsonEndpoint<{ json: AdminStorageObjectAction; param: { userId: string } }, StorageMutationResponse>
  }
  '/api/admin/users/:userId/storage/objects/expire': {
    $post: JsonEndpoint<{ json: AdminStorageObjectAction; param: { userId: string } }, StorageMutationResponse>
  }
  '/api/admin/users/:userId/storage/orphans': {
    $post: JsonEndpoint<{ json: StorageOrphanScanInput; param: { userId: string } }, StorageOrphanScanResponse>
  }
  '/api/admin/storage/policy': {
    $get: JsonEndpoint<{}, StorageRetentionPolicyResponse>
    $put: JsonEndpoint<{ json: UpdateStorageRetentionPolicyInput }, StorageRetentionPolicyResponse>
  }
  '/api/admin/storage/runtime/policy': {
    $get: JsonEndpoint<{}, RuntimeRetentionResponse>
    $put: JsonEndpoint<{ json: UpdateRuntimeRetentionPolicyInput }, RuntimeRetentionResponse>
  }
  '/api/admin/storage/runtime/preview': {
    $get: JsonEndpoint<{}, RuntimeRetentionPreviewResponse>
  }
  '/api/admin/storage/runtime/runs': {
    $get: JsonEndpoint<{}, RuntimeRetentionRunsResponse>
  }
  '/api/admin/storage/cleanup/preview': {
    $get: JsonEndpoint<{ query?: { userId?: string } }, StorageCleanupPreviewResponse>
  }
  '/api/admin/storage/cleanup/runs': {
    $get: JsonEndpoint<{ query?: StorageCleanupRunListQuery }, StorageCleanupRunListResponse>
    $post: JsonEndpoint<{ json: StartStorageCleanupInput }, StorageCleanupRunResponse, 201>
  }
  '/api/admin/tasks': {
    $get: JsonEndpoint<{ query?: AdminTaskListQuery }, AdminTaskListResponse>
  }
  '/api/admin/tasks/aggregate': {
    $get: JsonEndpoint<{ query?: AdminTaskAggregateQuery }, AdminTaskAggregateResponse>
  }
  '/api/admin/tasks/:taskId': {
    $get: JsonEndpoint<{ param: { taskId: string } }, AdminTaskDetailResponse>
  }
  '/api/admin/tasks/:taskId/resources/:resourceId/content': {
    $get: RedirectEndpoint<{
      param: { resourceId: string; taskId: string }
      query?: Pick<PrivateContentQuery, '_r'>
    }>
  }
  '/api/platform/ai-settings': {
    $get: JsonEndpoint<{}, PublicAiPlatformSettingsResponse>
    $patch: JsonEndpoint<{ json: UpdatePlatformAiSettings }, PlatformAiReadinessResponse>
  }
  '/api/platform/ai-settings/readiness': {
    $get: JsonEndpoint<{}, PlatformAiReadinessResponse>
  }
  '/api/billing/overview': {
    $get: JsonEndpoint<{}, BillingOverviewResponse>
  }
  '/api/billing/transactions': {
    $get: JsonEndpoint<{ query?: BillingTransactionsQuery }, BillingTransactionListResponse>
  }
  '/api/billing/trend': {
    $get: JsonEndpoint<{ query: BillingTrendQuery }, BillingTrendResponse>
  }
  '/api/billing/transactions/:id': {
    $get: JsonEndpoint<{ param: { id: string } }, BillingTransactionDetailResponse>
  }
  '/api/auth/config': {
    $get: JsonEndpoint<{}, AuthConfig>
  }
  '/api/auth/login': {
    $post: JsonEndpoint<{ json: LoginInput }, AuthResponse>
  }
  '/api/auth/register': {
    $post: JsonEndpoint<{ json: RegisterInput }, AuthResponse, 201>
  }
  '/api/auth/sms/code': {
    $post: JsonEndpoint<{ json: SendSmsCodeInput }, SendSmsCodeResponse>
  }
  '/api/auth/sms/login': {
    $post: JsonEndpoint<{ json: SmsLoginInput }, AuthResponse>
  }
  '/api/auth/sms/register': {
    $post: JsonEndpoint<{ json: SmsRegisterInput }, AuthResponse, 201>
  }
  '/api/auth/methods': {
    $get: JsonEndpoint<{}, AccountAuthMethods>
  }
  '/api/auth/phone/code': {
    $post: JsonEndpoint<{ json: SendPhoneBindingCodeInput }, SendSmsCodeResponse>
  }
  '/api/auth/password/code': {
    $post: JsonEndpoint<{ json: SendPasswordSetupCodeInput }, SendSmsCodeResponse>
  }
  '/api/auth/password/setup': {
    $post: JsonEndpoint<{ json: SetInitialPasswordInput }, ChangePasswordResponse>
  }
  '/api/auth/phone/bind': {
    $post: JsonEndpoint<{ json: BindPhoneInput }, AccountProfileResponse>
  }
  '/api/auth/impersonate': {
    $post: JsonEndpoint<{ json: RedeemImpersonationLinkInput }, AuthResponse>
  }
  '/api/auth/session': {
    $get: JsonEndpoint<{}, AuthResponse>
  }
  '/api/auth/logout': {
    $post: JsonEndpoint<{}, LogoutResponse>
  }
  '/api/health': {
    $get: JsonEndpoint<
      {},
      {
        service: string
        status: 'ok'
        timestamp: string
      }
    >
  }
  '/api/agent/chains': {
    $get: JsonEndpoint<{}, ChainCatalogResponse>
  }
  '/api/agent/prompt-packages': {
    $get: JsonEndpoint<{}, PromptPackageListResponse>
    $post: JsonEndpoint<{ json: CreatePromptPackageRequest }, PromptPackageResponse, 201>
  }
  '/api/agent/prompt-packages/import': {
    $post: JsonEndpoint<{ json: ImportPromptPackageRequest }, PromptPackageResponse, 201>
  }
  '/api/agent/prompt-packages/:packageId': {
    $patch: JsonEndpoint<{ json: UpdatePromptPackageRequest; param: { packageId: string } }, PromptPackageResponse>
    $delete: JsonEndpoint<{ param: { packageId: string } }, PromptPackageDeleteResponse>
  }
  '/api/agent/prompt-packages/:packageId/deactivate': {
    $post: JsonEndpoint<{ param: { packageId: string } }, PromptPackageDeleteResponse>
  }
  '/api/agent/prompt-packages/:packageId/activate': {
    $post: JsonEndpoint<{ param: { packageId: string } }, PromptPackageResponse>
  }
  '/api/agent/prompt-packages/:packageId/export': {
    $get: JsonEndpoint<{ param: { packageId: string } }, PromptPackageExportResponse>
  }
  '/api/agent/prompt-packages/:packageId/chains/:chainKey/prompt-modules': {
    $get: JsonEndpoint<{ param: { chainKey: string; packageId: string } }, PromptPackageModuleListResponse>
    $put: JsonEndpoint<{ json: ReplacePromptModulesRequest; param: { chainKey: string; packageId: string } }, PromptPackageModuleListResponse>
  }
  '/api/agent/prompt-packages/:packageId/chains/:chainKey/prompt-preview': {
    $get: JsonEndpoint<{ param: { chainKey: string; packageId: string } }, PromptPackagePreviewResponse>
  }
  '/api/agent/generation-profile': {
    $get: JsonEndpoint<{ query?: GenerationProfileQuery }, GenerationProfileResponse>
    $put: JsonEndpoint<{ json: UpsertGenerationProfileRequest }, GenerationProfileResponse>
  }
  '/api/agent/generation-profile/layer': {
    $get: JsonEndpoint<{ query: GenerationProfileLayerQuery }, GenerationProfileLayerResponse>
    $put: JsonEndpoint<{ json: UpsertGenerationProfileLayerRequest }, GenerationProfileLayerResponse>
  }
  '/api/agent/context-settings': {
    $get: JsonEndpoint<{}, AgentContextSettingsResponse>
    $put: JsonEndpoint<{ json: UpsertAgentContextSettingsRequest }, AgentContextSettingsResponse>
  }
  '/api/agent/style-profile/history': { $get: JsonEndpoint<{ query: StyleProfileScopeQuery }, { items: StyleRevision[] }> }
  '/api/agent/style-profile': {
    $get: JsonEndpoint<{ query: StyleProfileScopeQuery }, StyleProfileResponse>
    $put: JsonEndpoint<{ json: UpsertStyleProfileRequest; query: StyleProfileScopeQuery }, StyleProfileResponse>
    $delete: JsonEndpoint<{ query: StyleProfileScopeQuery }, DeleteStyleProfileResponse>
  }
  '/api/agent/style-profile/restore': {
    $post: JsonEndpoint<{ json: RestoreStyleProfileRequest; query: StyleProfileScopeQuery }, StyleProfileResponse>
  }
  '/api/agent/plans/:planId': {
    $get: JsonEndpoint<{ param: { planId: string } }, AgentPlanResponse>
  }
  '/api/agent/plans/:planId/recompile-assets': {
    $post: JsonEndpoint<{ param: { planId: string } }, AgentPlanResponse>
  }
  '/api/projects/:projectId/episodes': {
    $get: JsonEndpoint<{ param: { projectId: string } }, EpisodeListResponse>
    $post: JsonEndpoint<{ json: CreateEpisodeRequest; param: { projectId: string } }, EpisodeResponse, 201>
  }
  '/api/projects/:projectId/studio': {
    $get: JsonEndpoint<{ param: { projectId: string } }, { item: StudioOverview }>
  }
  '/api/projects/:projectId/studio/batches/:batchId/confirmation': {
    $get: JsonEndpoint<{ param: { projectId: string; batchId: string } }, { item: StudioSplitConfirmationPreview }>
    $post: JsonEndpoint<{ param: { projectId: string; batchId: string }; json: { expectedVersion: number; fingerprint: string } }, { item: StudioOverview }>
  }
  '/api/projects/:projectId/studio/operations': {
    $post: JsonEndpoint<{ param: { projectId: string }; json: CreateStudioOperation }, { item: StudioOperation }, 201>
  }
  '/api/projects/:projectId/studio/operations/:operationId': {
    $patch: JsonEndpoint<{ param: { projectId: string; operationId: string }; json: { action: 'pause' | 'resume' | 'retry' | 'cancel' } }, { item: StudioOperation }>
  }
  '/api/projects/:projectId/studio/numbering-repair': {
    $get: JsonEndpoint<{ param: { projectId: string } }, { item: StudioNumberingRepair }>
    $post: JsonEndpoint<{ param: { projectId: string }; json: { fingerprint: string; acknowledgeExistingEpisodeRenumbering: boolean } }, { item: StudioNumberingRepair }>
  }
  '/api/projects/:projectId/script-batches': {
    $get: JsonEndpoint<{ param: { projectId: string } }, ScriptBatchListResponse>
    $post: JsonEndpoint<{ json: CreateScriptBatchRequest; param: { projectId: string } }, ScriptBatchResponse, 201>
    $delete: JsonEndpoint<{ param: { projectId: string } }, { success: true }>
  }
  '/api/episodes/:id': {
    $get: JsonEndpoint<{ param: { id: string } }, EpisodeResponse>
    $patch: JsonEndpoint<{ json: UpdateEpisodeRequest; param: { id: string } }, EpisodeResponse>
    $delete: JsonEndpoint<{ param: { id: string } }, DeleteEpisodeResponse>
  }
  '/api/episodes/:id/exports': {
    $post: BinaryEndpoint<{ json: EpisodeExportRequest; param: { id: string } }>
  }
  '/api/workflows/:workflowId/episode': {
    $get: JsonEndpoint<{ param: { workflowId: string } }, WorkflowEpisodeResponse>
  }
  '/api/workflows/:id/story-documents': {
    $post: JsonEndpoint<{ json: PinWorkflowStoryboardRequest; param: { id: string } }, StoryDocumentResponse, 201>
  }
  '/api/episodes/:id/assets': {
    $get: JsonEndpoint<{ param: { id: string } }, EpisodeAssetListResponse>
  }
  '/api/episodes/:id/assets/:assetId': {
    $put: JsonEndpoint<{ param: { assetId: string; id: string } }, EpisodeAssetMembershipResponse>
    $delete: JsonEndpoint<{ param: { assetId: string; id: string } }, EpisodeAssetMembershipResponse>
  }
  '/api/episodes/:id/assets/:assetId/usages': {
    $put: JsonEndpoint<{
      json: { usages: EpisodeAssetUsage[] }
      param: { assetId: string; id: string }
    }, EpisodeAssetMembershipResponse>
  }
  '/api/story-documents': {
    $get: JsonEndpoint<{ query: ListStoryDocumentsQuery }, StoryDocumentListResponse>
    $post: JsonEndpoint<{ json: CreateStoryDocumentInput }, StoryDocumentResponse, 201>
  }
  '/api/story-documents/:id': {
    $get: JsonEndpoint<{ param: { id: string } }, StoryDocumentResponse>
    $put: JsonEndpoint<{ json: SaveStoryDocumentInput; param: { id: string } }, StoryDocumentResponse>
  }
  '/api/story-documents/:id/finalize': {
    $post: JsonEndpoint<{ param: { id: string } }, StoryDocumentResponse>
  }
  '/api/story-documents/:id/revisions': {
    $get: JsonEndpoint<{ param: { id: string }; query?: ListStoryDocumentRevisionsQuery }, StoryDocumentRevisionListResponse>
  }
  '/api/story-documents/:id/history': {
    $get: JsonEndpoint<{ param: { id: string }; query?: { cursor?: string; limit?: number } }, StoryDocumentHistoryResponse>
  }
  '/api/story-documents/:id/versions/:version': {
    $get: JsonEndpoint<{ param: { id: string; version: string } }, { item: StoryDocumentVersion }>
  }
  '/api/story-documents/:id/diff': {
    $get: JsonEndpoint<{
      param: { id: string }
      query: { fromVersion: number; toVersion: number }
    }, { item: StoryDocumentDiff }>
  }
  '/api/story-documents/:id/restore': {
    $post: JsonEndpoint<{
      json: { expectedCurrentVersion: number; sourceVersion: number }
      param: { id: string }
    }, StoryDocumentResponse>
  }
  '/api/story-documents/:id/proposals/:proposalId': {
    $get: JsonEndpoint<{ param: { id: string; proposalId: string } }, { item: StoryDocumentProposal }>
  }
  '/api/story-documents/:id/proposals/:proposalId/decisions': {
    $patch: JsonEndpoint<{
      json: { decisions: Record<string, StoryDocumentProposalDecision> }
      param: { id: string; proposalId: string }
    }, { item: StoryDocumentProposal }>
  }
  '/api/story-documents/:id/proposals/:proposalId/apply': {
    $post: JsonEndpoint<{
      json: { expectedCurrentVersion: number; resolvedContent?: string }
      param: { id: string; proposalId: string }
    }, ApplyStoryDocumentProposalResponse>
  }
  '/api/story-documents/:id/proposals/:proposalId/reject': {
    $post: JsonEndpoint<{
      json: { expectedStatus: 'pending' | 'conflict' | 'applied' | 'rejected' }
      param: { id: string; proposalId: string }
    }, { item: StoryDocumentProposal }>
  }
  '/api/agent/compile-preflight': {
    $post: JsonEndpoint<{ json: CompilePreflightRequest }, CompilePreflightResponse>
  }
  '/api/agent/prompt-module-suggestions': {
    $post: JsonEndpoint<{ json: AppendPromptModuleSuggestionRequest }, PromptPackageModuleListResponse>
  }
  '/api/story-assets/:id/production-recipe': {
    $patch: JsonEndpoint<{ json: UpdateStoryAssetProductionRecipeRequest; param: { id: string } }, StoryAssetResponse>
  }
  '/api/story-assets/:id/merge': {
    $post: JsonEndpoint<{ json: MergeStoryAssetsRequest; param: { id: string } }, MergeStoryAssetsResponse>
  }
  '/api/projects/:projectId/story-assets': {
    $get: JsonEndpoint<{ param: { projectId: string }; query?: ListStoryAssetsQuery }, StoryAssetListResponse>
    $post: JsonEndpoint<{ json: CreateStoryAssetRequest; param: { projectId: string } }, StoryAssetResponse, 201>
  }
  '/api/workflows/:workflowId/asset-scope': {
    $get: JsonEndpoint<{ param: { workflowId: string } }, AssetScopeResponse>
  }
  '/api/workflows/:workflowId/story-assets': {
    $get: JsonEndpoint<{ param: { workflowId: string }; query?: ListStoryAssetsQuery }, StoryAssetListResponse>
    $post: JsonEndpoint<{ json: CreateStoryAssetRequest; param: { workflowId: string } }, StoryAssetResponse, 201>
  }
  '/api/workflows/:workflowId/story-assets/move-to-project': {
    $post: JsonEndpoint<{ json: MoveWorkflowStoryAssetsRequest; param: { workflowId: string } }, MoveWorkflowStoryAssetsResponse>
  }
  '/api/story-assets/:id': {
    $get: JsonEndpoint<{ param: { id: string } }, StoryAssetResponse>
    $patch: JsonEndpoint<{ json: UpdateStoryAssetRequest; param: { id: string } }, StoryAssetResponse>
    $delete: JsonEndpoint<{ param: { id: string } }, DeleteStoryAssetResponse>
  }
  '/api/story-assets/:id/images': {
    $post: JsonEndpoint<{ json: BindStoryAssetImageRequest; param: { id: string } }, StoryAssetResponse, 201>
  }
  '/api/story-assets/:id/candidates': {
    $get: JsonEndpoint<{ param: { id: string } }, { items: StoryAssetImageCandidate[] }>
  }
  '/api/story-assets/:id/candidates/:candidateId/dismiss': {
    $post: JsonEndpoint<{ param: { id: string; candidateId: string } }, { accepted: true }>
  }
  '/api/story-assets/:id/candidates/:candidateId/retry': {
    $post: JsonEndpoint<{ param: { id: string; candidateId: string } }, { accepted: true }, 202>
  }
  '/api/story-assets/:id/candidates/:candidateId/adopt': {
    $post: JsonEndpoint<{ param: { id: string; candidateId: string } }, StoryAssetResponse>
  }
  '/api/story-assets/:id/variants': {
    $post: JsonEndpoint<{ json: CreateStoryAssetVariantRequest; param: { id: string } }, StoryAssetResponse, 201>
  }
  '/api/story-asset-variants/:id': {
    $patch: JsonEndpoint<{ json: UpdateStoryAssetVariantRequest; param: { id: string } }, StoryAssetResponse>
    $delete: JsonEndpoint<{ param: { id: string } }, DeleteStoryAssetResponse>
  }
  '/api/story-assets/:id/images/:imageId': {
    $patch: JsonEndpoint<{ json: UpdateStoryAssetImageRequest; param: { id: string; imageId: string } }, StoryAssetResponse>
    $delete: JsonEndpoint<{ param: { id: string; imageId: string } }, DeleteStoryAssetResponse>
  }
  '/api/story-assets/:id/voices': {
    $post: JsonEndpoint<{ json: BindStoryAssetVoiceRequest; param: { id: string } }, StoryAssetResponse, 201>
  }
  '/api/story-assets/:id/voices/:voiceId': {
    $delete: JsonEndpoint<{ param: { id: string; voiceId: string } }, DeleteStoryAssetResponse>
  }
  '/api/chat/threads': {
    $get: JsonEndpoint<{ query?: ListChatThreadsQuery }, ChatThreadListResponse>
    $post: JsonEndpoint<{ json: CreateChatThreadInput }, ChatThreadResponse, 201>
  }
  '/api/chat/threads/:threadId': {
    $patch: JsonEndpoint<{ json: UpdateChatThreadInput; param: { threadId: string } }, ChatThreadResponse>
  }
  '/api/chat/threads/:threadId/messages': {
    $get: JsonEndpoint<{ param: { threadId: string }; query?: Partial<ListChatMessagesQuery> }, ChatMessageListResponse>
    $post: JsonEndpoint<{ json: CreateChatMessageInput; param: { threadId: string } }, ChatMessageResponse, 201>
  }
  '/api/chat/threads/:threadId/attachments/prepare': {
    $post: JsonEndpoint<{ param: { threadId: string }; json: { mediaObjectId: string; name: string } }, Extract<import('@mina/contracts/modules/chat').ChatMessagePart, { type: 'file' }>>
  }
  '/api/chat/threads/:threadId/messages/:messageId': {
    $get: JsonEndpoint<{ param: { threadId: string; messageId: string } }, ChatMessageResponse>
  }
  '/api/chat/threads/:threadId/messages/:messageId/cancel': {
    $post: JsonEndpoint<{ param: { threadId: string; messageId: string } }, ChatMessageResponse>
  }
  '/api/chat/threads/:threadId/messages/:messageId/attachments/:partIndex/text': {
    $get: JsonEndpoint<{ param: { threadId: string; messageId: string; partIndex: string } }, import('@mina/contracts/modules/media/document-text').ExtractedDocument>
  }
  '/api/chat/threads/:threadId/messages/:messageId/retry': {
    $post: JsonEndpoint<{ param: { messageId: string; threadId: string } }, ChatMessageResponse>
  }
  '/api/chat/threads/:threadId/messages/:messageId/trace': {
    $get: JsonEndpoint<{ param: { messageId: string; threadId: string } }, AgentMessageTraceResponse>
  }
  '/api/assets': {
    $get: JsonEndpoint<{ query?: ListAssetLibraryItemsQuery }, AssetLibraryListResponse>
  }
  '/api/assets/upload': {
    $post: JsonEndpoint<{ form: CreateAssetUploadForm }, AssetLibraryItemResponse, 201>
  }
  '/api/assets/text': {
    $post: JsonEndpoint<{ json: CreateTextAssetInput }, AssetLibraryItemResponse, 201>
  }
  '/api/assets/from-media-object': {
    $post: JsonEndpoint<{ json: CreateAssetFromMediaObjectInput }, AssetLibraryItemResponse, 201>
  }
  '/api/assets/folders': {
    $get: JsonEndpoint<{ query?: ListAssetFoldersQuery }, AssetFolderListResponse>
    $post: JsonEndpoint<{ json: CreateAssetFolderInput }, AssetFolderResponse, 201>
  }
  '/api/assets/source-projects': {
    $get: JsonEndpoint<{}, AssetSourceProjectListResponse>
  }
  '/api/assets/folders/from-items': {
    $post: JsonEndpoint<{ json: CreateAssetFolderWithItemsInput }, AssetFolderResponse, 201>
  }
  '/api/assets/folders/:folderId': {
    $patch: JsonEndpoint<{ json: UpdateAssetFolderInput; param: { folderId: string } }, AssetFolderResponse>
    $delete: JsonEndpoint<{ param: { folderId: string } }, DeleteAssetResponse>
  }
  '/api/assets/tags': {
    $get: JsonEndpoint<{ query?: ListAssetTagsQuery }, AssetTagListResponse>
    $post: JsonEndpoint<{ json: CreateAssetTagInput }, AssetTagResponse, 201>
  }
  '/api/assets/tags/:tagId': {
    $patch: JsonEndpoint<{ json: UpdateAssetTagInput; param: { tagId: string } }, AssetTagResponse>
    $delete: JsonEndpoint<{ param: { tagId: string } }, DeleteAssetResponse>
  }
  '/api/assets/:id': {
    $get: JsonEndpoint<{ param: { id: string } }, AssetLibraryItemResponse>
    $patch: JsonEndpoint<{ json: UpdateAssetLibraryItemInput; param: { id: string } }, AssetLibraryItemResponse>
    $delete: JsonEndpoint<{ param: { id: string } }, DeleteAssetResponse>
  }
  '/api/assets/:id/use': {
    $post: JsonEndpoint<{ param: { id: string } }, AssetLibraryItemResponse>
  }
  '/api/assets/:id/tags/:tagId': {
    $post: JsonEndpoint<{ param: { id: string; tagId: string } }, AssetLibraryItemResponse>
    $delete: JsonEndpoint<{ param: { id: string; tagId: string } }, AssetLibraryItemResponse>
  }
  '/api/tasks': {
    $get: JsonEndpoint<{ query?: TaskListQuery }, TaskListResponse>
    $post: JsonEndpoint<{ json: CreateTaskInput }, TaskResponse, 201>
  }
  '/api/tasks/estimate': {
    $post: JsonEndpoint<{ json: EstimateTaskCostInput }, TaskCostEstimateResponse>
  }
  '/api/collab/collaborators': {
    $get: JsonEndpoint<{ query: ResourceRefQuery }, CollaboratorListResponse>
    $patch: JsonEndpoint<{ json: UpdateCollaboratorInput }, CollaboratorListResponse>
    $delete: JsonEndpoint<{ json: RemoveCollaboratorInput }, RemoveCollaboratorResponse>
  }
  '/api/collab/invites': {
    $get: JsonEndpoint<{ query: ListInvitesQuery }, InviteListResponse>
    $post: JsonEndpoint<{ json: CreateInviteInput }, InviteResponse, 201>
  }
  '/api/collab/invites/:id': {
    $delete: JsonEndpoint<{ param: { id: string } }, RevokeInviteResponse>
  }
  '/api/collab/invites/:token/accept': {
    $post: JsonEndpoint<{ param: { token: string } }, AcceptInviteResponse>
  }
  '/api/projects/overview': {
    $get: JsonEndpoint<{}, ProjectsOverviewResponse>
  }
  '/api/projects': {
    $post: JsonEndpoint<{ json: CreateProjectInput }, ProjectResponse, 201>
  }
  '/api/projects/from-workflows': {
    $post: JsonEndpoint<{ json: CreateProjectFromWorkflowsInput }, ProjectResponse, 201>
  }
  '/api/projects/:id': {
    $get: JsonEndpoint<{ param: { id: string } }, ProjectResponse>
    $patch: JsonEndpoint<{ json: UpdateProjectInput; param: { id: string } }, ProjectResponse>
    $delete: JsonEndpoint<{ param: { id: string } }, DeleteProjectResponse>
  }
  '/api/projects/:id/workflows': {
    $post: JsonEndpoint<{ json: AddWorkflowToProjectInput; param: { id: string } }, ProjectResponse>
  }
  '/api/projects/:id/workflows/:workflowId': {
    $delete: JsonEndpoint<{ param: { id: string; workflowId: string } }, RemoveWorkflowFromProjectResponse>
  }
  '/api/tasks/models': {
    $get: JsonEndpoint<{}, TaskModelCatalogResponse>
  }
  '/api/tasks/:id': {
    $get: JsonEndpoint<{ param: { id: string } }, TaskResponse>
  }
  '/api/tasks/:id/resources': {
    $get: JsonEndpoint<{ param: { id: string } }, TaskResourceListResponse>
  }
  '/api/tasks/:id/cancel': {
    $post: JsonEndpoint<{ param: { id: string } }, CancelTaskResponse>
  }
  '/api/workflows': {
    $get: JsonEndpoint<{}, WorkflowListResponse>
    $post: JsonEndpoint<{ json: CreateWorkflowInput }, WorkflowResponse, 201>
  }
  '/api/workflows/:id': {
    $get: JsonEndpoint<{ param: { id: string } }, WorkflowResponse>
    $patch: JsonEndpoint<{ json: UpdateWorkflowInput; param: { id: string } }, WorkflowResponse>
    $delete: JsonEndpoint<{ param: { id: string } }, DeleteWorkflowResponse>
  }
  '/api/workflows/:id/nodes/:nodeId/tasks': {
    $get: JsonEndpoint<{ param: { id: string; nodeId: string }; query?: WorkflowNodeTaskHistoryQuery }, WorkflowNodeTaskHistoryResponse>
  }
  '/api/workflows/:id/media-gallery/manifest': {
    $get: JsonEndpoint<{ param: { id: string } }, WorkflowMediaGalleryManifest>
  }
  '/api/workflows/:id/media-gallery/export': {
    $post: BinaryEndpoint<{ json: WorkflowMediaGalleryExportRequest; param: { id: string } }>
  }
  '/api/workflows/:id/runs': {
    $get: JsonEndpoint<{ param: { id: string }; query?: WorkflowRunListQuery }, WorkflowRunListResponse>
    $post: JsonEndpoint<{ json: CreateWorkflowRunInput; param: { id: string } }, WorkflowRunResponse, 201>
  }
  '/api/workflow-runs/:runId': {
    $get: JsonEndpoint<{ param: { runId: string } }, WorkflowRunResponse>
  }
  '/api/workflow-runs/:runId/cancel': {
    $post: JsonEndpoint<{ param: { runId: string } }, CancelWorkflowRunResponse>
  }
  '/api/media-upload-policy': {
    $get: JsonEndpoint<{}, { maxBytes: number; videoMaxBytes?: number }>
  }
  '/api/media-objects': {
    $post: JsonEndpoint<{ form: CreateMediaObjectForm; header?: Record<string, string> }, MediaObjectResponse, 201>
  }
  '/api/media-objects/:id': {
    $get: JsonEndpoint<{ param: { id: string } }, GetMediaObjectResponse>
  }
  '/api/media-objects/:id/content': {
    $get: RedirectEndpoint<{ param: { id: string }; query?: Pick<PrivateContentQuery, '_r'> }>
  }
  '/api/media-objects/presigned-upload': {
    $post: JsonEndpoint<{ json: CreatePresignedMediaUploadInput }, CreatePresignedMediaUploadResponse, 201>
  }
  '/api/media-objects/:id/complete-upload': {
    $post: JsonEndpoint<{ json: CompletePresignedMediaUploadInput; param: { id: string } }, MediaObjectResponse>
  }
}

export type AppType = Hono<BlankEnv, ClientSchema & import('./knowledge-client.schema').KnowledgeClientSchema & import('./market-client.schema').MarketClientSchema & import('./community-client.schema').CommunityClientSchema & import('./product-help-client.schema').ProductHelpClientSchema & import('./workspace-promotions-client.schema').WorkspacePromotionsClientSchema & import('./free-chat-client.schema').FreeChatClientSchema & import('./agent-client.schema').AgentClientSchema, '/'>
