// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  MembershipAndPlans, OrderCheckoutView, OrderIntent, OrderPage, OrderQuery, OrderView, TransactionPage, TransactionView, UsageQuery,
} from '@hua/entitlement/types'
import { newOrderId, uuidv7 } from '@hua/ids'
import { Billing } from '../src/client/billing.tsx'
import { accountFormat } from '../src/client/format.ts'
import type { AccountTranslate } from '../src/client/labels.ts'
import { en, zh } from '../src/client/locales.ts'
import { OrderDesk } from '../src/client/orders.ts'

const now = Date.parse('2026-12-25T08:30:00Z')
const scrollIntoView = vi.fn()
Element.prototype.scrollIntoView = scrollIntoView // jsdom 不实现滚动
beforeEach(() => { scrollIntoView.mockClear(); vi.stubEnv('TZ', 'UTC'); vi.useFakeTimers({ now, toFake: ['Date'] }) })
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.useRealTimers() })

const offers: MembershipAndPlans = {
  membership: null, currentTier: 'pro', renewableProductIds: ['pro-monthly'], nextCursor: null,
  items: [
    {
      kind: 'membership', productId: 'pro-monthly', version: '1', priceMinor: '3900', currency: 'CNY', methodIds: ['alipay', 'wechat'],
      periodMonths: 1, tier: 'pro', features: [], quotas: { monthlyCredits: '100000', concurrency: 4, spaceQuotaBytes: '107374182400' },
    },
    { kind: 'credit_top_up', productId: 'credits', version: '2', priceMinor: '1000', currency: 'CNY', methodIds: ['wechat'], credits: '50000' },
  ],
}

function order(overrides: Partial<OrderView> = {}): OrderView {
  return {
    orderId: newOrderId(), productId: 'pro-monthly', productVersion: '1', methodId: 'alipay', amountMinor: '3900', currency: 'CNY',
    status: 'pending', paymentStatus: 'unpaid', grantStatus: 'pending', expiresAt: now + 900_000,
    checkoutAvailable: true, checkoutExpiresAt: now + 900_000, ...overrides,
  }
}

const failure = (code: string): Error => Object.assign(new Error(code), { code })

/** 服务端只保存订单，变化由测试经 `desk.merge` 推送，与 Host 的订单流相同。 */
function server(initial: readonly OrderView[] = []) {
  const orders = new Map(initial.map(item => [item.orderId, item]))
  const keys = new Map<string, OrderView['orderId']>()
  const intents: OrderIntent[] = []
  const state = { qrReady: true }
  const commands = {
    order: vi.fn(async (intent: OrderIntent): Promise<OrderView> => {
      intents.push(intent)
      const known = keys.get(intent.idempotencyKey)
      if (known) return orders.get(known)!
      const next = intent.kind === 'create'
        ? order({ productId: intent.productId, productVersion: intent.productVersion, methodId: intent.methodId, amountMinor: intent.expectedAmountMinor })
        : { ...orders.get(intent.orderId)!, status: 'cancel_requested' as const, checkoutAvailable: false }
      orders.set(next.orderId, next)
      keys.set(intent.idempotencyKey, next.orderId)
      return next
    }),
    orders: vi.fn(async (query: OrderQuery): Promise<OrderPage> => ({
      items: [...orders.values()].filter(item => query.status === undefined || item.status === query.status), nextCursor: null,
    })),
    checkout: vi.fn(async (id: OrderView['orderId']): Promise<OrderCheckoutView> => {
      const current = orders.get(id)!
      return { order: current, qr: state.qrReady && current.status === 'pending' ? { size: 21, path: 'M0 0h1v1h-1z', expiresAt: current.expiresAt } : null }
    }),
  }
  return { orders, intents, state, commands, desk: new OrderDesk(commands) }
}

function show(desk: OrderDesk, options: {
  locale?: 'en' | 'zh'; offline?: boolean; transactions?: (query: UsageQuery) => Promise<TransactionPage>
} = {}) {
  const { locale = 'en', offline = false, transactions = vi.fn(async () => ({ items: [], nextCursor: null })) } = options
  const dictionary = locale === 'zh' ? zh : en
  const t: AccountTranslate = (key, params) => dictionary[key].replace(/\{(\w+)\}/g, (match, name: string) => params?.[name] ?? match)
  return render(<Billing signedIn={!offline} offline={offline} offers={{ data: offers }} onReloadOffers={vi.fn()} onSignIn={vi.fn()}
    desk={desk} transactions={transactions} format={accountFormat(locale)} t={t} />)
}

