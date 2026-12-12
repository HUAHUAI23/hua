import { MoguPortalLinkSchema, MoguReferralSettingsSchema, MoguUserInviteSchema, type MoguUserInvite, type SaveMoguReferralSettings } from '@mina/contracts/schemas/mogu-referral'
import { apiClient } from './api-client'
import { readJson } from './http'

const admin = apiClient.api.admin['ai-upstreams'].mogu
export const moguPortalQueryKey = ['ai-upstreams', 'mogu', 'portal'] as const
export const moguSettingsQueryKey = ['admin', 'mogu-referral'] as const
export const moguUserQueryKey = (userId: string) => ['admin', 'mogu-referral', 'user', userId] as const
export const getMoguPortalLink = async () => readJson(await apiClient.api['ai-upstreams'].mogu.portal.$get(), MoguPortalLinkSchema)
export const getMoguReferralSettings = async () => readJson(await admin.$get(), MoguReferralSettingsSchema)
export const saveMoguReferralSettings = async (json: SaveMoguReferralSettings) => readJson(await admin.$put({ json }), MoguReferralSettingsSchema)
export const getMoguUserInvite = async (userId: string) => readJson(await admin.users[':userId'].$get({ param: { userId } }), MoguUserInviteSchema)
export const saveMoguUserInvite = async (userId: string, json: MoguUserInvite) => readJson(await admin.users[':userId'].$put({ param: { userId }, json }), MoguUserInviteSchema)
