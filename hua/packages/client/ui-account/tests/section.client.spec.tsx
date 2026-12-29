// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountSnapshot } from '@hua/account/types'
import { emptyEntitlements, type EntitlementView, type MembershipAndPlans } from '@hua/entitlement/types'
import { cloudStatus } from '../src/client/cloud-status.ts'
import { OrderDesk } from '../src/client/orders.ts'
import { AccountSection, type AccountSectionInjected } from '../src/client/section.tsx'
import { en, zh } from '../src/client/locales.ts'

Element.prototype.scrollIntoView = vi.fn() // jsdom 不实现滚动
beforeEach(() => { vi.stubEnv('TZ', 'UTC') })
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals() })

const signedOut: AccountSnapshot = { phase: 'signed-out', user: null, accountId: null, tier: null, login: null, error: null }
const signedIn: AccountSnapshot = {
  ...signedOut, phase: 'signed-in', user: { id: 'user-1', displayName: '林青' }, accountId: 'account-1', tier: 'pro',
}
const at = (iso: string): number => Date.parse(iso)
const synced = at('2026-12-24T08:30:00Z')

const valid: EntitlementView = {
  state: 'valid', refreshing: false, offline: false, plan: 'pro', features: ['advanced-chains'],
  quotas: { monthlyCredits: '100000', concurrency: 4, spaceQuotaBytes: '322122547200' },
  expiresAt: at('2026-12-25T08:30:00Z'), graceUntil: at('2027-01-01T08:30:00Z'),
  balance: { total: '80000', held: '1200', available: '78800', usedThisMonth: '21200', asOf: synced },
  balanceStale: false, error: null,
}

const plans: MembershipAndPlans = {
  membership: null,
  currentTier: null,
  renewableProductIds: [],
  nextCursor: null,
  items: [
    {
      kind: 'membership', productId: 'pro-monthly', version: '1', priceMinor: '3900', currency: 'CNY', methodIds: ['alipay'],
      periodMonths: 1, tier: 'pro', features: ['advanced-chains'],
      quotas: { monthlyCredits: '100000', concurrency: 4, spaceQuotaBytes: '107374182400' },
    },
    {
      kind: 'membership', productId: 'studio-yearly', version: '1', priceMinor: '99900', currency: 'CNY', methodIds: ['wechat'],
      periodMonths: 12, tier: 'studio', features: [],
      quotas: { monthlyCredits: '500000', concurrency: 8, spaceQuotaBytes: '536870912000' },
    },
    { kind: 'space_addon', productId: 'space', version: '1', priceMinor: '1500', currency: 'CNY', methodIds: ['alipay'], periodMonths: 3, spaceQuotaBytes: '214748364800' },
    { kind: 'credit_top_up', productId: 'credits', version: '1', priceMinor: '1000', currency: 'CNY', methodIds: ['wechat'], credits: '50000' },
  ],
}

const member: MembershipAndPlans = {
  ...plans,
  currentTier: 'pro',
  membership: {
    tier: 'pro', startsAt: at('2026-12-01T00:00:00Z'), endsAt: at('2027-01-01T00:00:00Z'), nextGrantAt: null,
    addons: [{ productId: 'space', startsAt: at('2026-12-01T00:00:00Z'), endsAt: at('2027-03-01T00:00:00Z'), spaceQuotaBytes: '214748364800' }],
  },
}

interface Setup {
  account?: AccountSnapshot
  view?: EntitlementView
  locale?: 'en' | 'zh'
  operations?: Partial<AccountSectionInjected['actions']>
}

function setup({ account = signedOut, view = emptyEntitlements, locale = 'en', operations = {} }: Setup = {}) {
  let current = account
  let entitlements = view
  const listeners = new Set<() => void>()
  const notify = (): void => { for (const listener of listeners) listener() }
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
  const actions: AccountSectionInjected['actions'] = {
    getSnapshot: () => current,
    subscribe,
    getEntitlements: () => entitlements,
    subscribeEntitlements: subscribe,
    startSignIn: vi.fn(async () => {}), cancelSignIn: vi.fn(async () => {}), retry: vi.fn(async () => {}), signOut: vi.fn(async () => {}),
    refresh: vi.fn(async () => {}),
    offers: vi.fn(async () => current.phase === 'signed-in' ? member : plans),
    desk: new OrderDesk({ order: vi.fn(), orders: vi.fn(), checkout: vi.fn() }),
    transactions: vi.fn(),
    ...operations,
  }
  const dictionary = locale === 'zh' ? zh : en
  const t: AccountSectionInjected['t'] = (key, params) =>
    dictionary[key].replace(/\{(\w+)\}/g, (match, name: string) => params?.[name] ?? match)
  const rendered = render(<AccountSection actions={actions} t={t} locale={() => locale} />)
  return {
    actions,
    rendered,
    updateAccount: (next: AccountSnapshot) => { act(() => { current = next; notify() }) },
    updateView: (next: EntitlementView) => { act(() => { entitlements = next; notify() }) },
  }
}