const click = (name: string): void => { fireEvent.click(screen.getByRole('button', { name })) }
const lines = (root: HTMLElement): string => root.textContent?.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>') ?? ''

describe('buying a plan', () => {
  it.each([['alipay', en.methodAlipay], ['wechat', en.methodWechat]] as const)('pays with %s by scanning in the app', async (method, label) => {
    const cloud = server()
    show(cloud.desk)
    click(en.showPlans)
    click('Renew Pro · Monthly')
    fireEvent.click(screen.getByRole('radio', { name: label }))
    click(en.placeOrder)
    expect(await screen.findByRole('img', { name: `${label} payment code` })).toBeTruthy()
    expect(cloud.intents).toMatchObject([{ kind: 'create', productId: 'pro-monthly', methodId: method, expectedAmountMinor: '3900' }])
    // 打开价格、选择商品、显示付款码各滚动一次。
    expect(scrollIntoView).toHaveBeenCalledTimes(3)

    const [placed] = cloud.orders.values()
    act(() => { cloud.desk.merge([{ ...placed!, status: 'paid', paymentStatus: 'paid' }]) })
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText(en.grantConfirming)).toBeTruthy()
    act(() => { cloud.desk.merge([{ ...placed!, status: 'paid', paymentStatus: 'paid', grantStatus: 'granted' }]) })
    expect(screen.getByText(en.orderGranted)).toBeTruthy()
    click(en.done)
    expect(screen.getByRole('button', { name: 'Renew Pro · Monthly' })).toBeTruthy()
  })

  it('keeps the code hidden when a pending page arrives during cancellation', async () => {
    const cloud = server()
    show(cloud.desk)
    click(en.showPlans)
    click('Renew Pro · Monthly')
    click(en.placeOrder)
    await screen.findByRole('img')
    const pending = [...cloud.orders.values()]
    const held = Promise.withResolvers<OrderPage>()
    cloud.commands.orders.mockReturnValueOnce(held.promise)
    const listing = cloud.desk.list({})
    click(en.cancelOrder)
    expect(await screen.findByText(en.orderConfirming)).toBeTruthy()
    await act(async () => {
      held.resolve({ items: pending, nextCursor: null })
      await listing
    })
    expect(screen.getByText(en.cancelConfirming)).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.queryByRole('button', { name: en.cancelOrder })).toBeNull()
    const [cancelled] = cloud.orders.values()
    act(() => { cloud.desk.merge([{ ...cancelled!, status: 'cancelled', paymentStatus: 'closed' }]) })
    expect(screen.getByText(en.orderCancelled)).toBeTruthy()
  })

  it('explains a rejected order and retries an unanswered one with the original key', async () => {
    const cloud = server()
    cloud.commands.order.mockRejectedValueOnce(failure('HUA_ORDER_PENDING')).mockRejectedValueOnce(failure('HUA_ACCOUNT_UNAVAILABLE'))
    show(cloud.desk)
    click(en.showPlans)
    click('Renew Pro · Monthly')
    click(en.placeOrder)
    expect(await screen.findByText(en.orderPending)).toBeTruthy()
    click(en.placeOrder)
    expect(await screen.findByText(en.requestUnanswered)).toBeTruthy()
    click(en.placeOrder)
    await screen.findByRole('img')
    expect(new Set(cloud.commands.order.mock.calls.map(([intent]) => intent.idempotencyKey)).size).toBe(1)
  })

  it('offers to get the code again when none is ready', async () => {
    const cloud = server()
    cloud.state.qrReady = false
    show(cloud.desk)
    click(en.showPlans)
    click('Renew Pro · Monthly')
    click(en.placeOrder)
    expect(await screen.findByText(en.qrUnavailable)).toBeTruthy()
    // 打开时已用原意图自动重发过一次。
    expect(cloud.intents).toHaveLength(2)
    expect(cloud.intents[1]).toEqual(cloud.intents[0])
    cloud.state.qrReady = true
    click(en.qrReload)
    expect(await screen.findByRole('img')).toBeTruthy()
    expect(cloud.orders.size).toBe(1)
  })
})

