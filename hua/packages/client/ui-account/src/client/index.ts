/** Localized account Settings contribution for the Desktop Client. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type { AccountSnapshot } from '@hua/account/types'
import accountRemote from '@hua/account/remote'
import { emptyEntitlements, type EntitlementView } from '@hua/entitlement/types'
import entitlementRemote from '@hua/entitlement/remote'
import { AccountAction } from './AccountAction.tsx'
import { AccountSection, type AccountSectionInjected } from './section.tsx'
import { cloudStatus, type CloudStatusStore } from './cloud-status.ts'
import { OrderDesk } from './orders.ts'
import { en, zh, type AccountLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'settings.account': AccountLocaleKey }
}

export type { CloudStatus, CloudStatusStore } from './cloud-status.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    huaCloudStatus: CloudStatusStore
  }
}

const NS = 'settings.account'

/** Required Client services for the settings contribution and Host stream. */
export const inject = ['slots', 'locale', 'remote']

/** Register the account page and follow Host account and entitlement snapshots. */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const releases: (() => Promise<void>)[] = []
  const release = async (): Promise<void> => { for (const dispose of releases.splice(0)) await dispose() }
  try {
    releases.push(await ctx.remote.$mount(accountRemote))
    releases.push(await ctx.remote.$mount(entitlementRemote))
    ctx.inject(['remote.huaAccount', 'remote.huaEntitlements'], register)
    return release
  } catch (error) {
    await release()
    throw error
  }
}

/** Latest Host value with change notification for one Client subscription. */
function store<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    get: (): T => value,
    publish: (next: T): void => {
      value = next
      for (const listener of listeners) listener()
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    clear: (): void => { listeners.clear() },
  }
}

type HostResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: { readonly code: string } }

/** Host failures reach the page as a code only; the page owns the wording. */
function unwrap<T>(result: HostResult<T>): T {
  if (result.ok) return result.value
  const { code } = result.error
  throw Object.assign(new Error(code), { code })
}

function register(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'hua-ui-account: locales')
  const account = store<AccountSnapshot>({
    phase: 'loading', user: null, accountId: null, tier: null, login: null, error: null,
  })
  const entitlements = store<EntitlementView>(emptyEntitlements)
  const desk = new OrderDesk({
    order: async intent => unwrap(await ctx.remote.huaEntitlements.order(intent)),
    orders: async query => unwrap(await ctx.remote.huaEntitlements.orders(query)),
    checkout: async orderId => unwrap(await ctx.remote.huaEntitlements.checkout({ orderId })),
  })
  const publish = (next: AccountSnapshot): void => {
    // An offline start reports no account ID although the binding is unchanged, so it keeps the current orders.
    if (next.phase !== 'offline' && next.phase !== 'loading') desk.setOwner(next.accountId)
    account.publish(next)
  }
  const t = ctx.locale.bind(NS) as AccountSectionInjected['t']
  const locale = (): string => ctx.locale.getLocale().active
  let revision = 0
  const readStatus = () => cloudStatus(account.get(), entitlements.get(), revision, locale(), t)
  const status = store(readStatus())
  const update = () => { status.publish(readStatus()) }
  ctx.provide('huaCloudStatus', { get: status.get, subscribe: status.subscribe })
  ctx.effect(() => account.subscribe(() => { revision++; update() }), 'hua-ui-account: cloud identity')
  ctx.effect(() => entitlements.subscribe(update), 'hua-ui-account: cloud balance')
  ctx.on('locale/change', update)
  const actions: AccountSectionInjected['actions'] = {
    getSnapshot: account.get,
    subscribe: account.subscribe,
    getEntitlements: entitlements.get,
    subscribeEntitlements: entitlements.subscribe,
    refresh: async () => {
      const result = await ctx.remote.huaEntitlements.refresh()
      if (!result.ok) throw new Error('Entitlement refresh failed')
      entitlements.publish(result.value)
    },
    offers: async () => {
      const result = await ctx.remote.huaEntitlements.offers()
      if (!result.ok) throw new Error('Plan listing failed')
      return result.value
    },
    desk,
    transactions: async query => unwrap(await ctx.remote.huaEntitlements.transactions(query)),
    // The watch stream can deliver signed-in before this request returns its device code.
    startSignIn: async () => { await ctx.remote.huaAccount.startSignIn() },
    cancelSignIn: async (id) => { const result = await ctx.remote.huaAccount.cancelSignIn(id); if (result.ok) publish(result.value) },
    retry: async () => { const result = await ctx.remote.huaAccount.retry(); if (result.ok) publish(result.value) },
    signOut: async () => { const result = await ctx.remote.huaAccount.signOut(); if (result.ok) publish(result.value) },
  }
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: 'hua-account', locale: NS,
    inject: () => ({ label: () => t('nav'), openAccount: () => { ctx.emit('settings/open-section', 'account') } }),
  }, AccountAction))
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'account', order: 5, label: () => t('nav'), inject: () => ({ actions, t, locale }),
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
      if (!controller.signal.aborted) publish({ ...account.get(), phase: 'offline', error: 'network' })
    })
    return () => { controller.abort(); void stream.dispose(); account.clear() }
  }, 'hua-ui-account: account state')

  ctx.effect(() => {
    const controller = new AbortController()
    const stream = ctx.remote.$stream({
      name: 'entitlements', open: signal => ctx.remote.huaEntitlements.watch(signal),
      ended: () => new Error('Entitlement stream ended'),
    })
    void (async () => {
      const initial = await ctx.remote.huaEntitlements.state()
      if (initial.ok) entitlements.publish(initial.value)
      for await (const frame of stream) {
        if (controller.signal.aborted) return
        entitlements.publish(frame.value)
        frame.accept()
      }
    })().catch((_error: unknown) => {
      // The last snapshot stays visible and is marked as no longer current.
      if (!controller.signal.aborted) {
        entitlements.publish({ ...entitlements.get(), refreshing: false, balanceStale: true, error: 'HUA_ACCOUNT_UNAVAILABLE' })
      }
    })
    return () => { controller.abort(); void stream.dispose(); entitlements.clear() }
  }, 'hua-ui-account: entitlement state')

  ctx.effect(() => {
    const controller = new AbortController()
    const stream = ctx.remote.$stream({
      name: 'orders', open: signal => ctx.remote.huaEntitlements.watchOrders(signal), ended: () => new Error('Order stream ended'),
    })
    void (async () => {
      for await (const frame of stream) {
        if (controller.signal.aborted) return
        desk.merge(frame.value)
        frame.accept()
      }
    })().catch((_error: unknown) => {
      // Orders stay readable through the list refresh; the account stream reports the lost connection.
    })
    return () => { controller.abort(); void stream.dispose() }
  }, 'hua-ui-account: orders')
}
