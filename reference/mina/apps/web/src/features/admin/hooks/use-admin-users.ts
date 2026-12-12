import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  AdjustAdminUserCreditsInput,
  BlockAdminUserInput,
  UnblockAdminUserInput,
  AdminUserDetail,
  AdminUserListQuery,
  AdminUserListResponse,
  UpdateAdminUserRiskInput,
  UpdateAdminUserAiProcessInput,
  UpdateAdminUserRoleInput,
  UpdateAdminUserStatusInput,
} from '@mina/contracts/modules/admin'

import {
  adjustAdminUserCredits,
  blockAdminUser,
  getAdminUserDetail,
  listAdminUsers,
  unblockAdminUser,
  updateAdminUserRisk,
  updateAdminUserAiProcess,
  updateAdminUserRole,
  updateAdminUserStatus,
} from '../api/admin.client'
import { adminKeys } from '../api/admin-keys'
import { accountKeys } from '../../account/api/account-keys'

export const useAdminUsers = (query: AdminUserListQuery, enabled = true) =>
  useQuery<AdminUserListResponse, Error>({
    enabled,
    // The table stays populated while the next page or a changed filter loads,
    // so a moderation action never drops the operator back to a skeleton.
    placeholderData: (previous) => previous,
    queryFn: () => listAdminUsers(query),
    queryKey: adminKeys.userList(query),
  })

export const useAdminUserDetail = (userId: string | undefined) =>
  useQuery<AdminUserDetail, Error>({
    enabled: Boolean(userId),
    queryFn: () => getAdminUserDetail(userId ?? ''),
    queryKey: adminKeys.userDetail(userId ?? ''),
  })

/**
 * Every moderation action changes both the row and the detail view, and a
 * credit change also lands in the account's billing figures, so all four
 * mutations share one invalidation.
 */
export const useAdminUserMutations = (userId: string | undefined) => {
  const queryClient = useQueryClient()
  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: adminKeys.users() }),
      queryClient.invalidateQueries({ queryKey: accountKeys.billing() }),
    ])
  }
  const targetId = userId ?? ''

  return {
    adjustCredits: useMutation({
      mutationFn: (input: AdjustAdminUserCreditsInput) => adjustAdminUserCredits(targetId, input),
      onSuccess: invalidate,
    }),
    block: useMutation({
      mutationFn: (input: BlockAdminUserInput) => blockAdminUser(targetId, input),
      onSuccess: invalidate,
    }),
    unblock: useMutation({
      mutationFn: (input: UnblockAdminUserInput) => unblockAdminUser(targetId, input),
      onSuccess: invalidate,
    }),
    updateRisk: useMutation({
      mutationFn: (input: UpdateAdminUserRiskInput) => updateAdminUserRisk(targetId, input),
      onSuccess: invalidate,
    }),
    updateAiProcess: useMutation({
      mutationFn: (input: UpdateAdminUserAiProcessInput) => updateAdminUserAiProcess(targetId, input),
      onSuccess: invalidate,
    }),
    updateRole: useMutation({
      mutationFn: (input: UpdateAdminUserRoleInput) => updateAdminUserRole(targetId, input),
      onSuccess: invalidate,
    }),
    updateStatus: useMutation({
      mutationFn: (input: UpdateAdminUserStatusInput) => updateAdminUserStatus(targetId, input),
      onSuccess: invalidate,
    }),
  }
}
