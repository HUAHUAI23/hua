import { AdminUserResponseSchema } from '@mina/contracts/modules/admin'
import {
  AccountMembershipCatalogResponseSchema,
  AdminMembershipOrderListResponseSchema,
  AdminMembershipOrderResponseSchema,
  MembershipAccessViewSchema,
  MembershipOrderListResponseSchema,
  MembershipOrderResponseSchema,
  type AdminMembershipOrderListQuery,
  type MembershipOrderStatus,
  type CreateMembershipOrder,
  type SaveMembershipAccess,
  AccountInvitationListResponseSchema,
  AccountInviteOverviewResponseSchema,
  AccountMembershipResponseSchema,
  GrowthSwitchViewSchema,
  GrowthOverviewResponseSchema,
  GrowthMemberListResponseSchema,
  InvitePolicyViewSchema,
  MembershipTierListResponseSchema,
  MembershipTierResponseSchema,
  PublicInviteSchema,
  QuotaEnforcementViewSchema,
  type SaveGrowthSwitch,
  type SaveInvitePolicy,
  type SaveMembershipTier,
  type SaveQuotaEnforcement,
  type UpdateAdminUserMembership,
} from '@mina/contracts/modules/growth'
import { z } from 'zod'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

const SuccessSchema = z.object({ success: z.literal(true) })
const account = apiClient.api.account
const admin = apiClient.api.admin.growth

export const getAccountMembership = async () => (await readJson(await account.membership.$get(), AccountMembershipResponseSchema)).item
export const getInviteOverview = async () => (await readJson(await account.invites.$get(), AccountInviteOverviewResponseSchema)).item
export const listInvitations = async (cursor?: string) =>
  readJson(await account.invites.invitations.$get({ query: { limit: 20, ...(cursor ? { cursor } : {}) } }), AccountInvitationListResponseSchema)
export const rotateInviteCode = async () => (await readJson(await account.invites.rotate.$post(), AccountInviteOverviewResponseSchema)).item
export const getPublicInvite = async (code: string) => readJson(await apiClient.api.invites[':code'].$get({ param: { code } }), PublicInviteSchema)

export const listMembershipTiers = async () => readJson(await admin.tiers.$get(), MembershipTierListResponseSchema)
export const createMembershipTier = async (input: SaveMembershipTier) => (await readJson(await admin.tiers.$post({ json: input }), MembershipTierResponseSchema)).item
export const updateMembershipTier = async (tierId: string, input: SaveMembershipTier) =>
  (await readJson(await admin.tiers[':tierId'].$put({ param: { tierId }, json: input }), MembershipTierResponseSchema)).item
export const deleteMembershipTier = async (tierId: string) => readJson(await admin.tiers[':tierId'].$delete({ param: { tierId } }), SuccessSchema)
export const makeDefaultMembershipTier = async (tierId: string) => readJson(await admin.tiers[':tierId'].default.$post({ param: { tierId } }), SuccessSchema)
export const reorderMembershipTiers = async (ids: string[]) => readJson(await admin.tiers.order.$put({ json: { ids } }), SuccessSchema)
export const saveQuotaEnforcement = async (input: SaveQuotaEnforcement) => readJson(await admin.enforcement.$put({ json: input }), QuotaEnforcementViewSchema)
export const getInvitePolicy = async () => readJson(await admin['invite-policy'].$get(), InvitePolicyViewSchema)
export const saveInvitePolicy = async (input: SaveInvitePolicy) => readJson(await admin['invite-policy'].$put({ json: input }), InvitePolicyViewSchema)
export const updateAdminUserMembership = async (userId: string, input: UpdateAdminUserMembership) =>
  (await readJson(await admin.users[':userId'].membership.$put({ param: { userId }, json: input }), AdminUserResponseSchema)).item
export const getGrowthSwitch = async () => readJson(await admin.switch.$get(), GrowthSwitchViewSchema)
export const saveGrowthSwitch = async (input: SaveGrowthSwitch) => readJson(await admin.switch.$put({ json: input }), GrowthSwitchViewSchema)

export const getMembershipCatalog = async () => (await readJson(await account.membership.plans.$get(), AccountMembershipCatalogResponseSchema)).item
export const createMembershipOrder = async (input: CreateMembershipOrder) => (await readJson(await account.membership.orders.$post({ json: input }), MembershipOrderResponseSchema)).item
/** `sync` asks the provider now; the server throttles it per payment. */
export const getMembershipOrder = async (orderId: string, sync = false) =>
  (await readJson(await account.membership.orders[':orderId'].$get({ param: { orderId }, query: { sync: sync ? 'true' : 'false' } }), MembershipOrderResponseSchema)).item
export const cancelMembershipOrder = async (orderId: string) => (await readJson(await account.membership.orders[':orderId'].cancel.$post({ param: { orderId } }), MembershipOrderResponseSchema)).item
export const listMembershipOrders = async (filter: { status?: MembershipOrderStatus; q?: string; cursor?: string } = {}) =>
  readJson(await account.membership.orders.$get({ query: { limit: 20, ...filter } }), MembershipOrderListResponseSchema)

export const getMembershipAccess = async () => readJson(await admin.access.$get(), MembershipAccessViewSchema)
export const saveMembershipAccess = async (input: SaveMembershipAccess) => readJson(await admin.access.$put({ json: input }), MembershipAccessViewSchema)
export const listAdminMembershipOrders = async (query: AdminMembershipOrderListQuery) => readJson(await admin.orders.$get({ query }), AdminMembershipOrderListResponseSchema)
export const getAdminMembershipOrder = async (orderId: string) => (await readJson(await admin.orders[':orderId'].$get({ param: { orderId } }), AdminMembershipOrderResponseSchema)).item
export const cancelAdminMembershipOrder = async (orderId: string) => (await readJson(await admin.orders[':orderId'].cancel.$post({ param: { orderId } }), AdminMembershipOrderResponseSchema)).item

export const getGrowthOverview = async (query: import('@mina/contracts/modules/growth').GrowthAnalyticsQuery) =>
  (await readJson(await admin.overview.$get({ query }), GrowthOverviewResponseSchema)).item
export const listGrowthMembers = async (query: import('@mina/contracts/modules/growth').GrowthMemberQuery) =>
  readJson(await admin.members.$get({ query }), GrowthMemberListResponseSchema)
