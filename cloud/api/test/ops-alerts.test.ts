import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import {
  AlertDeliveryError,
  createAlertChannel,
  createOperatorAlerts,
  LogAlertChannel,
  WebhookAlertChannel,
  type OperatorAlert,
} from '../src/ops/alerts.ts'
import { FakeAlertChannel } from './fake-alerts.ts'

const fixedClock = () => new Date('2026-12-25T00:30:00.000Z')

it('delivers operator alerts to a fake channel with stable deduplication keys and contains recurring transport errors', async () => {
  const fake = new FakeAlertChannel()
  const alerts = createOperatorAlerts(fake, fixedClock)
  const [paymentId, accountId, periodId, holdId, callId, eventId, runId] = [
    uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7(),
  ]

  await alerts.payment(paymentId, 'HUA_PAYMENT_MISMATCH')
  await alerts.payment(paymentId, 'HUA_PAYMENT_UNAVAILABLE')
  await alerts.growth({ accountId, periodId }, 'HUA_API_INTERNAL')
  await alerts.growth({ accountId }, 'HUA_API_INTERNAL')
  await alerts.hold({ holdId, accountId, ref: { kind: 'media', id: callId } }, 'unverified')
  await alerts.reconciliationFailed('2026-12-24', 'HUA_PAYMENT_UNAVAILABLE', 6)
  await alerts.domainEvent(eventId)
  await alerts.reconciliation({
    runId,
    reportDate: '2026-12-24',
    summary: {
      payments_checked: 2, orders_checked: 2, grants_checked: 1, accounts_checked: 1,
      payment_discrepancies: 1, grant_discrepancies: 0, ledger_discrepancies: 0,
    },
    findings: [{ category: 'payment', code: 'provider_paid_unsettled', trade_no: 'T20261224001', payment_id: paymentId }],
  })

  expect(fake.sent).toHaveLength(8)
  const deduplicated = fake.deduplicated()
  expect(deduplicated.size).toBe(7)
  expect(deduplicated.get('payment:' + paymentId)).toEqual({
    kind: 'payment',
    dedupe_key: 'payment:' + paymentId,
    occurred_at: '2026-12-25T00:30:00.000Z',
    payment_id: paymentId,
    code: 'HUA_PAYMENT_UNAVAILABLE',
  })
  expect(deduplicated.get(`growth:${accountId}:${periodId}`)).toMatchObject({ kind: 'growth', account_id: accountId, period_id: periodId })
  expect(deduplicated.get(`growth:${accountId}`)).toMatchObject({ kind: 'growth', account_id: accountId })
  expect(deduplicated.get('hold:' + holdId)).toMatchObject({ kind: 'hold', hold_id: holdId, call_kind: 'media', call_id: callId, reason: 'unverified' })
  expect(deduplicated.get('domain_event:' + eventId)).toMatchObject({ kind: 'domain_event', event_id: eventId })
  expect(deduplicated.get('reconciliation:' + runId)).toMatchObject({ kind: 'reconciliation', report_date: '2026-12-24' })

  // Contained alerts do not throw when the webhook fails, whereas state-machine alerts propagate for retry.
  fake.failNext(2)
  await expect(alerts.payment(paymentId, 'HUA_PAYMENT_UNAVAILABLE')).resolves.toBeUndefined()
  await expect(alerts.domainEvent(eventId)).rejects.toBeInstanceOf(AlertDeliveryError)
  fake.failNext(1)
  await expect(alerts.reconciliation({
    runId,
    reportDate: '2026-12-24',
    summary: {
      payments_checked: 1, orders_checked: 1, grants_checked: 1, accounts_checked: 1,
      payment_discrepancies: 0, grant_discrepancies: 0, ledger_discrepancies: 1,
    },
    findings: [{ category: 'ledger', code: 'balance_mismatch', account_id: accountId, expected: '100', actual: '80' }],
  })).rejects.toBeInstanceOf(AlertDeliveryError)
})

it('posts JSON payloads with Idempotency-Key and Bearer token over WebhookAlertChannel and scrubs errors', async () => {
  const requests: { url: string; headers: Headers; body: OperatorAlert }[] = []
  const channel = createAlertChannel(
    { kind: 'webhook', url: 'https://alerts.example.test/hooks', bearerToken: 'private-alert-secret' },
    {
      timeoutMs: 5000,
      fetch: async (input, init) => {
        requests.push({
          url: String(input),
          headers: new Headers(init?.headers),
          body: JSON.parse(String(init?.body)) as OperatorAlert,
        })
        return new Response('ok', { status: 202 })
      },
    },
  )

  const paymentId = uuidv7()
  const alert: OperatorAlert = {
    kind: 'payment',
    dedupe_key: 'payment:' + paymentId,
    occurred_at: '2026-12-25T00:30:00.000Z',
    payment_id: paymentId,
    code: 'HUA_PAYMENT_MISMATCH',
  }
  await channel.send(alert)
  expect(requests).toHaveLength(1)
  expect(requests[0]?.url).toBe('https://alerts.example.test/hooks')
  expect(requests[0]?.headers.get('Content-Type')).toBe('application/json')
  expect(requests[0]?.headers.get('Idempotency-Key')).toBe('payment:' + paymentId)
  expect(requests[0]?.headers.get('Authorization')).toBe('Bearer private-alert-secret')
  expect(requests[0]?.body).toEqual(alert)

  const failingStatus = new WebhookAlertChannel({
    url: 'https://alerts.example.test/hooks',
    bearerToken: 'private-alert-secret',
    fetch: async () => new Response('private-upstream-detail', { status: 502 }),
  })
  try {
    await failingStatus.send(alert)
    throw new Error('Expected AlertDeliveryError')
  } catch (error) {
    expect(error).toBeInstanceOf(AlertDeliveryError)
    expect((error as Error).message).not.toContain('private-')
  }

  const failingNetwork = new WebhookAlertChannel({
    url: 'https://alerts.example.test/hooks',
    fetch: async () => {
      throw new Error('connect ECONNREFUSED https://private-host.internal')
    },
  })
  try {
    await failingNetwork.send(alert)
    throw new Error('Expected AlertDeliveryError')
  } catch (error) {
    expect(error).toBeInstanceOf(AlertDeliveryError)
    expect((error as Error).message).not.toContain('private-')
  }

  expect(() => new WebhookAlertChannel({ url: 'https://alerts.example.test/hooks', timeoutMs: 0 })).toThrow(RangeError)
  expect(createAlertChannel({ kind: 'log' })).toBeInstanceOf(LogAlertChannel)
})
