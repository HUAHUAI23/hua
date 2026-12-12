import {
  AdminPaymentResponseSchema,
  PaymentMethodListResponseSchema,
  PaymentMethodResponseSchema,
  TestPaymentMethodResponseSchema,
  type SavePaymentMethod,
  type SetPaymentMethodEnabled,
  type UpdatePaymentMethod,
} from '@mina/contracts/modules/payments'
import { z } from 'zod'

import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

const SuccessSchema = z.object({ success: z.literal(true) })
const admin = apiClient.api.admin.payments

export const listPaymentMethods = async () => readJson(await admin.methods.$get(), PaymentMethodListResponseSchema)
export const createPaymentMethod = async (input: SavePaymentMethod) => (await readJson(await admin.methods.$post({ json: input }), PaymentMethodResponseSchema)).item
export const updatePaymentMethod = async (methodId: string, input: UpdatePaymentMethod) =>
  (await readJson(await admin.methods[':methodId'].$put({ param: { methodId }, json: input }), PaymentMethodResponseSchema)).item
export const setPaymentMethodEnabled = async (methodId: string, input: SetPaymentMethodEnabled) =>
  (await readJson(await admin.methods[':methodId'].enabled.$put({ param: { methodId }, json: input }), PaymentMethodResponseSchema)).item
export const deletePaymentMethod = async (methodId: string, revision: number) =>
  readJson(await admin.methods[':methodId'].$delete({ param: { methodId }, query: { revision } }), SuccessSchema)
export const testPaymentMethod = async (methodId: string) => readJson(await admin.methods[':methodId'].test.$post({ param: { methodId } }), TestPaymentMethodResponseSchema)
export const getAdminPayment = async (paymentId: string) => (await readJson(await admin[':paymentId'].$get({ param: { paymentId } }), AdminPaymentResponseSchema)).item
export const syncAdminPayment = async (paymentId: string) => (await readJson(await admin[':paymentId'].sync.$post({ param: { paymentId } }), AdminPaymentResponseSchema)).item
