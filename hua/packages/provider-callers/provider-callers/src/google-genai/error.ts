/**
 * @param error - Google 成功响应内的错误对象。
 * @returns 是否有明确的错误码或失败状态。空对象或 OK 状态无法证明请求失败。
 */
export function hasGoogleFailure(error: { code?: unknown; status?: unknown }): boolean {
  if (error.status === 'OK') return false
  if (error.code !== undefined) return typeof error.code === 'number' && Number.isInteger(error.code) && error.code > 0
  return typeof error.status === 'string' && /^[A-Z][A-Z_]*$/.test(error.status)
}
