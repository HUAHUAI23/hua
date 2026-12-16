/** Localized account Settings contribution for the Desktop Client. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { AccountSnapshot } from '@hua/account/types'
import accountRemote from '@hua/account/remote'
import { AccountSection, type AccountSectionInjected } from './section.tsx'
import { en, zh, type AccountLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'settings.account': AccountLocaleKey }
}

const NS = 'settings.account'

/** Required Client services for the settings contribution and Host stream. */
export const inject = ['slots', 'locale', 'remote']

/** Register the account page and follow Host account snapshots. */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const release = await ctx.remote.$mount(accountRemote)
  try {
    ctx.inject(['remote.huaAccount'], register)
    return async () => { await release() }
  } catch (error) {
    await release()
    throw error
  }
}

function register(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'hua-ui-account: locales')
  let snapshot: AccountSnapshot = {
    phase: 'loading', user: null, accountId: null, tier: null, login: null, error: null,
  }
  const listeners = new Set<() => void>()
  const publish = (next: AccountSnapshot): void => {
    snapshot = next
    for (const listener of listeners) listener()
  }
  const t = ctx.locale.bind(NS) as AccountSectionInjected['t']
  const actions: AccountSectionInjected['actions'] = {
    getSnapshot: () => snapshot,
    subscribe: listener => { listeners.add(listener); return () => { listeners.delete(listener) } },
    startSignIn: async () => { const result = await ctx.remote.huaAccount.startSignIn(); if (result.ok) publish(result.value) },
    cancelSignIn: async (id) => { const result = await ctx.remote.huaAccount.cancelSignIn(id); if (result.ok) publish(result.value) },
    retry: async () => { const result = await ctx.remote.huaAccount.retry(); if (result.ok) publish(result.value) },
    signOut: async () => { const result = await ctx.remote.huaAccount.signOut(); if (result.ok) publish(result.value) },
  }
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'account', order: 5, label: () => t('nav'), inject: () => ({ actions, t }),
  }, AccountSection))

  ctx.effect(() => {
    const controller = new AbortController()
    const stream = ctx.remote.$stream({
      name: 'account', open: signal => ctx.remote.huaAccount.watch(signal), ended: () => new Error('Account stream ended'),
    })
    void (async () => {
      const initial = await ctx.remote.huaAccount.state()
      if (initial.ok) publish(initial.value)
      for await (const frame of stream) {
        if (controller.signal.aborted) return
        publish(frame.value)
        frame.accept()
      }
    })().catch((_error: unknown) => {
      if (!controller.signal.aborted) publish({ ...snapshot, phase: 'offline', error: 'network' })
    })
    return () => { controller.abort(); void stream.dispose(); listeners.clear() }
  }, 'hua-ui-account: account state')
}
