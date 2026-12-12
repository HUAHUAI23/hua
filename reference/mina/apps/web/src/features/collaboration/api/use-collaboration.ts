import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CollaborationGrantRole } from '@mina/contracts/modules/collaboration'

import {
  acceptInvite,
  createInvite,
  getCollaborators,
  listInvites,
  removeCollaborator,
  revokeInvite,
  updateCollaboratorRole,
  type ResourceRef,
} from './collaboration-client'

const collaborationKeys = {
  collaborators: (ref: ResourceRef) => ['collaboration', 'collaborators', ref.resourceType, ref.resourceId] as const,
  invites: (ref: ResourceRef) => ['collaboration', 'invites', ref.resourceType, ref.resourceId] as const,
}

export const useCollaborators = (ref: ResourceRef, enabled = true) =>
  useQuery({
    enabled,
    queryFn: () => getCollaborators(ref),
    queryKey: collaborationKeys.collaborators(ref),
  })

export const useInvites = (ref: ResourceRef, enabled = true) =>
  useQuery({
    enabled,
    queryFn: () => listInvites(ref),
    queryKey: collaborationKeys.invites(ref),
  })

export const useCreateInvite = (ref: ResourceRef) => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { role: CollaborationGrantRole; expiresInHours?: number; maxUses?: number }) =>
      createInvite({ ...ref, ...input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: collaborationKeys.invites(ref) })
    },
  })
}

export const useRevokeInvite = (ref: ResourceRef) => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (inviteId: string) => revokeInvite(inviteId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: collaborationKeys.invites(ref) })
    },
  })
}

export const useUpdateCollaboratorRole = (ref: ResourceRef) => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { userId: string; role: CollaborationGrantRole }) =>
      updateCollaboratorRole(ref, input.userId, input.role),
    onSuccess: (result) => {
      queryClient.setQueryData(collaborationKeys.collaborators(ref), result)
    },
  })
}

export const useRemoveCollaborator = (ref: ResourceRef) => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (userId: string) => removeCollaborator(ref, userId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: collaborationKeys.collaborators(ref) })
    },
  })
}

export const useAcceptInvite = () =>
  useMutation({
    mutationFn: (token: string) => acceptInvite(token),
  })
