import {
  AcceptInviteResponseSchema,
  CollaboratorListResponseSchema,
  InviteListResponseSchema,
  InviteResponseSchema,
  RemoveCollaboratorResponseSchema,
  RevokeInviteResponseSchema,
  type AcceptInviteResponse,
  type CollaborationGrantRole,
  type CollaborationResourceType,
  type CollaboratorListResponse,
  type CreateInviteInput,
  type CreatedInvite,
  type Invite,
} from '@mina/contracts/modules/collaboration'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

export interface ResourceRef {
  resourceType: CollaborationResourceType
  resourceId: string
}

export const getCollaborators = async (ref: ResourceRef): Promise<CollaboratorListResponse> => {
  const response = await apiClient.api.collab.collaborators.$get({ query: ref })
  return readJson(response, CollaboratorListResponseSchema)
}

export const updateCollaboratorRole = async (
  ref: ResourceRef,
  userId: string,
  role: CollaborationGrantRole,
): Promise<CollaboratorListResponse> => {
  const response = await apiClient.api.collab.collaborators.$patch({ json: { ...ref, userId, role } })
  return readJson(response, CollaboratorListResponseSchema)
}

export const removeCollaborator = async (ref: ResourceRef, userId: string): Promise<void> => {
  const response = await apiClient.api.collab.collaborators.$delete({ json: { ...ref, userId } })
  await readJson(response, RemoveCollaboratorResponseSchema)
}

export const listInvites = async (ref: ResourceRef): Promise<Invite[]> => {
  const response = await apiClient.api.collab.invites.$get({ query: ref })
  return (await readJson(response, InviteListResponseSchema)).items
}

export const createInvite = async (input: CreateInviteInput): Promise<CreatedInvite> => {
  const response = await apiClient.api.collab.invites.$post({ json: input })
  return (await readJson(response, InviteResponseSchema)).item
}

export const revokeInvite = async (inviteId: string): Promise<void> => {
  const response = await apiClient.api.collab.invites[':id'].$delete({ param: { id: inviteId } })
  await readJson(response, RevokeInviteResponseSchema)
}

export const acceptInvite = async (token: string): Promise<AcceptInviteResponse> => {
  const response = await apiClient.api.collab.invites[':token'].accept.$post({ param: { token } })
  return readJson(response, AcceptInviteResponseSchema)
}
