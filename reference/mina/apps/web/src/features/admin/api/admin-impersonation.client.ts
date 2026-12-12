import type {
  AdminImpersonationGrant,
  AdminImpersonationLink,
  CreateAdminImpersonationLinkInput,
} from '@mina/contracts/modules/admin'
import {
  AdminImpersonationGrantListResponseSchema,
  AdminImpersonationLinkResponseSchema,
} from '@mina/contracts/modules/admin'
import type { AuthResponse } from '@mina/contracts/modules/accounts'
import { AuthResponseSchema } from '@mina/contracts/modules/accounts'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

export const createAdminImpersonationLink = async (
  userId: string,
  input: CreateAdminImpersonationLinkInput,
): Promise<AdminImpersonationLink> => {
  const response = await apiClient.api.admin.users[':userId'].impersonation.$post({
    json: input,
    param: { userId },
  })
  return (await readJson(response, AdminImpersonationLinkResponseSchema)).item
}

export const listAdminImpersonationLinks = async (
  userId: string,
): Promise<AdminImpersonationGrant[]> => {
  const response = await apiClient.api.admin.users[':userId'].impersonation.$get({ param: { userId } })
  return (await readJson(response, AdminImpersonationGrantListResponseSchema)).items
}

export const revokeAdminImpersonationLink = async (
  userId: string,
  grantId: string,
): Promise<void> => {
  const response = await apiClient.api.admin.users[':userId'].impersonation[':grantId'].$delete({
    param: { grantId, userId },
  })
  await readJson(response, { parse: () => undefined })
}

/**
 * Exchanges the one-time token in the URL for a session. Called by the
 * `/impersonate/$token` route, which is the whole point of the link.
 */
export const redeemImpersonationLink = async (token: string): Promise<AuthResponse> => {
  const response = await apiClient.api.auth.impersonate.$post({ json: { token } })
  return readJson(response, AuthResponseSchema)
}

/**
 * The URL an administrator hands over. Built here rather than server-side: the
 * API has no configured public origin for the web app, and the console is
 * already being served from the one the link has to point at.
 */
export const impersonationLinkUrl = (token: string): string =>
  `${window.location.origin}/impersonate/${encodeURIComponent(token)}`
