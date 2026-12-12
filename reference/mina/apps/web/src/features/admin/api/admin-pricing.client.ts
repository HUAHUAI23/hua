import type {
  AdminPricingCatalogResponse,
  AdminPricingRule,
  AdminPricingRuleListQuery,
  AdminPricingRuleListResponse,
  CreateAdminPricingRuleInput,
  UpdateAdminPricingRuleInput,
} from '@mina/contracts/modules/admin'
import {
  AdminPricingCatalogResponseSchema,
  AdminPricingRuleListResponseSchema,
  AdminPricingRuleResponseSchema,
} from '@mina/contracts/modules/admin'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

export const listAdminPricingRules = async (
  query: AdminPricingRuleListQuery,
): Promise<AdminPricingRuleListResponse> => {
  const response = await apiClient.api.admin.pricing.rules.$get({ query })
  return readJson(response, AdminPricingRuleListResponseSchema)
}

export const listAdminPricingModels = async (): Promise<AdminPricingCatalogResponse> => {
  const response = await apiClient.api.admin.pricing.models.$get({})
  return readJson(response, AdminPricingCatalogResponseSchema)
}

export const createAdminPricingRule = async (
  input: CreateAdminPricingRuleInput,
): Promise<AdminPricingRule> => {
  const response = await apiClient.api.admin.pricing.rules.$post({ json: input })
  return (await readJson(response, AdminPricingRuleResponseSchema)).item
}

export const updateAdminPricingRule = async (
  ruleId: string,
  input: UpdateAdminPricingRuleInput,
): Promise<AdminPricingRule> => {
  const response = await apiClient.api.admin.pricing.rules[':ruleId'].$patch({
    json: input,
    param: { ruleId },
  })
  return (await readJson(response, AdminPricingRuleResponseSchema)).item
}

export const deleteAdminPricingRule = async (ruleId: string): Promise<void> => {
  const response = await apiClient.api.admin.pricing.rules[':ruleId'].$delete({ param: { ruleId } })
  // Nothing to parse on success; `readJson` is still what turns a rejection
  // into the localized `ApiClientError` the dialogs render.
  await readJson(response, { parse: () => undefined })
}
