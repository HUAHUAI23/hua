import { AdminAuthOverviewSchema, AdminIpAuthSchema, AdminUserAuthSchema, type UpdateAuthPolicy } from '@mina/contracts/modules/admin'
import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

const client = apiClient.api.admin.auth
export const getAdminAuthSettings = async () => readJson(await client.settings.$get(), AdminAuthOverviewSchema)
export const updateAdminAuthSettings = async (json: UpdateAuthPolicy) => readJson(await client.settings.$put({ json }), AdminAuthOverviewSchema)
export const getAdminUserAuth = async (userId: string) => readJson(await client.users[':userId'].$get({ param: { userId } }), AdminUserAuthSchema)
export const resetAdminUserAuth = async (userId: string, json: { scope: 'phone' | 'password'; reason: string }) => readJson(await client.users[':userId'].reset.$post({ param: { userId }, json }), AdminUserAuthSchema)
export const getAdminIpAuth = async (ip: string) => readJson(await client.ip.$get({ query: { ip } }), AdminIpAuthSchema)
export const resetAdminIpAuth = async (json: { ip: string; reason: string }) => readJson(await client.ip.reset.$post({ json }), AdminIpAuthSchema)
export const authAdminKeys = { settings: ['admin', 'auth', 'settings'], user: (id: string) => ['admin', 'auth', 'users', id], ip: (ip: string) => ['admin', 'auth', 'ip', ip] }