/** Visible copy, one line per block element, so snapshots read like the page. */
function visibleCopy(root: HTMLElement): string[] {
  return [...root.querySelectorAll('h1, h2, h3, p, dl > div, li, button, [class*="planRow"]')]
    .filter(element => element.closest('[hidden]') === null && element.querySelector('p') === null)
    .map(element => {
      const parts = element.children.length === 0 ? [element] : [...element.childNodes]
      return parts.map(part => part.textContent?.trim() ?? '').filter(Boolean).join(' | ')
    })
}

async function settled(offers: AccountSectionInjected['actions']['offers']): Promise<void> {
  await act(async () => { await vi.mocked(offers).mock.results.at(-1)?.value })
}

describe.each([['en', en], ['zh', zh]] as const)('account page snapshots in %s', (locale, copy) => {
  it('shares localized credit and availability snapshots without using cached credit for admission', () => {
    const t: AccountSectionInjected['t'] = (key, params) =>
      copy[key].replace(/\{(\w+)\}/g, (match, name: string) => params?.[name] ?? match)
    const read = (view: EntitlementView, account = signedIn) => cloudStatus(account, view, 1, locale, t)
    const available = (amount: string) => ({ ...valid, balance: { ...valid.balance!, available: amount } })
    expect([
      read(valid, signedOut), read(valid, { ...signedOut, phase: 'loading' }),
      read(emptyEntitlements), read(available('0')), read(available('999999999999999999')),
      read({ ...valid, state: 'grace', offline: true }), read({ ...valid, state: 'expired', offline: true }),
    ]).toMatchSnapshot()
  })

  it('loading', () => {
    const test = setup({ account: { ...signedOut, phase: 'loading' }, locale })
    expect(visibleCopy(test.rendered.container)).toMatchSnapshot()
    expect(test.actions.offers).not.toHaveBeenCalled()
  })

  it('build without a cloud environment', () => {
    const test = setup({ account: { ...signedOut, phase: 'not-connected' }, locale })
    expect(visibleCopy(test.rendered.container)).toMatchSnapshot()
    expect(screen.queryByRole('button')).toBeNull()
    expect(test.actions.offers).not.toHaveBeenCalled()
  })

  it('hides sign-in on an unconfigured server and explains device authorization and storage recovery', async () => {
    const test = setup({ account: { ...signedOut, phase: 'not-connected', web: true }, locale })
    expect(screen.getByText(copy.webUnavailable)).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    test.updateAccount({ ...signedOut, web: true, phase: 'authorizing',
      login: { id: 'web', userCode: 'ABCD-EFGH', verifyUrl: 'https://cloud.example/auth/device', expiresAt: Date.now() + 60_000 } })
    expect(screen.getByText(copy.webCode)).toBeTruthy()
    test.updateAccount({ ...signedOut, web: true, phase: 'error', error: 'keychain' })
    await settled(test.actions.offers)
    expect(screen.getByText(copy.webStorage)).toBeTruthy()
    for (const error of ['denied', 'revoke'] as const) {
      test.updateAccount({ ...signedOut, web: true, error })
      expect(screen.getByText(copy[error])).toBeTruthy()
    }
  })

  it('copies only the displayed code and clears feedback when a new login replaces it', async () => {
    const writeText = vi.fn(async (_text: string) => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const login = { id: 'one', userCode: 'ABCD-EFGH', verifyUrl: 'https://cloud.example/auth/device', expiresAt: Date.now() + 600_000 }
    const account: AccountSnapshot = { ...signedOut, web: true, phase: 'authorizing', login }
    const test = setup({ account, locale })
    expect(screen.getByText(copy.codeValidity)).toBeTruthy()
    const verify = screen.getByRole('link', { name: copy.verify })
    expect(verify.getAttribute('href')).toBe(login.verifyUrl)
    expect(verify.getAttribute('rel')).toBe('noreferrer')
    fireEvent.click(screen.getByRole('button', { name: copy.copy }))
    await screen.findByText(copy.copied)
    expect(writeText).toHaveBeenCalledWith(login.userCode)
    test.updateAccount({ ...account, login: { ...login, id: 'two', userCode: 'JKLM-NPQR' } })
    expect(screen.queryByText(copy.copied)).toBeNull()
    writeText.mockRejectedValueOnce(new Error('Denied'))
    fireEvent.click(screen.getByRole('button', { name: copy.copy }))
    await screen.findByText(copy.copyManually)
    expect(screen.getByText('JKLM-NPQR')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: copy.cancel }))
    expect(test.actions.cancelSignIn).toHaveBeenCalledWith('two')
  })

  it('signed out with public prices', async () => {
    const test = setup({ locale })
    await settled(test.actions.offers)
    fireEvent.click(screen.getByRole('button', { name: copy.showPlans }))
    expect(visibleCopy(test.rendered.container)).toMatchSnapshot()
  })

  it('member with quota, add-on and sync time', async () => {
    const test = setup({ account: signedIn, view: valid, locale })
    await settled(test.actions.offers)
    expect(visibleCopy(test.rendered.container)).toMatchSnapshot()
  })

  it('real zero balance and capacity', async () => {
    const zero: EntitlementView = {
      ...valid, plan: 'free', quotas: { monthlyCredits: '0', concurrency: 0, spaceQuotaBytes: '0' },
      balance: { total: '0', held: '0', available: '0', usedThisMonth: '0', asOf: synced },
    }
    const test = setup({ account: signedIn, view: zero, locale, operations: { offers: vi.fn(async () => plans) } })
    await settled(test.actions.offers)
    expect(visibleCopy(test.rendered.container)).toMatchSnapshot()
  })

  it('grace period after a failed refresh', async () => {
    const test = setup({
      account: signedIn, locale,
      view: { ...valid, state: 'grace', balanceStale: true, error: 'HUA_ACCOUNT_UNAVAILABLE' },
    })
    await settled(test.actions.offers)
    expect(visibleCopy(test.rendered.container)).toMatchSnapshot()
  })

  it('expired grace period', async () => {
    const test = setup({ account: signedIn, view: { ...valid, state: 'expired' }, locale })
    await settled(test.actions.offers)
    expect(visibleCopy(test.rendered.container)).toMatchSnapshot()
  })

  it('offline start with cached data', () => {
    const test = setup({
      account: { ...signedOut, phase: 'offline', error: 'network' }, locale,
      view: { ...valid, offline: true, balanceStale: true },
    })
    fireEvent.click(screen.getByRole('button', { name: copy.showPlans }))
    expect(visibleCopy(test.rendered.container)).toMatchSnapshot()
    expect(test.actions.offers).not.toHaveBeenCalled()
  })
})

