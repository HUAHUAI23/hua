/** 用账号价格服务为图片和视频任务询价（CLD-CLIENT §3.3）。 */

import { AccountError, CloudHttpError, type CloudAccess } from '@hua/account'
import { CLOUD_CREDIT_CURRENCY, type CloudPriceEstimate, type CloudPriceEstimateRequest } from '@hua/contracts'
import type { Entitlements } from '@hua/entitlement'
import { CloudQuoteError, type CloudQuoter, type CloudQuoteRequest } from '@hua/generation'

/** {@link createCloudQuoter} 使用的账号与价格服务。 */
export interface CloudQuoterOptions {
  readonly account: Pick<CloudAccess, 'current'>
  readonly entitlements: Pick<Entitlements, 'estimate'>
  readonly now?: () => number
}

function billableUsage({ kind, metrics }: CloudQuoteRequest): CloudPriceEstimateRequest['usage'] {
  const quantity = kind === 'image' ? metrics.images : (metrics.durationSeconds ?? NaN) * 1000
  if (quantity === undefined || !Number.isSafeInteger(quantity) || quantity <= 0) {
    throw new CloudQuoteError('HUA_GEN_INVALID_CONFIG', '无法确认本次生成的数量或时长，请检查模型参数。')
  }
  return [{ metric: kind === 'image' ? 'images' : 'milliseconds', quantity: String(quantity) }]
}

function signedOut(cause?: unknown): CloudQuoteError {
  return new CloudQuoteError('HUA_ACCOUNT_NOT_SIGNED_IN', '云端生成需要登录，请用户登录 Hua 账号后重新估价。', { cause })
}

function quoteFailure(error: unknown): CloudQuoteError {
  if (error instanceof AccountError && error.code === 'HUA_ACCOUNT_NOT_SIGNED_IN') return signedOut(error)
  if (error instanceof CloudHttpError) {
    if (error.status === 401) return signedOut(error)
    if (error.code === 'HUA_PRICING_MISSING') {
      return new CloudQuoteError(error.code, '所选模型或规格没有云端价格，请更换规格或模型后重新估价。', { cause: error })
    }
    if (error.status === 429) {
      return new CloudQuoteError(error.code, '询价过于频繁，请稍后重新估价。', { cause: error })
    }
  }
  return new CloudQuoteError('HUA_GEN_ESTIMATE_UNAVAILABLE', '暂时无法取得云端报价，请检查网络后重新估价。', { cause: error })
}

/**
 * 构造按当前登录账号询价的函数。只读、免费，不冻结额度，失败时不改用自备密钥的参考价。
 * @param options - 账号绑定、价格服务与可选时钟。
 * @returns 供 `ctx.generation.registerCloudQuoter` 注册的询价函数，报价绑定账号、环境、价格版本与截止时间。
 */
export function createCloudQuoter({ account, entitlements, now = Date.now }: CloudQuoterOptions): CloudQuoter {
  return async (request, signal) => {
    const binding = account.current()
    if (!binding) throw signedOut()
    if (request.direct) {
      signal.throwIfAborted()
      return {
        direct: true, amount: 0, currency: CLOUD_CREDIT_CURRENCY, metrics: {},
        cloud: { accountId: String(binding.accountId), environment: binding.environment, priceVersion: 'unquoted', expiresAt: 0 },
      }
    }
    const usage = billableUsage(request)
    let price: CloudPriceEstimate
    try {
      price = await entitlements.estimate({
        model: String(request.model), taskKind: request.kind, usage, ...(request.spec && { spec: request.spec }),
      }, signal)
    } catch (error) {
      signal.throwIfAborted()
      throw quoteFailure(error)
    }
    signal.throwIfAborted()
    if (account.current() !== binding) throw signedOut()
    const amount = Number(price.total)
    if (!Number.isSafeInteger(amount)) {
      throw new CloudQuoteError('HUA_GEN_ESTIMATE_UNAVAILABLE', '云端报价超出可处理的范围，请检查模型参数。')
    }
    if (price.expiresAt <= now()) {
      throw new CloudQuoteError('HUA_GEN_ESTIMATE_UNAVAILABLE', '云端报价已过期，请校准系统时间后重新估价。')
    }
    return {
      currency: CLOUD_CREDIT_CURRENCY,
      amount,
      metrics: request.metrics,
      ...(price.spec && { spec: price.spec }),
      cloud: {
        accountId: String(binding.accountId),
        environment: binding.environment,
        priceVersion: price.priceVersion,
        expiresAt: price.expiresAt,
      },
    }
  }
}
