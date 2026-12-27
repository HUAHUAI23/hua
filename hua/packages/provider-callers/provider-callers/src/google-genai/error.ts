/** Google GenAI 的整单拒绝与操作失败回执校验。 */

import { z } from 'zod'

const requestError = z.strictObject({
  error: z.strictObject({ code: z.number(), status: z.string(), message: z.string().optional() }),
})

/**
 * @param response - 首次提交的 HTTP 响应，中转服务可能以成功状态返回错误。
 * @param payload - 未剔除额外字段的完整响应体。
 * @returns 是否明确拒绝整单，且没有任务号、产物或其他无法确认的字段。
 */
export function isGoogleRequestRejection(response: Response, payload: unknown): boolean {
  const parsed = requestError.safeParse(payload)
  if (!parsed.success) return false
  const { code, status } = parsed.data.error
  if (!response.ok && response.status !== code) return false
  return (code === 400 && status === 'INVALID_ARGUMENT')
    || (code === 401 && status === 'UNAUTHENTICATED')
    || (code === 403 && status === 'PERMISSION_DENIED')
    || (code === 429 && status === 'RESOURCE_EXHAUSTED')
}

/**
 * @param error - Google 成功响应内的错误对象。
 * @returns 是否有明确的错误码或失败状态。空对象或 OK 状态无法证明请求失败。
 */
export function hasGoogleFailure(error: { code?: unknown; status?: unknown }): boolean {
  if (error.status === 'OK') return false
  if (error.code !== undefined) return typeof error.code === 'number' && Number.isInteger(error.code) && error.code > 0
  return typeof error.status === 'string' && /^[A-Z][A-Z_]*$/.test(error.status)
}
