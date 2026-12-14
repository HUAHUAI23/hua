/** Account status and browser-login controls for Hua Settings. */

import { useSyncExternalStore, useState } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { AccountSnapshot } from '@hua/account/types'
import type { en } from './locales.ts'

/** Client-side account state and Host operations. */
export interface AccountSectionInjected {
  readonly actions: {
    readonly getSnapshot: () => AccountSnapshot
    readonly subscribe: (listener: () => void) => () => void
    readonly startSignIn: () => Promise<void>
    readonly cancelSignIn: (id: string) => Promise<void>
    readonly retry: () => Promise<void>
    readonly signOut: () => Promise<void>
  }
  readonly t: (key: keyof typeof en) => string
}

type Props = PropsRuntime<'settings.section'> & AccountSectionInjected

/** Render account details and the active sign-in action. */
export function AccountSection({ actions, t }: Props) {
  const state = useSyncExternalStore(actions.subscribe, actions.getSnapshot, actions.getSnapshot)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const run = async (operation: () => Promise<void>): Promise<void> => {
    setPending(true)
    setFailed(false)
    try { await operation() } catch { setFailed(true) } finally { setPending(false) }
  }
  const { login } = state
  const message = state.phase === 'offline' ? t('offline')
    : state.error === 'keychain' ? t('keychainError')
      : state.error === 'protocol' ? t('protocolError')
        : state.error === 'expired' ? t('expired')
          : state.error === 'network' ? t('networkError') : null

  return <section aria-labelledby="hua-account-title">
    <h1 id="hua-account-title">{t('title')}</h1>
    {state.phase === 'loading' ? <p role="status">{t('loading')}</p> : null}
    {state.phase === 'signed-in' ? <div>
      <p>{t('signedIn')} · {state.user?.displayName}</p>
      <p>{t('tier')}: {state.tier}</p>
      <button disabled={pending} onClick={() => { void run(actions.signOut) }}>{t('signOut')}</button>
    </div> : null}
    {state.phase === 'signed-out' || state.phase === 'error' || state.phase === 'offline' ? <div>
      {message ? <p role="alert">{message}</p> : <p>{t('signedOut')}</p>}
      <button disabled={pending} onClick={() => {
        void run(state.phase === 'signed-out' ? actions.startSignIn : actions.retry)
      }}>
        {pending ? t('signingIn') : state.phase === 'signed-out' ? t('signIn') : t('retry')}
      </button>
    </div> : null}
    {state.phase === 'authorizing' && login ? <div>
      <p>{t('code')}</p>
      <p><strong>{login.userCode}</strong></p>
      <p><a href={login.verifyUrl} target="_blank" rel="noreferrer">{t('verify')}</a></p>
      <button disabled={pending} onClick={() => { void run(() => actions.cancelSignIn(login.id)) }}>{t('cancel')}</button>
    </div> : null}
    {failed ? <p role="alert">{t('networkError')}</p> : null}
  </section>
}