describe.each([['en', en], ['zh', zh]] as const)('billing lists in %s', (locale, copy) => {
  it('orders in every state, including ones this version does not recognize', async () => {
    const cloud = server([
      order(),
      order({
        productId: 'credits', product: { kind: 'credit_top_up', credits: '30000' }, methodId: 'wechat', amountMinor: '1000',
        status: 'cancel_requested', checkoutAvailable: false,
      }),
      order({ status: 'paid', paymentStatus: 'paid' }),
      order({ status: 'paid', paymentStatus: 'paid', grantStatus: 'granted' }),
      order({ status: 'paid', paymentStatus: 'paid', grantStatus: 'failed' }),
      order({ status: 'cancelled', paymentStatus: 'closed' }),
      order({ status: 'closed', paymentStatus: 'closed' }),
      order({ productId: 'retired-plan', product: { kind: 'unknown' }, methodId: 'unknown' }),
      order({ status: 'unknown' }),
      order({ productId: 'space-old', product: { kind: 'space_addon', spaceQuotaBytes: '214748364800', periodMonths: 3 } }),
      order({ productId: 'missing-snapshot' }),
    ])
    show(cloud.desk, { locale })
    click(copy.showOrders)
    await waitFor(() => { expect(screen.getAllByRole('listitem')).toHaveLength(11) })
    const rendered = screen.getAllByRole('listitem').map(lines)
    expect(rendered).toMatchSnapshot()
    expect(rendered[7]).not.toContain('retired-plan')
    expect(rendered[7]).toContain(copy.unknownProduct)
    // 只有认识的支付方式能继续支付，不认识的仍能取消。
    expect(screen.getAllByText(copy.continuePayment)).toHaveLength(3)
    expect(screen.getAllByText(copy.cancelOrder)).toHaveLength(4)
  })

  it('credit history', async () => {
    const entry: TransactionView = {
      transactionId: uuidv7(), occurredAt: now, type: 'settle', refId: uuidv7(), model: 'image/large',
      usage: [{ metric: 'images', quantity: '2' }], delta: '-9007199254740993', balanceAfter: '0',
    }
    const transactions = vi.fn(async (query: UsageQuery): Promise<TransactionPage> => query.cursor === undefined
      ? { items: [entry], nextCursor: 'next' }
      : { items: [{ transactionId: uuidv7(), occurredAt: now, type: 'grant', refId: uuidv7(), usage: [], delta: '50000', balanceAfter: '50000' }], nextCursor: null })
    show(server().desk, { locale, transactions })
    click(copy.showTransactions)
    fireEvent.click(await screen.findByRole('button', { name: copy.loadMore }))
    await waitFor(() => { expect(screen.getAllByRole('listitem')).toHaveLength(2) })
    expect(screen.getAllByRole('listitem').map(lines)).toMatchSnapshot()
  })

  it('shows only the offending credit history entry as unknown type', async () => {
    const transactions = vi.fn(async (): Promise<TransactionPage> => ({
      items: [
        { transactionId: uuidv7(), occurredAt: now, type: 'grant', refId: uuidv7(), usage: [], delta: '100', balanceAfter: '100' },
        { transactionId: uuidv7(), occurredAt: now, type: 'unknown', refId: uuidv7(), usage: [], delta: '50', balanceAfter: '150' },
        { transactionId: uuidv7(), occurredAt: now, type: 'settle', refId: uuidv7(), usage: [], delta: '-20', balanceAfter: '130' },
      ],
      nextCursor: null,
    }))
    show(server().desk, { locale, transactions })
    click(copy.showTransactions)
    await waitFor(() => { expect(screen.getAllByRole('listitem')).toHaveLength(3) })
    expect(screen.getAllByRole('listitem').map(row => within(row).getByText(/^(Added|Used|Unknown type|入账|扣费|未知类型)$/).textContent)).toEqual([
      copy.typeGrant, copy.typeUnknown, copy.typeSettle,
    ])
  })
})

