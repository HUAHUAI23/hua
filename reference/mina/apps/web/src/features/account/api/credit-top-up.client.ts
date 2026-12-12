import {
  CreditTopUpCatalogResponseSchema,
  CreditTopUpConfigViewResponseSchema,
  CreditTopUpOrderResponseSchema,
  type CreditTopUpConfig,
} from '@mina/contracts/modules/billing'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

const credits = apiClient.api.billing.credits

export const creditTopUpKeys = {
  catalog: () => ['account', 'credit-top-up', 'catalog'] as const,
  order: (id: string) => ['account', 'credit-top-up', 'order', id] as const,
  config: () => ['admin', 'credit-top-up'] as const,
}

export const getCreditTopUpCatalog = async () => (await readJson(await credits.catalog.$get(), CreditTopUpCatalogResponseSchema)).item
export const createCreditTopUp = async (input: { packId: string; methodId: string }) =>
  (await readJson(await credits.orders.$post({ json: input }), CreditTopUpOrderResponseSchema)).item
/** `sync` asks the provider now; the server throttles it per payment. */
export const getCreditTopUp = async (orderId: string, sync = false) =>
  (await readJson(await credits.orders[':orderId'].$get({ param: { orderId }, query: { sync: sync ? 'true' : 'false' } }), CreditTopUpOrderResponseSchema)).item
export const cancelCreditTopUp = async (orderId: string) =>
  (await readJson(await credits.orders[':orderId'].cancel.$post({ param: { orderId } }), CreditTopUpOrderResponseSchema)).item
export const getCreditTopUpConfig = async () => (await readJson(await apiClient.api.admin.billing['credit-top-up'].$get(), CreditTopUpConfigViewResponseSchema)).item
export const saveCreditTopUpConfig = async (config: CreditTopUpConfig, expectedRevision: number) =>
  (await readJson(await apiClient.api.admin.billing['credit-top-up'].$put({ json: { config, expectedRevision } }), CreditTopUpConfigViewResponseSchema)).item
