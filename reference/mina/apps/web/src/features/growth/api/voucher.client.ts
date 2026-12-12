import {
  AccountVoucherRedemptionListSchema, VoucherBatchDetailsResponseSchema, VoucherBatchListSchema,
  VoucherBatchResponseSchema, VoucherBatchRevokeResponseSchema, VoucherRedemptionListSchema,
  VoucherRedemptionResponseSchema, type CreateVoucherBatch, type VoucherBatchListQuery,
  type VoucherRedemptionQuery,
} from '@mina/contracts/modules/growth'
import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

const account = apiClient.api.vouchers
const admin = apiClient.api.admin.vouchers

export const redeemVoucher = async (code: string) => readJson(await account.redeem.$post({ json: { code } }), VoucherRedemptionResponseSchema)
export const listAccountVoucherRedemptions = async (cursor?: string, signal?: AbortSignal) =>
  readJson(await account.redemptions.$get({ query: cursor ? { cursor } : {} }, signal ? { init: { signal } } : {}), AccountVoucherRedemptionListSchema)
export const createVoucherBatch = async (input: CreateVoucherBatch) =>
  (await readJson(await admin.batches.$post({ json: input }), VoucherBatchResponseSchema)).item
export const listVoucherBatches = async (query: VoucherBatchListQuery, signal?: AbortSignal) =>
  readJson(await admin.batches.$get({ query }, signal ? { init: { signal } } : {}), VoucherBatchListSchema)
export const getVoucherBatch = async (batchId: string, signal?: AbortSignal) =>
  (await readJson(await admin.batches[':batchId'].$get({ param: { batchId } }, signal ? { init: { signal } } : {}), VoucherBatchDetailsResponseSchema)).item
export const revokeVoucherBatch = async (batchId: string) =>
  readJson(await admin.batches[':batchId'].revoke.$post({ param: { batchId } }), VoucherBatchRevokeResponseSchema)
export const listVoucherRedemptions = async (query: VoucherRedemptionQuery, signal?: AbortSignal) =>
  readJson(await admin.redemptions.$get({ query }, signal ? { init: { signal } } : {}), VoucherRedemptionListSchema)
