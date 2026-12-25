/** 会员、容量包与额度包的价格表与购买入口；未登录同样可读。 */
import type { OrderProduct, PlanView } from '@hua/entitlement/types'
import type { AccountFormat } from './format.ts'
import { tierName, type AccountTranslate } from './labels.ts'
import type { AccountLocaleKey } from './locales.ts'
import styles from './account.module.css'

interface PlanListProps {
  readonly plans: readonly PlanView[]
  /** 与当前会员同档、购买即续期的商品。 */
  readonly renewable: readonly string[]
  readonly onBuy: (plan: PlanView) => void
  readonly format: AccountFormat
  readonly t: AccountTranslate
}

const GROUPS: readonly { readonly kind: PlanView['kind']; readonly title: AccountLocaleKey }[] = [
  { kind: 'membership', title: 'membershipPlans' },
  { kind: 'space_addon', title: 'spaceAddons' },
  { kind: 'credit_top_up', title: 'creditPacks' },
]

function period(months: number, t: AccountTranslate): string {
  if (months === 1) return t('monthly')
  if (months === 12) return t('yearly')
  return t('everyMonths', { count: String(months) })
}

/**
 * 根据商品快照生成订单列表和付款页的展示名称。
 * @param product - 下单时保存的商品快照。
 * @param format - 当前语言的格式器。
 * @param t - 账号页翻译函数。
 * @returns 可读名称；不认识的商品类型返回通用名称，不含内部标识。
 */
export function orderProductName(product: OrderProduct | undefined, format: AccountFormat, t: AccountTranslate): string {
  switch (product?.kind) {
    case 'membership':
      return `${tierName(product.tier, t)} · ${period(product.periodMonths, t)}`
    case 'space_addon':
      return `${t('extraSpace', { size: format.bytes(product.spaceQuotaBytes) })} · ${period(product.periodMonths, t)}`
    case 'credit_top_up':
      return t('creditAmount', { credits: format.credits(product.credits) })
    case 'unknown':
    case undefined:
      return t('unknownProduct')
  }
}

/**
 * @param plan - 可售商品。
 * @param format - 当前语言的格式器。
 * @param t - 账号页翻译函数。
 * @returns 商品名称与发放内容。
 */
export function describePlan(plan: PlanView, format: AccountFormat, t: AccountTranslate): { name: string; detail: string } {
  const name = orderProductName(plan, format, t)
  switch (plan.kind) {
    case 'membership':
      return {
        name,
        detail: t('membershipDetail', {
          credits: format.credits(plan.quotas.monthlyCredits),
          space: format.bytes(plan.quotas.spaceQuotaBytes),
          concurrency: String(plan.quotas.concurrency),
        }),
      }
    case 'space_addon':
      return {
        name,
        detail: t('spaceAddonDetail'),
      }
    case 'credit_top_up':
      return {
        name,
        detail: t('creditPackDetail'),
      }
  }
}

/**
 * 按商品类型分组展示价格。
 * @param props - 服务端可售商品、格式器与购买回调。
 */
export function PlanList({ plans, renewable, onBuy, format, t }: PlanListProps) {
  if (plans.length === 0) return <p className={styles.muted}>{t('noPlans')}</p>
  return <>
    {GROUPS.map(group => {
      const items = plans.filter(plan => plan.kind === group.kind)
      if (items.length === 0) return null
      return <div key={group.kind}>
        <h3 className={styles.groupTitle}>{t(group.title)}</h3>
        <ul className={styles.plans}>
          {items.map(plan => {
            const text = describePlan(plan, format, t)
            const renews = renewable.includes(plan.productId)
            return <li key={`${plan.productId}-${plan.version}`} className={styles.plan}>
              <span className={styles.planText}><strong>{text.name}</strong><span className={styles.muted}>{text.detail}</span></span>
              <span className={styles.orderSide}>
                <span className={styles.price}>{format.price(plan.priceMinor)}</span>
                <button type="button" className={styles.button} aria-label={t(renews ? 'renewPlan' : 'buyPlan', { plan: text.name })}
                  onClick={() => { onBuy(plan) }}>{t(renews ? 'renew' : 'buy')}</button>
              </span>
            </li>
          })}
        </ul>
      </div>
    })}
  </>
}
