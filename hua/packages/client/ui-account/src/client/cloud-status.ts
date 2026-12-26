/** 模型设置、对话和画布共享账号页的脱敏摘要，不用缓存余额判断能否消费。 */
import type { AccountSnapshot } from '@hua/account/types'
import type { EntitlementView } from '@hua/entitlement/types'
import { accountFormat } from './format.ts'
import { tierName, type AccountTranslate } from './labels.ts'

/** 登录状态变化时作废旧报价，余额变化只刷新显示。 */
export interface CloudStatus {
  readonly summary: string
  readonly blocked: string | undefined
  readonly revision: number
}

/** 与账号页共用一份订阅，切换语言时也会更新。 */
export interface CloudStatusStore {
  readonly get: () => CloudStatus
  readonly subscribe: (notify: () => void) => () => void
}

/**
 * 仅显示当前账号可读的额度，离线时附带本地权益截止时间。
 * @param account - 当前登录状态。
 * @param view - Host 权益与余额。
 * @param revision - 本次绑定序号。
 * @param locale - 界面语言。
 * @param t - 账号页翻译。
 * @returns 展示文字与禁止云端提交的原因。
 */
export function cloudStatus(account: AccountSnapshot, view: EntitlementView, revision: number, locale: string, t: AccountTranslate): CloudStatus {
  const { phase } = account
  if (phase !== 'signed-in' && phase !== 'offline') {
    const reason = t(phase === 'loading' ? 'loadingValue' : phase === 'not-connected' ? 'notConnected'
      : phase === 'error' ? 'networkError' : 'signedOut')
    return { summary: reason, blocked: reason, revision }
  }
  const format = accountFormat(locale)
  const offline = phase === 'offline' || view.offline
  const { balance } = view
  const unknown = t(view.refreshing ? 'loadingValue' : 'pending')
  const plan = view.state === 'expired' ? 'free' : view.state === 'invalid' ? null : view.plan
  const blocked = offline ? t('cloudUnavailableOffline') : undefined
  const summary = [
    plan && tierName(plan, t),
    balance ? t('availableCredits', { amount: format.credits(balance.available) }) : [t('cloudAi'), unknown].join(' · '),
    balance && t(offline || view.balanceStale ? 'lastSynced' : 'updatedAt', { time: format.dateTime(balance.asOf) }),
    blocked,
    view.graceUntil !== null && (view.state === 'grace' || (offline && view.state === 'valid'))
      && t('graceUntil', { date: format.dateTime(view.graceUntil) }),
    view.state === 'expired' && t('expiredPlan'),
    view.state === 'invalid' && t('entitlementInvalid'),
  ].filter(Boolean).join(' · ')
  return { summary, blocked, revision }
}
