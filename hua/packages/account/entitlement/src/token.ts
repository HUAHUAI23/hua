/** Host 对云端签名权益的校验与时间换算。 */
import type { AccountBinding } from '@hua/account'
import { compactVerify, type CryptoKey } from 'jose'
import { z } from 'zod'
import type { EntitlementView } from './types.ts'

const day = 86400
/** 本机时钟允许比签发时间慢的上限（毫秒）。只放宽 `iat`，`exp` 与 `grace_until` 按本机时间判断。 */
const issuedAtSkewMs = 5 * 60_000
const key = z.string().min(1)
/** 十进制非负整数字符串，上限为有符号 64 位整数最大值。 */
export const decimalAmount = z.string().max(19).regex(/^(0|[1-9][0-9]*)$/)
  .refine(value => value.length < 19 || value <= '9223372036854775807')
const seconds = z.int().nonnegative().max(Math.floor(Number.MAX_SAFE_INTEGER / 1000))
const claims = z.object({
  sub: z.uuid(), account_id: z.uuid(), kid: key, plan: key, features: z.array(key),
  quotas: z.object({ monthly_credits: decimalAmount, concurrency: z.int().nonnegative(), space_quota_bytes: decimalAmount }),
  iat: seconds, exp: seconds, grace_until: seconds,
})

/** 仅来自当前环境随客户端发布的公钥。 */
export type EntitlementKeys = ReadonlyMap<string, CryptoKey>

/** 拒收原因。`HUA_ENTITLEMENT_CLOCK_SKEW` 表示令牌已通过校验，但本机时钟比签发时间慢得超过容差。 */
export type EntitlementRejection = 'HUA_ENTITLEMENT_INVALID' | 'HUA_ENTITLEMENT_CLOCK_SKEW'

/** 已验证的声明。只在 Host 内保留签发时间。 */
export interface VerifiedEntitlement {
  readonly issuedAt: number
  readonly expiresAt: number
  readonly graceUntil: number
  readonly plan: string
  readonly features: readonly string[]
  readonly quotas: NonNullable<EntitlementView['quotas']>
}

/** 按毫秒读取有效期，包含休眠唤醒和时钟回拨。 */
export function entitlementState(value: VerifiedEntitlement, now: number): EntitlementView['state'] {
  if (!Number.isSafeInteger(now) || now < value.issuedAt - issuedAtSkewMs) return 'invalid'
  if (now < value.expiresAt) return 'valid'
  return now < value.graceUntil ? 'grace' : 'expired'
}

/** 验证签名与绑定，保留已过 exp 的合法声明供本地宽限判断。失败只返回拒收原因。 */
export async function verifyEntitlement(
  token: string, binding: AccountBinding, keys: EntitlementKeys, now: () => number,
): Promise<VerifiedEntitlement | EntitlementRejection> {
  const invalid = 'HUA_ENTITLEMENT_INVALID'
  if (!/^[\w-]+\.[\w-]+\.[\w-]{86}$/.test(token)) return invalid
  let decoded: unknown
  let keyId: string | undefined
  try {
    const { payload, protectedHeader } = await compactVerify(token, header => {
      const publicKey = typeof header.kid === 'string' && keys.get(header.kid)
      if (!publicKey || publicKey.type !== 'public' || publicKey.algorithm.name !== 'Ed25519') {
        throw new Error('Untrusted entitlement key')
      }
      return publicKey
    }, { algorithms: ['EdDSA'] })
    if (protectedHeader.crit !== undefined || protectedHeader.b64 !== undefined) return invalid
    keyId = protectedHeader.kid
    decoded = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload))
  } catch {
    // 签名、密钥或编码错误均不向日志传递原始数据。
    return invalid
  }
  const result = claims.safeParse(decoded)
  if (!result.success) return invalid
  const { sub, account_id, kid, plan, features, quotas, iat, exp, grace_until } = result.data
  if (kid !== keyId || sub !== binding.userId || account_id !== binding.accountId
    || exp <= iat || exp - iat > day || grace_until < exp || grace_until - exp > 7 * day) return invalid
  const value = Object.freeze({
    issuedAt: iat * 1000, expiresAt: exp * 1000, graceUntil: grace_until * 1000,
    plan, features: Object.freeze(features),
    quotas: Object.freeze({
      monthlyCredits: quotas.monthly_credits, concurrency: quotas.concurrency, spaceQuotaBytes: quotas.space_quota_bytes,
    }),
  })
  return entitlementState(value, now()) === 'invalid' ? 'HUA_ENTITLEMENT_CLOCK_SKEW' : value
}