it('starts a browser authorization from the signed-out account page', () => {
  const test = setup()
  fireEvent.click(screen.getByRole('button', { name: en.signIn }))
  expect(test.actions.startSignIn).toHaveBeenCalledOnce()
})

it('shows the browser code and cancels the matching authorization', () => {
  const cancel = vi.fn(async () => {})
  setup({
    account: { ...signedOut, phase: 'authorizing', login: { id: 'attempt-1', userCode: 'ABCD-EFGH', verifyUrl: 'https://cloud.example/auth?user_code=ABCD-EFGH', expiresAt: Date.now() + 60_000 } },
    operations: { cancelSignIn: cancel },
  })
  expect(screen.getByText('ABCD-EFGH')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: en.cancel }))
  expect(cancel).toHaveBeenCalledWith('attempt-1')
})

it('refreshes entitlement and prices, and signs out', async () => {
  const test = setup({ account: signedIn, view: valid })
  await settled(test.actions.offers)
  fireEvent.click(screen.getByRole('button', { name: en.refresh }))
  await waitFor(() => { expect(test.actions.offers).toHaveBeenCalledTimes(2) })
  expect(test.actions.refresh).toHaveBeenCalledOnce()
  await waitFor(() => { expect(screen.getByRole('button', { name: en.signOut })).toHaveProperty('disabled', false) })
  fireEvent.click(screen.getByRole('button', { name: en.signOut }))
  expect(test.actions.signOut).toHaveBeenCalledOnce()
  test.updateView({ ...valid, refreshing: true })
  expect(screen.getByRole('button', { name: en.refreshing })).toHaveProperty('disabled', true)
})

