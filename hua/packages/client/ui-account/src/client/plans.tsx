/** 会员、容量包与额度包的价格表；未登录同样可读。 */
import type { PlanView } from '@hua/entitlement/types'
import type { AccountFormat } from './format.ts'
import { tierName, type AccountTranslate } from './labels.ts'
import type { AccountLocaleKey } from './locales.ts'
import styles from './account.module.css'

interface PlanListProps {
  readonly plans: readonly PlanView[]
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

function describe(plan: PlanView, format: AccountFormat, t: AccountTranslate): { name: string; detail: string } {
  switch (plan.kind) {
    case 'membership':
      return {
        name: `${tierName(plan.tier, t)} · ${period(plan.periodMonths, t)}`,
        detail: t('membershipDetail', {
          credits: format.credits(plan.quotas.monthlyCredits),
          space: format.bytes(plan.quotas.spaceQuotaBytes),
          concurrency: String(plan.quotas.concurrency),
        }),
      }
    case 'space_addon':
      return {
        name: `${t('extraSpace', { size: format.bytes(plan.spaceQuotaBytes) })} · ${period(plan.periodMonths, t)}`,
        detail: t('spaceAddonDetail'),
      }
    case 'credit_top_up':
      return {
        name: t('creditAmount', { credits: format.credits(plan.credits) }),
        detail: t('creditPackDetail'),
      }
  }
}

/**
 * 按商品类型分组展示价格。
 * @param props - 服务端可售商品与格式器。
 */
export function PlanList({ plans, format, t }: PlanListProps) {
  if (plans.length === 0) return <p className={styles.muted}>{t('noPlans')}</p>
  return <>
    {GROUPS.map(group => {
      const items = plans.filter(plan => plan.kind === group.kind)
      if (items.length === 0) return null
      return <div key={group.kind}>
        <h3 className={styles.groupTitle}>{t(group.title)}</h3>
        <ul className={styles.plans}>
          {items.map(plan => {
            const text = describe(plan, format, t)
            return <li key={`${plan.productId}-${plan.version}`} className={styles.plan}>
              <span className={styles.planText}><strong>{text.name}</strong><span className={styles.muted}>{text.detail}</span></span>
              <span className={styles.price}>{format.price(plan.priceMinor)}</span>
            </li>
          })}
        </ul>
      </div>
    })}
  </>
}
