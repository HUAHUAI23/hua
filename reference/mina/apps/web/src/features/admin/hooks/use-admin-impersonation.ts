import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  AdminImpersonationGrant,
  CreateAdminImpersonationLinkInput,
} from '@mina/contracts/modules/admin'

import {
  createAdminImpersonationLink,
  listAdminImpersonationLinks,
  revokeAdminImpersonationLink,
} from '../api/admin-impersonation.client'
import { adminKeys } from '../api/admin-keys'

export const useAdminImpersonationLinks = (userId: string | undefined) =>
  useQuery<AdminImpersonationGrant[], Error>({
    enabled: Boolean(userId),
    queryFn: () => listAdminImpersonationLinks(userId ?? ''),
    queryKey: adminKeys.impersonationLinks(userId ?? ''),
  })

export const useAdminImpersonationMutations = (userId: string | undefined) => {
  const queryClient = useQueryClient()
  const targetId = userId ?? ''
  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: adminKeys.impersonationLinks(targetId) })
  }

  return {
    create: useMutation({
      mutationFn: (input: CreateAdminImpersonationLinkInput) =>
        createAdminImpersonationLink(targetId, input),
      onSuccess: invalidate,
    }),
    revoke: useMutation({
      mutationFn: (grantId: string) => revokeAdminImpersonationLink(targetId, grantId),
      onSuccess: invalidate,
    }),
  }
}
