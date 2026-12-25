/** Account status, membership, quota and browser-login controls for Hua Settings. */

import { useEffect, useState, useSyncExternalStore } from 'react'
import type { AccountSnapshot } from '@hua/account/types'
import type { EntitlementView, MembershipAndPlans } from '@hua/entitlement/types'
import { accountFormat } from './format.ts'
import type { AccountTranslate } from './labels.ts'
import { MembershipSummary } from './membership.tsx'
import { PlanList } from './plans.tsx'
import styles from './account.module.css'

/** Client-side account state and Host operations. */
export interface AccountSectionInjected {
  readonly actions: {
    readonly getSnapshot: () => AccountSnapshot
    readonly subscribe: (listener: () => void) => () => void
    readonly startSignIn: () => Promise<void>
    readonly cancelSignIn: (id: string) => Promise<void>
    readonly retry: () => Promise<void>
    readonly signOut: () => Promise<void>
    readonly getEntitlements: () => EntitlementView
    readonly subscribeEntitlements: (listener: () => void) => () => void
    /** Re-read entitlement and balance; rejects when the Host cannot be reached. */
    readonly refresh: () => Promise<void>
    /** Read sellable plans, plus membership periods when signed in. */
    readonly offers: () => Promise<MembershipAndPlans>
  }
  readonly t: AccountTranslate
  /** Active interface locale id, used for numbers and dates. */
  readonly locale: () => string
}

interface Offers {
  /** Account the result belongs to; another account never renders it. */
  readonly owner: string | null
  readonly data: MembershipAndPlans | null
  readonly failed: boolean
}

/** Read offers again whenever the account, plan or an explicit reload changes. */
function useOffers(
  offers: AccountSectionInjected['actions']['offers'], account: AccountSnapshot, plan: string | null,
): { current: Offers | null; reload: () => void } {
  const [result, setResult] = useState<Offers | null>(null)
  const [revision, setRevision] = useState(0)
  const { phase, accountId } = account
  const readable = phase === 'signed-in' || phase === 'signed-out' || phase === 'error'
  useEffect(() => {
    if (!readable) return
    let current = true
    offers().then(
      data => { if (current) setResult({ owner: accountId, data, failed: false }) },
      (_error: unknown) => { if (current) setResult({ owner: accountId, data: null, failed: true }) },
    )
    return () => { current = false }
  }, [offers, readable, accountId, plan, revision])
  return {
    current: readable && result?.owner === accountId ? result : null,
    reload: () => { setResult(null); setRevision(value => value + 1) },
  }
}

/** Render account details, membership, quota and the active sign-in action. */
export function AccountSection({ actions, t, locale }: AccountSectionInjected) {
  const state = useSyncExternalStore(actions.subscribe, actions.getSnapshot, actions.getSnapshot)
  const view = useSyncExternalStore(actions.subscribeEntitlements, actions.getEntitlements, actions.getEntitlements)
  const offers = useOffers(actions.offers, state, view.plan)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const [showPlans, setShowPlans] = useState(false)
  const run = async (operation: () => Promise<void>): Promise<void> => {
    setPending(true)
    setFailed(false)
    try { await operation() } catch { setFailed(true) } finally { setPending(false) }
  }
  const { login, phase } = state
  const offline = phase === 'offline'
  // An offline start keeps no profile, so cached entitlement data is the only sign of a saved account.
  const cached = view.plan !== null || view.balance !== null
  const format = accountFormat(locale())
  const message = offline ? t('offline')
    : state.error === 'keychain' ? t('keychainError')
      : state.error === 'protocol' ? t('protocolError')
        : state.error === 'expired' ? t('expired')
          : state.error === 'network' ? t('networkError') : null
  const signOut = <button type="button" className={styles.button} disabled={pending} onClick={() => { void run(actions.signOut) }}>
    {t('signOut')}
  </button>

  return <section className={styles.root} aria-labelledby="hua-account-title">
    <h1 id="hua-account-title" className={styles.title}>{t('title')}</h1>
    {phase === 'loading' ? <p role="status">{t('loading')}</p> : null}

    {phase === 'not-connected' ? <div>
      <p><strong>{t('notConnected')}</strong></p>
      <p className={styles.muted}>{t('notConnectedDetail')}</p>
    </div> : null}

    {phase === 'signed-in' ? <div className={styles.identity}>
      <p><strong>{state.user?.displayName}</strong> <span className={styles.muted}>{t('signedIn')}</span></p>
      <div className={styles.actions}>
        <button type="button" className={styles.button} disabled={pending || view.refreshing} onClick={() => {
          offers.reload()
          void run(actions.refresh)
        }}>{view.refreshing ? t('refreshing') : t('refresh')}</button>
        {signOut}
      </div>
    </div> : null}

    {phase === 'signed-out' || phase === 'error' || offline ? <div className={styles.identity}>
      <div>
        {message ? <p className={styles.alert} role="alert">{message}</p> : <p><strong>{t('signedOut')}</strong></p>}
        <p className={styles.muted}>{offline && cached ? t('offlineCached') : t('localAvailable')}</p>
      </div>
      <div className={styles.actions}>
        <button type="button" className={styles.primaryButton} disabled={pending} onClick={() => {
          void run(phase === 'signed-out' ? actions.startSignIn : actions.retry)
        }}>
          {phase === 'signed-out' ? t(pending ? 'signingIn' : 'signIn') : t('retry')}
        </button>
        {offline && cached ? signOut : null}
      </div>
    </div> : null}

    {phase === 'authorizing' && login ? <div className={styles.card}>
      <p>{t('code')}</p>
      <p className={styles.code}><strong>{login.userCode}</strong></p>
      <p><a href={login.verifyUrl} target="_blank" rel="noreferrer">{t('verify')}</a></p>
      <div className={styles.actions}>
        <button type="button" className={styles.button} disabled={pending} onClick={() => {
          void run(() => actions.cancelSignIn(login.id))
        }}>{t('cancel')}</button>
      </div>
    </div> : null}
    {failed ? <p className={styles.alert} role="alert">{t('networkError')}</p> : null}

    {phase === 'signed-in' || (offline && cached)
      ? <MembershipSummary view={view} offline={offline} loadingTier={state.tier}
        membership={offers.current?.data?.membership ?? null} format={format} t={t} />
      : null}

    {phase === 'not-connected' || phase === 'loading' || phase === 'authorizing' ? null : <div className={styles.card}>
      <button type="button" className={styles.button} aria-expanded={showPlans} aria-controls="hua-account-plans"
        onClick={() => { setShowPlans(value => !value) }}>
        {t(showPlans ? 'hidePlans' : 'showPlans')}
      </button>
      <div id="hua-account-plans" hidden={!showPlans}>
        {offline ? <p className={styles.muted}>{t('plansOffline')}</p>
          : offers.current === null ? <p role="status">{t('plansLoading')}</p>
            : offers.current.data === null ? <div className={styles.identity}>
              <p className={styles.alert} role="alert">{t('plansFailed')}</p>
              <button type="button" className={styles.button} onClick={offers.reload}>{t('retry')}</button>
            </div>
              : <>
                <PlanList plans={offers.current.data.items} format={format} t={t} />
                <p className={styles.muted}>{t('priceNote')}</p>
              </>}
      </div>
    </div>}
  </section>
}