it.each([
  ['1', { kind: 'credit_top_up' as const, credits: '30000' }, '30,000 credits'],
  ['2', { kind: 'credit_top_up' as const, credits: '50000' }, '50,000 credits'],
  ['1', { kind: 'unknown' as const }, 'Order item'],
] as const)('uses the order product snapshot (v%s) in the list and at checkout', async (productVersion, product, title) => {
  const cloud = server([order({ productId: 'credits', productVersion, product, methodId: 'wechat', amountMinor: '1000' })])
  show(cloud.desk)
  click(en.showOrders)
  const row = await screen.findByRole('listitem')
  expect(within(row).getByText(title)).toBeTruthy()
  expect(within(row).queryByText(/credits · Version/)).toBeNull()
  click(`Pay for ${title}`)
  expect(await screen.findByRole('img', { name: 'WeChat Pay payment code' })).toBeTruthy()
  expect(screen.getByText(title)).toBeTruthy()
  if (productVersion === '1') expect(screen.queryByText(/50,000/)).toBeNull()
})

it('cancels unpaid orders from the list and filters by status', async () => {
  const cloud = server([order(), order({ status: 'closed', paymentStatus: 'closed' })])
  show(cloud.desk)
  click(en.showOrders)
  fireEvent.click(await screen.findByRole('button', { name: en.cancelOrder }))
  expect(await screen.findByText(en.cancelConfirming)).toBeTruthy()

  fireEvent.change(screen.getByRole('combobox', { name: en.filterStatus }), { target: { value: 'closed' } })
  await waitFor(() => { expect(screen.getAllByRole('listitem')).toHaveLength(1) })
  expect(cloud.commands.orders).toHaveBeenLastCalledWith({ limit: 20, status: 'closed' })
})

it('filters credit history by time, type and model, and retries a failed page', async () => {
  const transactions = vi.fn<(query: UsageQuery) => Promise<TransactionPage>>().mockRejectedValueOnce(failure('HUA_API_INTERNAL'))
    .mockResolvedValue({ items: [], nextCursor: null })
  show(server().desk, { transactions })
  click(en.showTransactions)
  expect(await screen.findByText(en.requestFailed)).toBeTruthy()
  click(en.retry)
  expect(await screen.findByText(en.noTransactions)).toBeTruthy()
  fireEvent.change(screen.getByRole('combobox', { name: en.filterTime }), { target: { value: '7' } })
  fireEvent.change(screen.getByRole('combobox', { name: en.filterType }), { target: { value: 'settle' } })
  fireEvent.change(screen.getByRole('searchbox', { name: en.filterModel }), { target: { value: ' image/large ' } })
  click(en.applyFilter)
  await waitFor(() => {
    expect(transactions).toHaveBeenLastCalledWith({ from: now - 7 * 86_400_000, type: 'settle', model: 'image/large', limit: 20 })
  })
})

it('reads nothing while offline', () => {
  const cloud = server()
  const { container } = show(cloud.desk, { offline: true })
  click(en.showOrders)
  expect(within(container).getByText(en.billingOffline)).toBeTruthy()
  expect(cloud.commands.orders).not.toHaveBeenCalled()
})

describe('OrderDesk', () => {
  const [plan] = offers.items

  it('sends one request for repeated clicks and a new key for the next purchase', async () => {
    const cloud = server()
    const [first, second] = await Promise.all([cloud.desk.buy(plan!, 'alipay'), cloud.desk.buy(plan!, 'alipay')])
    expect(second).toBe(first)
    expect(cloud.intents).toHaveLength(1)
    await cloud.desk.buy(plan!, 'alipay')
    expect(cloud.orders.size).toBe(2)
  })

  it('never moves a finished order back', () => {
    const { desk } = server()
    const pending = order()
    desk.merge([{ ...pending, status: 'paid', paymentStatus: 'paid', grantStatus: 'granted' }])
    desk.merge([pending])
    expect(desk.getSnapshot().get(pending.orderId)?.grantStatus).toBe('granted')
  })

  it('drops orders, keys and late replies of the previous account', async () => {
    const cloud = server()
    cloud.desk.setOwner('a')
    const reply = Promise.withResolvers<OrderView>()
    cloud.commands.order.mockReturnValueOnce(reply.promise)
    const late = cloud.desk.buy(plan!, 'alipay')
    cloud.desk.setOwner('b')
    reply.resolve(order())
    await late
    expect(cloud.desk.getSnapshot().size).toBe(0)
    await cloud.desk.buy(plan!, 'alipay')
    const keys = cloud.commands.order.mock.calls.map(([intent]) => intent.idempotencyKey)
    expect(keys[1]).not.toBe(keys[0])
  })
})
