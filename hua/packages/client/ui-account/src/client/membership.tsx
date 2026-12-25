/** 会员档位、云端额度与云空间的只读摘要。 */
import type { EntitlementView, MembershipView } from '@hua/entitlement/types'
import type { AccountFormat } from './format.ts'
import { tierName, type AccountTranslate } from './labels.ts'
import type { AccountLocaleKey } from './locales.ts'
import styles from './account.module.css'

const ERROR_KEYS = new Map<string, AccountLocaleKey>([
  ['HUA_ENTITLEMENT_INVALID', 'entitlementInvalid'],
  ['HUA_ENTITLEMENT_CACHE_UNAVAILABLE', 'entitlementCacheUnavailable'],
  ['HUA_ACCOUNT_NOT_SIGNED_IN', 'entitlementSignedOut'],
])

interface MembershipSummaryProps {
  readonly view: EntitlementView
  /** 账号服务离线；权益快照可能尚未收到离线状态。 */
  readonly offline: boolean
  /** 账号快照中的档位，仅在权益加载期间展示。 */
  readonly loadingTier: string | null
  /** 当前账号的会员周期；离线或尚未读到时为 null。 */
  readonly membership: MembershipView | null
  readonly format: AccountFormat
  readonly t: AccountTranslate
}

function planLabel({ view, loadingTier, t }: MembershipSummaryProps): string {
  if (view.state === 'expired') return tierName('free', t)
  if (view.state !== 'invalid' && view.plan !== null) return tierName(view.plan, t)
  if (view.refreshing) return loadingTier === null ? t('loadingValue') : tierName(loadingTier, t)
  return t('pending')
}

/**
 * 展示当前档位、额度和云空间。未知值显示「待同步」，零值显示 0。
 * @param props - 脱敏快照、会员周期与格式器。
 */
export function MembershipSummary(props: MembershipSummaryProps) {
  const { view, offline, membership, format, t } = props
  const { balance } = view
  // 过期或未通过校验的权益不再代表当前容量与月额度。
  const quotas = view.state === 'expired' || view.state === 'invalid' ? null : view.quotas
  const unknown = view.refreshing ? t('loadingValue') : t('pending')
  const amount = (value: string | undefined) => value === undefined ? unknown : format.credits(value)
  const errorKey = view.error === null ? null : ERROR_KEYS.get(view.error) ?? 'entitlementUnavailable'
  const graceUntil = view.graceUntil !== null && (view.state === 'grace' || (offline && view.state === 'valid'))
    ? format.dateTime(view.graceUntil) : null

  return <>
    <div className={styles.card}>
      <div className={styles.planRow}>
        <span className={styles.badge}>{planLabel(props)}</span>
        {membership?.endsAt != null && view.state !== 'expired'
          ? <span>{t('endsAt', { date: format.date(membership.endsAt) })}</span> : null}
        {membership?.nextGrantAt != null && view.state !== 'expired'
          ? <span className={styles.muted}>{t('nextGrantAt', { date: format.date(membership.nextGrantAt) })}</span> : null}
      </div>
      {view.state === 'expired' ? <p className={styles.note}>{t('expiredPlan')}</p> : null}
      {graceUntil === null ? null : <p className={styles.note}>{t('graceUntil', { date: graceUntil })}</p>}
      {errorKey === null ? null : <p className={styles.alert} role="alert">{t(errorKey)}</p>}
    </div>

    <div className={styles.card}>
      <h2 className={styles.cardTitle}>{t('cloudAi')}</h2>
      <dl className={styles.stats}>
        <div><dt>{t('available')}</dt><dd>{amount(balance?.available)}</dd></div>
        <div><dt>{t('held')}</dt><dd>{amount(balance?.held)}</dd></div>
        <div><dt>{t('usedThisMonth')}</dt><dd>{amount(balance?.usedThisMonth)}</dd></div>
        <div><dt>{t('monthlyCredits')}</dt><dd>{amount(quotas?.monthlyCredits)}</dd></div>
      </dl>
      {balance === null ? null : <p className={styles.muted}>
        {t(offline || view.balanceStale ? 'lastSynced' : 'updatedAt', { time: format.dateTime(balance.asOf) })}
      </p>}
      {offline ? <p className={styles.note}>{t('cloudUnavailableOffline')}</p> : null}
    </div>

    <div className={styles.card}>
      <h2 className={styles.cardTitle}>{t('cloudSpace')}</h2>
      <dl className={styles.stats}>
        <div><dt>{t('totalSpace')}</dt><dd>{quotas === null ? unknown : format.bytes(quotas.spaceQuotaBytes)}</dd></div>
      </dl>
      {membership !== null && membership.addons.length > 0 && view.state !== 'expired' ? <>
        <p className={styles.muted}>{t('includesAddons')}</p>
        <ul className={styles.addons}>
          {membership.addons.map(addon => <li key={`${addon.productId}-${String(addon.startsAt)}`}>
            {t('addon', { size: format.bytes(addon.spaceQuotaBytes), date: format.date(addon.endsAt) })}
          </li>)}
        </ul>
      </> : null}
    </div>
  </>
}
