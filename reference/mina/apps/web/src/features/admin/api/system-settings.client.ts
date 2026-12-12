import { AccountGenerationDefaultsViewSchema, type SaveAccountGenerationDefaults } from '@mina/contracts/modules/admin'
import { SystemModelOptionsSchema, type AddSystemModel, SystemSettingsOverviewSchema, TestPlatformChannelResponseSchema, type CreatePlatformChannel, type SavePlatformModelRoute, type SaveSystemProvider, type SystemProvider, type UpdatePlatformChannel } from '@mina/contracts/modules/admin'
import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'
import { BrowserAccessViewSchema, RuntimeTuningViewSchema, type SaveBrowserAccess, type SaveRuntimeTuning } from '@mina/contracts/modules/admin'
import { DiscoverPlatformUpstreamModelsResponseSchema, type CreatePlatformBundle, type DiscoverPlatformUpstreamModels, type UpdatePlatformBundle } from '@mina/contracts/modules/admin'
const endpoint = apiClient.api.admin['system-settings']
export const getSystemSettings = async () => readJson(await endpoint.$get(), SystemSettingsOverviewSchema)
export const saveSystemProvider = async (provider: SystemProvider, input: SaveSystemProvider) => readJson(await endpoint[':provider'].$put({ param: { provider }, json: input }), SystemSettingsOverviewSchema)
export const resetSystemProvider = async (provider: SystemProvider, expectedRevision: number) => readJson(await endpoint[':provider'].$delete({ param: { provider }, json: { expectedRevision } }), SystemSettingsOverviewSchema)
export const createPlatformChannel = async (provider: SystemProvider, input: CreatePlatformChannel) => readJson(await endpoint[':provider'].channels.$post({ param: { provider }, json: input }), SystemSettingsOverviewSchema)
export const updatePlatformChannel = async (channelId: string, input: UpdatePlatformChannel) => readJson(await endpoint.channels[':channelId'].$patch({ param: { channelId }, json: input }), SystemSettingsOverviewSchema)
export const deletePlatformChannel = async (channelId: string, expectedRevision: number) => readJson(await endpoint.channels[':channelId'].$delete({ param: { channelId }, json: { expectedRevision } }), SystemSettingsOverviewSchema)
export const testPlatformChannel = async (channelId: string) => readJson(await endpoint.channels[':channelId'].test.$post({ param: { channelId } }), TestPlatformChannelResponseSchema)
export const savePlatformModelRoute = async (provider: SystemProvider, input: SavePlatformModelRoute) => readJson(await endpoint[':provider'].routes.$put({ param: { provider }, json: input }), SystemSettingsOverviewSchema)
export const getBrowserAccess = async () => readJson(await endpoint['browser-access'].$get(), BrowserAccessViewSchema)
export const saveBrowserAccess = async (input: SaveBrowserAccess) => readJson(await endpoint['browser-access'].$put({ json: input }), BrowserAccessViewSchema)
export const resetBrowserAccess = async (expectedRevision: number) => readJson(await endpoint['browser-access'].$delete({ json: { expectedRevision } }), BrowserAccessViewSchema)

export const getSystemModels = async () => readJson(await endpoint.models.$get(), SystemModelOptionsSchema)
export const addSystemModel = async (input: AddSystemModel) => readJson(await endpoint.models.$post({ json: input }), SystemModelOptionsSchema)

export const getRuntimeTuning = async () => readJson(await endpoint['runtime-tuning'].$get(), RuntimeTuningViewSchema)
export const saveRuntimeTuning = async (input: SaveRuntimeTuning) => readJson(await endpoint['runtime-tuning'].$put({ json: input }), RuntimeTuningViewSchema)
export const resetRuntimeTuning = async (expectedRevision: number) => readJson(await endpoint['runtime-tuning'].$delete({ json: { expectedRevision } }), RuntimeTuningViewSchema)

/** 蘑菇云 and other all-in-one relays: one key opening a channel per use. */
export const createPlatformBundle = async (input: CreatePlatformBundle) => readJson(await endpoint.bundles.$post({ json: input }), SystemSettingsOverviewSchema)
export const updatePlatformBundle = async (bundleId: string, input: UpdatePlatformBundle) => readJson(await endpoint.bundles[':bundleId'].$patch({ param: { bundleId }, json: input }), SystemSettingsOverviewSchema)
export const deletePlatformBundle = async (bundleId: string) => readJson(await endpoint.bundles[':bundleId'].$delete({ param: { bundleId } }), SystemSettingsOverviewSchema)
export const discoverPlatformUpstreamModels = async (input: DiscoverPlatformUpstreamModels) => readJson(await endpoint.bundles.models.$post({ json: input }), DiscoverPlatformUpstreamModelsResponseSchema)

export const getAccountGenerationDefaults = async () => readJson(await endpoint['account-generation-defaults'].$get(), AccountGenerationDefaultsViewSchema)
export const saveAccountGenerationDefaults = async (input: SaveAccountGenerationDefaults) => readJson(await endpoint['account-generation-defaults'].$put({ json: input }), AccountGenerationDefaultsViewSchema)
