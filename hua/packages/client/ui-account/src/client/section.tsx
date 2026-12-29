/** Account status, membership, quota, billing and browser-login controls for Hua Settings. */

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { writeClipboard } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AccountSnapshot } from '@hua/account/types'
import type { CatalogStatus, EntitlementView, MembershipAndPlans, TransactionPage, UsageQuery } from '@hua/entitlement/types'
import { Billing } from './billing.tsx'
import { accountFormat } from './format.ts'
import type { AccountTranslate } from './labels.ts'
import type { AccountLocaleKey } from './locales.ts'
import { MembershipSummary } from './membership.tsx'
import type { OrderDesk } from './orders.ts'
import styles from './account.module.css'

function catalogMessageKey(status: CatalogStatus): AccountLocaleKey {
  if (status.error === 'HUA_CATALOG_INVALID') {
    return status.hasCachedContent ? 'catalogInvalidCached' : 'catalogInvalidBuiltin'
  }
  if (status.error === 'HUA_CATALOG_CACHE_UNAVAILABLE') {
    return status.hasCachedContent ? 'catalogCacheUnavailableCached' : 'catalogCacheUnavailableBuiltin'
  }
  return status.hasCachedContent ? 'catalogUnavailableCached' : 'catalogUnavailableBuiltin'
}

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
    /** Orders and pending purchase intents; outlives this page. */
    readonly desk: OrderDesk
    /** Read one page of the server-side credit ledger. */
    readonly transactions: (query: UsageQuery) => Promise<TransactionPage>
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

/** Read offers again whenever the account, the entitlement token or an explicit reload changes. */
function useOffers(
  offers: AccountSectionInjected['actions']['offers'], account: AccountSnapshot, view: EntitlementView,
): { current: Offers | null; reload: () => void } {
  const [result, setResult] = useState<Offers | null>(null)
  const [revision, setRevision] = useState(0)
  const { phase, accountId } = account
  // Every token the Host accepts has a new expiry, so purchases, grants and expiries also update the membership period.
  const { plan, expiresAt } = view
  const readable = phase === 'signed-in' || phase === 'signed-out' || phase === 'error'
  useEffect(() => {
    if (!readable) return
    let current = true
    offers().then(
      data => { if (current) setResult({ owner: accountId, data, failed: false }) },
      (_error: unknown) => { if (current) setResult({ owner: accountId, data: null, failed: true }) },
    )
    return () => { current = false }
  }, [offers, readable, accountId, plan, expiresAt, revision])
  return {
    current: readable && result?.owner === accountId ? result : null,
    reload: () => { setResult(null); setRevision(value => value + 1) },
  }
}

function LoginCode({ code, t }: { code: string; t: AccountTranslate }) {
  const [copy, setCopy] = useState<'idle' | 'pending' | 'copied' | 'failed'>('idle')
  async function copyCode() {
    setCopy('pending')
    setCopy(await writeClipboard(code) ? 'copied' : 'failed')
  }
  return <div className={styles.codeRow}>
    <strong className={styles.code}>{code}</strong>
    <button type="button" className={styles.button} disabled={copy === 'pending'} onClick={() => { void copyCode() }}>
      {t('copy')}
    </button>
    <span className={styles.muted} role="status">
      {copy === 'copied' && t('copied')}
      {copy === 'failed' && t('copyManually')}
    </span>
  </div>
}

/** Render account details, membership, quota and the active sign-in action. */
export function AccountSection({ actions, t, locale }: AccountSectionInjected) {
  const state = useSyncExternalStore(actions.subscribe, actions.getSnapshot, actions.getSnapshot)
  const view = useSyncExternalStore(actions.subscribeEntitlements, actions.getEntitlements, actions.getEntitlements)
  const offers = useOffers(actions.offers, state, view)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const run = useCallback(async (operation: () => Promise<void>): Promise<void> => {
    setPending(true)
    setFailed(false)
    try { await operation() } catch { setFailed(true) } finally { setPending(false) }
  }, [])
  const { login, phase } = state
  const signIn = useCallback(() => {
    void run(phase === 'signed-out' ? actions.startSignIn : actions.retry)
  }, [run, actions, phase])
  const offline = phase === 'offline'
  // An offline start keeps no profile, so cached entitlement data is the only sign of a saved account.
  const cached = view.plan !== null || view.balance !== null
  const format = accountFormat(locale())
  const catalogMessage = view.catalogStatus === undefined || phase === 'not-connected' || phase === 'loading'
    ? null
    : t(catalogMessageKey(view.catalogStatus))
  const message = state.error === 'denied' || state.error === 'revoke' ? t(state.error)
    : offline ? t('offline')
    : state.error === 'keychain' ? t(state.web ? 'webStorage' : 'keychainError')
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
      <p><strong>{t(state.web ? 'webUnavailable' : 'notConnected')}</strong></p>
      {state.web ? null : <p className={styles.muted}>{t('notConnectedDetail')}</p>}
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
        <button type="button" className={styles.primaryButton} disabled={pending} onClick={signIn}>
          {phase === 'signed-out' ? t(pending ? 'signingIn' : 'signIn') : t('retry')}
        </button>
        {offline && cached ? signOut : null}
      </div>
    </div> : null}

    {phase === 'authorizing' && login ? <div className={styles.card}>
      <p>{t(state.web ? 'webCode' : 'code')}</p>
      <LoginCode key={login.id} code={login.userCode} t={t} />
      <p className={styles.muted}>{t('codeValidity')}</p>
      <div className={styles.actions}>
        <a className={styles.primaryButton} href={login.verifyUrl} target="_blank" rel="noreferrer">{t('verify')}</a>
        <button type="button" className={styles.button} disabled={pending} onClick={() => {
          void run(() => actions.cancelSignIn(login.id))
        }}>{t('cancel')}</button>
      </div>
    </div> : null}
    {failed ? <p className={styles.alert} role="alert">{t('networkError')}</p> : null}
    {catalogMessage === null ? null : <p className={styles.alert} role="alert">{catalogMessage}</p>}

    {phase === 'signed-in' || (offline && cached)
      ? <MembershipSummary view={view} offline={offline} loadingTier={state.tier}
        membership={offers.current?.data?.membership ?? null} format={format} t={t} />
      : null}

    {phase === 'not-connected' || phase === 'loading' || phase === 'authorizing' ? null
      : <Billing key={state.accountId ?? ''} signedIn={phase === 'signed-in'} offline={offline} offers={offers.current}
        onReloadOffers={offers.reload} onSignIn={signIn}
        desk={actions.desk} transactions={actions.transactions} format={format} t={t} />}
  </section>
}
