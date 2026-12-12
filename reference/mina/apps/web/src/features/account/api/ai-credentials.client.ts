import type {
  CreateAiCredentialBundleInput,
  DiscoverUpstreamModels,
  UpdateAiCredentialBundle,
  AiCapability,
  AiCapabilitySelection,
  AiCapabilitySetting,
  AiCredential,
  CreateAiCredential,
  RetireAiCredential,
  RevokeAiCredential,
  UpdateAiCredential,
} from '@mina/contracts/modules/ai-credentials'
import {
  AiCredentialBundleResponseSchema,
  DiscoverUpstreamModelsResponseSchema,
  AiCapabilitySettingResponseSchema,
  AiCredentialResponseSchema,
  DeleteAiCredentialResponseSchema,
  VerifyAiCredentialResponseSchema,
} from '@mina/contracts/modules/ai-credentials'
import type {
  AiCredentialOverviewResponse,
  PlatformAiReadiness,
  PublicAiPlatformSettings,
  UpdatePlatformAiSettings,
} from '@mina/contracts/modules/ai-credentials/platform'
import {
  AiCredentialOverviewResponseSchema,
  PlatformAiReadinessResponseSchema,
  PublicAiPlatformSettingsResponseSchema,
} from '@mina/contracts/modules/ai-credentials/platform'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

const credentials = apiClient.api.account['ai-credentials']

export const getAiCredentialOverview = async (): Promise<AiCredentialOverviewResponse> =>
  readJson(await credentials.$get(), AiCredentialOverviewResponseSchema)

export const createAiCredential = async (input: CreateAiCredential): Promise<AiCredential> =>
  (await readJson(await credentials.$post({ json: input }), AiCredentialResponseSchema)).item

export const updateAiCredential = async (
  credentialId: string,
  input: UpdateAiCredential,
): Promise<AiCredential> =>
  (await readJson(await credentials[':credentialId'].$patch({
    param: { credentialId },
    json: input,
  }), AiCredentialResponseSchema)).item

export const verifyAiCredential = async (credentialId: string) =>
  readJson(await credentials[':credentialId'].verify.$post({ param: { credentialId } }), VerifyAiCredentialResponseSchema)

export const deleteAiCredential = async (credentialId: string) =>
  readJson(await credentials[':credentialId'].$delete({ param: { credentialId } }), DeleteAiCredentialResponseSchema)

export const retireAiCredential = async (
  credentialId: string,
  input: RetireAiCredential = {},
): Promise<AiCredential> =>
  (await readJson(await credentials[':credentialId'].retire.$post({
    param: { credentialId },
    json: input,
  }), AiCredentialResponseSchema)).item

export const restoreAiCredential = async (credentialId: string): Promise<AiCredential> =>
  (await readJson(await credentials[':credentialId'].restore.$post({ param: { credentialId } }), AiCredentialResponseSchema)).item

export const revokeAiCredential = async (
  credentialId: string,
  input: RevokeAiCredential = {},
): Promise<AiCredential> =>
  (await readJson(await credentials[':credentialId'].revoke.$post({
    param: { credentialId },
    json: input,
  }), AiCredentialResponseSchema)).item

/** Chooses the platform or the account's own connections, optionally re-balancing them in the same save. */
export const updateAiCapabilitySetting = async (
  capability: AiCapability,
  selection: AiCapabilitySelection & { weights?: Record<string, number> },
  expectedRevision: number,
): Promise<AiCapabilitySetting> =>
  (await readJson(await credentials.settings[':capability'].$patch({
    param: { capability },
    json: { ...selection, expectedRevision },
  }), AiCapabilitySettingResponseSchema)).item

export const getPublicAiPlatformSettings = async (): Promise<PublicAiPlatformSettings> =>
  (await readJson(
    await apiClient.api.platform['ai-settings'].$get(),
    PublicAiPlatformSettingsResponseSchema,
  )).item

export const getPlatformAiReadiness = async (): Promise<PlatformAiReadiness> =>
  (await readJson(
    await apiClient.api.platform['ai-settings'].readiness.$get(),
    PlatformAiReadinessResponseSchema,
  )).item

export const updatePlatformAiSettings = async (
  input: UpdatePlatformAiSettings,
): Promise<PlatformAiReadiness> =>
  (await readJson(
    await apiClient.api.platform['ai-settings'].$patch({ json: input }),
    PlatformAiReadinessResponseSchema,
  )).item

/** 蘑菇云 and other all-in-one relays: one key opening a connection per use, managed as one. */
export const createAiCredentialBundle = async (input: CreateAiCredentialBundleInput): Promise<AiCredential[]> =>
  (await readJson(await credentials.bundles.$post({ json: input }), AiCredentialBundleResponseSchema)).items

export const updateAiCredentialBundle = async (bundleId: string, input: UpdateAiCredentialBundle): Promise<AiCredential[]> =>
  (await readJson(await credentials.bundles[':bundleId'].$patch({ param: { bundleId }, json: input }), AiCredentialBundleResponseSchema)).items

export const discoverUpstreamModels = async (input: DiscoverUpstreamModels) =>
  readJson(await credentials.bundles.models.$post({ json: input }), DiscoverUpstreamModelsResponseSchema)
