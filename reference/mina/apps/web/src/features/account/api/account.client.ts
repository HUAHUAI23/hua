import type {
  AccountBillingOverview,
  AccountProfileResponse,
  ChangePasswordInput,
  SendPasswordSetupCodeInput,
  SetInitialPasswordInput,
  ChangePasswordResponse,
  UpdateAccountPreferencesInput,
  UpdateAccountProfileInput,
} from '@mina/contracts/modules/accounts'
import type {
  BillingOverview,
  BillingTrendRange,
  BillingTrendResponse,
  BillingTransactionDetail,
  BillingTransactionListResponse,
  BillingTransactionsQuery,
} from '@mina/contracts/modules/billing'
import {
  AccountBillingOverviewSchema,
  AccountProfileResponseSchema,
  ChangePasswordResponseSchema,
  SendSmsCodeResponseSchema,
} from '@mina/contracts/modules/accounts'
import {
  BillingOverviewResponseSchema,
  BillingTrendResponseSchema,
  BillingTransactionDetailResponseSchema,
  BillingTransactionListResponseSchema,
} from '@mina/contracts/modules/billing'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

export const getAccountProfile = async (): Promise<AccountProfileResponse> => {
  const response = await apiClient.api.account.me.$get()
  return readJson(response, AccountProfileResponseSchema)
}

export const updateAccountProfile = async (
  input: UpdateAccountProfileInput,
): Promise<AccountProfileResponse> => {
  const response = await apiClient.api.account.profile.$patch({ json: input })
  return readJson(response, AccountProfileResponseSchema)
}

export const uploadAccountAvatar = async (file: File): Promise<AccountProfileResponse> => {
  const response = await apiClient.api.account.avatar.$post({ form: { file } })
  return readJson(response, AccountProfileResponseSchema)
}

export const changeAccountPassword = async (
  input: ChangePasswordInput,
): Promise<ChangePasswordResponse> => {
  const response = await apiClient.api.account.password.$patch({ json: input })
  return readJson(response, ChangePasswordResponseSchema)
}

export const sendPasswordSetupCode = async (input: SendPasswordSetupCodeInput) =>
  readJson(await apiClient.api.auth.password.code.$post({ json: input }), SendSmsCodeResponseSchema)

export const setInitialPassword = async (input: SetInitialPasswordInput) =>
  readJson(await apiClient.api.auth.password.setup.$post({ json: input }), ChangePasswordResponseSchema)

export const updateAccountPreferences = async (
  input: UpdateAccountPreferencesInput,
): Promise<AccountProfileResponse> => {
  const response = await apiClient.api.account.preferences.$patch({ json: input })
  return readJson(response, AccountProfileResponseSchema)
}

export const getAccountBilling = async (): Promise<AccountBillingOverview> => {
  const response = await apiClient.api.account.billing.$get()
  return readJson(response, AccountBillingOverviewSchema)
}

export const getBillingOverview = async (): Promise<BillingOverview> => {
  const response = await apiClient.api.billing.overview.$get()
  return (await readJson(response, BillingOverviewResponseSchema)).item
}

export const getBillingTrend = async (
  range: BillingTrendRange,
): Promise<BillingTrendResponse> => {
  const response = await apiClient.api.billing.trend.$get({ query: { range } })
  return readJson(response, BillingTrendResponseSchema)
}

export const getBillingTransactions = async (
  query: BillingTransactionsQuery = { limit: 50 },
): Promise<BillingTransactionListResponse> => {
  const response = await apiClient.api.billing.transactions.$get({ query })
  return readJson(response, BillingTransactionListResponseSchema)
}

export const getBillingTransactionDetail = async (
  id: string,
): Promise<BillingTransactionDetail> => {
  const response = await apiClient.api.billing.transactions[':id'].$get({ param: { id } })
  return (await readJson(response, BillingTransactionDetailResponseSchema)).item
}
