import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  AdminPricingCatalogResponse,
  AdminPricingRuleListQuery,
  AdminPricingRuleListResponse,
  CreateAdminPricingRuleInput,
  UpdateAdminPricingRuleInput,
} from '@mina/contracts/modules/admin'

import {
  createAdminPricingRule,
  deleteAdminPricingRule,
  listAdminPricingModels,
  listAdminPricingRules,
  updateAdminPricingRule,
} from '../api/admin-pricing.client'
import { adminKeys } from '../api/admin-keys'
import { taskModelCatalogQueryKey } from '../../workflow-canvas/forms/api/use-available-model-keys'

export const useAdminPricingRules = (query: AdminPricingRuleListQuery, enabled = true) =>
  useQuery<AdminPricingRuleListResponse, Error>({
    enabled,
    // The table stays populated while a changed filter loads, so editing a
    // price never drops the operator back to a skeleton.
    placeholderData: (previous) => previous,
    queryFn: () => listAdminPricingRules(query),
    queryKey: adminKeys.pricingRules(query),
  })

export const useAdminPricingModels = (enabled = true) =>
  useQuery<AdminPricingCatalogResponse, Error>({
    enabled,
    queryFn: listAdminPricingModels,
    queryKey: adminKeys.pricingModels(),
  })

/**
 * A price change is also an availability change: pricing is what decides which
 * models the product offers at all, so the model catalogue is invalidated with
 * the rule list rather than waiting for a reload to notice.
 */
export const useAdminPricingMutations = () => {
  const queryClient = useQueryClient()
  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: adminKeys.pricing() }),
      queryClient.invalidateQueries({ queryKey: taskModelCatalogQueryKey }),
    ])
  }

  return {
    create: useMutation({
      mutationFn: (input: CreateAdminPricingRuleInput) => createAdminPricingRule(input),
      onSuccess: invalidate,
    }),
    remove: useMutation({
      mutationFn: (ruleId: string) => deleteAdminPricingRule(ruleId),
      onSuccess: invalidate,
    }),
    update: useMutation({
      mutationFn: (input: { input: UpdateAdminPricingRuleInput; ruleId: string }) =>
        updateAdminPricingRule(input.ruleId, input.input),
      onSuccess: invalidate,
    }),
  }
}