it('reports a refresh that the Host could not perform', async () => {
  const test = setup({ account: signedIn, view: valid, operations: { refresh: vi.fn(async () => { throw new Error('down') }) } })
  await settled(test.actions.offers)
  fireEvent.click(screen.getByRole('button', { name: en.refresh }))
  await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(en.networkError) })
})

it('never shows the previous account membership after switching accounts', async () => {
  const pending = Promise.withResolvers<MembershipAndPlans>()
  const offers = vi.fn<AccountSectionInjected['actions']['offers']>()
    .mockResolvedValueOnce(member).mockReturnValue(pending.promise)
  const test = setup({ account: signedIn, view: valid, operations: { offers } })
  await waitFor(() => { expect(screen.getByText(/^Ends /u)).toBeTruthy() })
  test.updateAccount({ ...signedIn, accountId: 'account-2', user: { id: 'user-2', displayName: 'Other' } })
  expect(screen.queryByText(/^Ends /u)).toBeNull()
  expect(offers).toHaveBeenCalledTimes(2)
})

it('offers a retry when prices cannot be loaded', async () => {
  const offers = vi.fn<AccountSectionInjected['actions']['offers']>()
    .mockRejectedValueOnce(new Error('down')).mockResolvedValue({ ...plans, items: [] })
  setup({ operations: { offers } })
  fireEvent.click(screen.getByRole('button', { name: en.showPlans }))
  await waitFor(() => { expect(screen.getByText(en.plansFailed)).toBeTruthy() })
  fireEvent.click(screen.getByRole('button', { name: en.retry }))
  await waitFor(() => { expect(screen.getByText(en.noPlans)).toBeTruthy() })
})

it('signs in instead of ordering when a signed-out user picks a plan', async () => {
  const test = setup()
  fireEvent.click(screen.getByRole('button', { name: en.showPlans }))
  await waitFor(() => { expect(screen.getAllByText(en.buy)).toHaveLength(4) })
  expect(screen.queryByRole('button', { name: en.showOrders })).toBeNull()
  fireEvent.click(screen.getAllByText(en.buy)[0]!)
  expect(test.actions.startSignIn).toHaveBeenCalledOnce()
})

it('reads the membership period again when the Host accepts a new entitlement token', async () => {
  const test = setup({ account: signedIn, view: valid })
  await settled(test.actions.offers)
  test.updateView({ ...valid, balance: { ...valid.balance!, available: '1' } })
  expect(test.actions.offers).toHaveBeenCalledOnce()
  test.updateView({ ...valid, expiresAt: valid.expiresAt! + 1_000 })
  expect(test.actions.offers).toHaveBeenCalledTimes(2)
})

it('keeps unknown values apart from zero while the first read is pending', () => {
  const test = setup({ account: signedIn, view: { ...emptyEntitlements, refreshing: true } })
  expect(screen.getAllByText(en.loadingValue).length).toBeGreaterThan(0)
  test.updateView(emptyEntitlements)
  expect(screen.getAllByText(en.pending).length).toBeGreaterThan(0)
  expect(screen.queryByText('0')).toBeNull()
})

it('shows catalog sync failures for cached and built-in content and clears the alert after recovery', () => {
  const test = setup({
    account: signedIn,
    locale: 'zh',
    view: { ...valid, catalogStatus: { error: 'HUA_CATALOG_INVALID', hasCachedContent: true } },
  })
  expect(screen.getByRole('alert').textContent).toBe(zh.catalogInvalidCached)

  test.updateView({ ...valid, catalogStatus: { error: 'HUA_CATALOG_UNAVAILABLE', hasCachedContent: false } })
  expect(screen.getByRole('alert').textContent).toBe(zh.catalogUnavailableBuiltin)

  test.updateView({ ...valid, catalogStatus: { error: 'HUA_CATALOG_CACHE_UNAVAILABLE', hasCachedContent: true } })
  expect(screen.getByRole('alert').textContent).toBe(zh.catalogCacheUnavailableCached)

  test.updateAccount(signedOut)
  test.updateView({ ...emptyEntitlements, catalogStatus: { error: 'HUA_CATALOG_INVALID', hasCachedContent: false } })
  expect(screen.getByRole('alert').textContent).toBe(zh.catalogInvalidBuiltin)

  test.updateView(emptyEntitlements)
  expect(screen.queryByRole('alert')).toBeNull()
})
