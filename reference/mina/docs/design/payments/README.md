# Payments and Paid Membership

> Date: 2026-10-13
> Status: implemented (Alipay and WeChat Native QR payment; membership plans, trial, access policy)
> Scope: a channel-agnostic payment kernel, Alipay and WeChat Pay Native gateways, and membership plans
> sold through it. Builds on `docs/design/membership-and-referral`.

## Goals

1. **Payments are decoupled from what is bought and from who collects the money.** A payment
   knows an amount, an account and an opaque *subject* (`membership_order:<id>`). A gateway
   knows how to talk to one provider. Adding WeChat Pay, Stripe or bank transfer is a new
   gateway; adding credit top-ups later is a new subject type. Neither touches the other.
2. **Payment methods are configured by administrators** (enable, credentials, environment,
   QR validity), with secrets sealed by the platform keyring like every other key.
3. **Correct under many replicas.** Notifications, the scheduler and the payer's own browser
   may all learn about the same payment at the same instant on different replicas. Exactly one
   of them settles it, and fulfilment commits in the same transaction as the settlement.
4. **Membership is something one buys.** Administrators sell fixed plans of tiers; new accounts
   get a configurable trial; after it, the platform can require a membership for work on the
   account's own keys. Administrators can still put any account on any tier by hand.

## How a face-to-face payment works (Alipay `alipay.trade.precreate`)

```
payer            web                    API (any replica)                  Alipay
  │  choose plan  │                            │                              │
  │──────────────▶│ POST /membership/orders    │                              │
  │               │───────────────────────────▶│ insert order + payment       │
  │               │                            │ (status creating)            │
  │               │                            │── alipay.trade.precreate ───▶│
  │               │                            │◀──────────── qr_code ────────│
  │               │◀──── order, QR, expiry ────│ payment → pending            │
  │◀── QR shown ──│                            │                              │
  │── scan & pay ─────────────────────────────────────────────────────────────▶│
  │               │                            │◀── POST notify (signed) ─────│ (1) push
  │               │                            │ verify, settle + fulfil      │
  │               │ GET order (every 2 s)      │                              │
  │               │───────────────────────────▶│ throttled trade.query ──────▶│ (2) pull
  │               │◀──────── paid ─────────────│                              │
  │               │                            │ scheduler: trade.query /     │ (3) sweep
  │               │                            │ close on expiry ────────────▶│
```

Notifications arrive at one fixed address per provider, `POST /api/payments/notify/:provider`, so
the address can be filled in before a method exists; the method is the one whose keys verify the
signature. Three independent paths reach the same `settle` step, so a payment completes even if one of
them is missing: notifications cannot reach a developer's laptop, a browser tab can be closed,
and a scheduler can be down for a deploy.

## WeChat Pay Native

See [微信支付配置与部署指南](wechat-native.md) for merchant prerequisites, console configuration, and acceptance checks.

WeChat Pay uses Native payment for the same PC QR workflow: `POST /v3/pay/transactions/native`
returns `code_url`, which is shown as a QR code. The merchant signs API v3 requests with the
merchant API certificate private key; successful API responses are verified with the WeChat Pay
public key (or legacy platform certificate). Payment callbacks carry their signature in `Wechatpay-*` headers and encrypt
the `resource` object with the merchant's 32-byte API v3 key (AES-256-GCM). The callback handler
verifies the header signature before decrypting, checks `out_trade_no` and `amount.total`, then uses
the same conditional settlement path as Alipay. Query and close use the merchant-order endpoints
`/v3/pay/transactions/out-trade-no/{out_trade_no}` and `/close`.

The configured WeChat method requires an AppID bound to the merchant number, `mchid`, an HTTPS
notification URL, merchant private key and certificate serial, API v3 key, and the platform
public key with its `PUB_KEY_ID_…` ID (or a platform certificate and serial). Secrets are sealed with the existing platform keyring and are never
returned to the browser. Native payment has no Alipay-style sandbox endpoint in this integration;
use a low-value production test order with a real merchant account.

Facts about Alipay that shape the design:

- The trade **does not exist at Alipay until someone scans the code.** Before that,
  `trade.query` and `trade.close` answer `ACQ.TRADE_NOT_EXIST`. That answer is "waiting",
  not an error.
- `timeout_express` counts from the precreate call, so the code stops being payable when our
  own `expires_at` passes; Alipay closes the trade itself.
- To withdraw a code early (the payer cancels, or opens a new order) the gateway calls
  `trade.close` when the trade exists, and `trade.cancel` when it does not yet exist, which
  makes a later scan fail. `cancel` refunds a trade that was paid in the meantime; the gateway
  reports that as `refunded`, never as closed.
- Notifications are form posts signed with RSA2 over every parameter except `sign` and
  `sign_type`, sorted by name. Alipay retries until it reads the body `success` (8 times over
  25 hours). Synchronous answers are signed over the raw JSON text of the `*_response` node.
- Amounts are yuan strings with two decimals; we store integer fen and convert at the edge.

## Data model

All money is `amount_minor bigint` + `currency` (ISO 4217). Nothing stores a float.

### `payment_methods` — one configured way to collect money

| Column | Notes |
|---|---|
| `provider` | `alipay` and `wechat_pay` (Native) now; `stripe`, `bank_transfer` reserved in the contract. |
| `name` | What payers see, e.g. 支付宝. |
| `enabled`, `position` | Offered at checkout in this order while enabled. |
| `environment` | `production` or `sandbox`; the gateway picks its endpoint from it. |
| `config` | Public settings validated by the gateway's schema (Alipay: app id, seller id, notify URL, QR minutes). |
| `secret` | Sealed JSON (Alipay: app private key, Alipay public key), AAD `payment-method:<id>`. Never returned. |
| `key_preview`, `status`, `last_error_code`, `checked_at` | Result of the last connection test, for the console. |
| `revision` | Optimistic concurrency for saves. |
| `deleted_at` | Soft delete: a payment created through the method must still be queried and closed. |

### `payments` — one attempt to collect one amount through one method (支付单)

| Column | Notes |
|---|---|
| `trade_no` | Our merchant trade number, sent as `out_trade_no`; unique. `P` + UTC timestamp + 12 random digits. |
| `account_id`, `subject_type`, `subject_id` | Who pays, and for what. Payments never read the subject's tables. |
| `method_id`, `provider` | Pinned at creation; a later method edit never moves an open payment. |
| `amount_minor`, `currency`, `description` | What the payer is asked for. |
| `status` | `creating → pending → succeeded`, or `→ closed` / `failed` / `refunded`. See below. |
| `checkout` | How the payer pays, provider-neutral: `{ kind: 'qr', content }` today; a redirect URL or bank instructions later. |
| `provider_trade_id`, `payer`, `paid_amount_minor`, `paid_at` | Facts from the provider at settlement; `payer` is the masked account Alipay returns. |
| `expires_at` | When the code stops being payable. |
| `close_requested_at`, `close_reason`, `closed_at` | A withdrawal the scheduler still has to carry out at the provider, and its outcome. |
| `next_check_at`, `check_count`, `lease_token`, `lease_expires_at`, `synced_at` | Scheduler and on-demand sync bookkeeping (next section). |

Indexes: unique `trade_no`; unique `(provider, provider_trade_id)`; unique
`(subject_type, subject_id)` **where status is open** — one open payment per subject; partial
`next_check_at` where status is open — the scheduler's scan reads only live rows;
`(account_id, created_at, id)` for history.

### `payment_events` — the payment's journal (交易流水)

Append-only: every create, notification, query, close and settlement, with `source`
(`request | notify | sync | scheduler | admin`), the resulting state and a redacted provider
payload. `external_event_id` (Alipay `notify_id`) is unique per provider, so a repeated
notification is recorded once. Support reads one payment's story from here; nothing else
depends on it.

### Membership commerce

| Table | Purpose |
|---|---|
| `membership_plans` | What is on sale: `tier_id`, `duration_days`, `price_minor`, optional `list_price_minor` (strike-through), `enabled`, `position`. Unique per `(tier_id, duration_days)`. |
| `membership_orders` | 充值订单. Snapshots the plan (tier, days, price) so later edits never change an order. `status pending → paid` or `cancelled` / `expired`; `payment_id`, `period_id` once paid. Partial unique: one pending order per account. |
| `membership_periods` | Every entitlement an account was given: `source trial | purchase | admin`, `starts_at`, `ends_at` (null = permanent), `paid_minor`, `carried_minor`, `superseded_at`. The history behind the account's current membership. |
| `accounts.membership_tier_id / membership_expires_at / membership_source` | The current membership, denormalised so the quota statement reads one row. Written only in the same transaction as a period. |

Settings rows: `growth.membership-access` → `{ trial: { enabled, days, tierId }, requireMembership }`.

## Payment state machine

```
           precreate ok              notify / query: paid
creating ───────────────▶ pending ────────────────────────▶ succeeded
   │                        │  ▲
   │ precreate refused      │  │ late payment (query/notify says paid)
   ▼                        ▼  │
 failed               closed ──┘        cancel found it paid ──▶ refunded
                (expired | cancelled | superseded)
```

- Every transition is one conditional `UPDATE … WHERE status IN (…) RETURNING`. Whoever gets
  the row back owns the transition; everyone else reads the result.
- `closed → succeeded` is allowed on purpose: money that reached us is honoured. A payer who
  scanned a second before expiry gets their membership, even though the order had been shown
  as expired.
- `succeeded`, `failed` and `refunded` are terminal.
- A paid amount different from `amount_minor` is never settled; it is journalled as
  `amount_mismatch` and left for an administrator.

## Settlement and fulfilment: one transaction

```
BEGIN
  UPDATE payments SET status='succeeded', … WHERE id=$1 AND status IN ('creating','pending','closed') RETURNING *
  -- no row: someone else settled it; COMMIT and read the result
  INSERT INTO payment_events …
  subject handler (membership): lock the order row, mark it paid,
    supersede/extend periods, insert the new period, update accounts
COMMIT
```

The subject handler runs inside the payment's transaction through a registry
(`PaymentSubjectHandlers`), so the money and the membership it buys commit or roll back
together. No outbox is needed: there is no second system to deliver to. A handler failure
rolls the settlement back; the next notification, sync or scheduler pass retries it.

## Many replicas

| Concern | Mechanism |
|---|---|
| Same payment settled twice | The conditional update above; fulfilment only on the winning row. |
| Two replicas polling one payment | Scheduler claims with `FOR UPDATE SKIP LOCKED` and a lease token; every write of a claim carries the token, a lost lease writes nothing. |
| A browser polling hard, from several tabs and replicas | `sync` takes a 3-second slot with `UPDATE … SET synced_at=now() WHERE synced_at < now()-3s`; only the winner calls the provider. Everyone else reads the row. |
| Duplicate orders from double clicks | One pending order per account (partial unique index). A second checkout for the same plan and method returns the open order while its code has more than a minute left; otherwise it is superseded inside the same transaction. |
| Duplicate notifications | `payment_events (provider, external_event_id)` unique; settlement is idempotent anyway. |
| A crash between precreate and saving the code | The row stays `creating`; after two minutes the scheduler treats it as pending, queries the provider, and withdraws it. |
| Membership arithmetic under concurrency | The fulfilment locks the account row (`FOR UPDATE`) before reading periods, so two payments for one account apply one after the other. |
| Settings | `growth.membership-access` rides on the runtime-tuning refresh like the other growth switches (≤15 s, immediate through the Redis bridge). |
| Payment methods | Read from the database at checkout and on each notification; no cache to invalidate. |

The scheduler phase `advancePayments` runs on every replica; with leases they share the work.
Its schedule per open payment: every 10 s for the first two minutes, every 30 s until ten
minutes, then every 60 s; after `expires_at` it withdraws the code; provider errors back off up
to five minutes. Notifications and the payer's sync usually settle long before the first check.

## Gateways

```ts
interface PaymentGateway {
  provider: PaymentProvider
  configSchema / secretSchema            // validated on save
  create(ctx, trade): Promise<{ checkout }>
  query(ctx, tradeNo): Promise<TradeState>   // waiting | paid | closed
  withdraw(ctx, tradeNo): Promise<'closed' | 'paid' | 'refunded'>
  parseNotification(ctx, body, headers?): Promise<{ tradeNo, eventId, state }>   // verifies the signature
  acknowledge(ok): string
  test(ctx): Promise<void>
}
```

Gateways never touch the database and never decide a transition. They translate one provider's
protocol into `TradeState`. The Alipay gateway signs with `node:crypto` (RSA-SHA256, PKCS#8 or
PKCS#1 private keys, with or without PEM armour) and verifies responses and notifications with
the Alipay public key. No SDK dependency.

## Membership rules

| Situation | Result of a purchase |
|---|---|
| No membership, or an expired one | Starts now, lasts the plan's days. |
| Same tier, active (trial included) | Extends from the current end; a permanent membership of that tier is not for sale to its holder. |
| Different tier, active purchased membership | Switches now. The unused value of the purchased periods (`paid + carried`, pro rata by time) is converted into extra days at the new plan's daily price, rounded down. |
| Different tier, active admin or trial membership | Switches now; nothing is converted (nothing was paid). |
| Admin assigns a tier | Supersedes current periods with an `admin` period; "follow default" clears the membership. |

Access, checked inside the existing quota statements (no extra query on the happy path):

- **Trial**: one per account, ever (`membership_periods_trial_uidx`), on the trial tier (the
  default tier when unset) for `days` days. A new account gets it at registration while growth is
  on. Switching growth on starts one, at that moment, for every existing account without a live
  membership that never had a trial, however long ago it signed up; this runs in the transaction
  that saves the switch (`GrowthSettingsService.onActivate` → `MembershipCommerceService.startTrials`).
  A sign-up racing the switch takes the same advisory lock (shared) and reads the switch as
  committed, so each account is started by exactly one of the two. Switching off and on again
  starts nobody over.
- **Require membership** (on by default): an account without an unexpired membership no longer
  falls back to the default tier. BYOK tasks and model calls answer
  `402 MEMBERSHIP_REQUIRED`. Invitation rewards are spent only on top of a membership.
- Growth off: nothing above applies, and member pages, plans and checkout are hidden, as before.

## Surfaces

- **Admin → 支付方式** (`/admin/payments`): one row per method with an enable switch; a
  configuration dialog with environment, App ID, keys (write-only), and an advanced section for
  the notification URL (prefilled with `<origin>/api/payments/notify/alipay` unless the console is
  on a private host), seller id and QR validity; *Test* signs a real query.
- **Admin → 订单** (`/admin/orders`): cursor-paginated orders with status filter; a detail sheet
  with the payment journal; *Sync now* and *Close order*.
- **Admin → 会员档位**: each tier has a *Plans* section — duration presets (30/90/365 days) or a
  custom number, price, optional list price, on/off.
- **Admin → 试用与准入** (`/admin/membership-access`): trial switch, days with presets, trial
  tier, the require-membership rule with the number of accounts it would affect.
- **Account → 会员** (`/account/membership`): status (trial / member / none) with its end, plans
  grouped by tier with the outcome of buying each, a checkout dialog with the QR code, countdown
  and live status, usage meters, order history.

## Code map

| Concern | Where |
|---|---|
| Contracts | `packages/contracts/src/modules/payments/payment.schemas.ts`; membership commerce in `…/growth/growth.schemas.ts` |
| Gateway interface, registry, errors | `apps/api/src/modules/payments/payment-gateway.ts` |
| WeChat protocol and gateway | `apps/api/src/modules/payments/gateways/wechat/` |
| Alipay protocol and gateway | `apps/api/src/modules/payments/gateways/alipay/` |
| Persistence, claims, conditional transitions | `apps/api/src/modules/payments/payments.repository.ts` |
| Kernel (start, sync, notify, scheduler pass) | `apps/api/src/modules/payments/payments.service.ts` |
| Methods administration | `apps/api/src/modules/payments/payment-methods.service.ts` |
| Plans, orders, fulfilment, trials | `apps/api/src/modules/growth/membership-commerce.service.ts`, `membership-entitlement.ts`, `membership-periods.ts` |
| Membership gate | `apps/api/src/modules/growth/quota.drizzle-repository.ts` (`tierCte`, `grantGate`), `quota.service.ts` (`MEMBERSHIP_REQUIRED`) |
| Web | `apps/web/src/features/payments/`, `apps/web/src/features/growth/components/membership-*.tsx`, `admin-orders-panel.tsx`, `admin-membership-access-panel.tsx`, `tier-plans-editor.tsx` |
| Tests | `payments.integration.test.ts` (PostgreSQL: races, leases, expiry, switching, gate), `alipay-gateway.test.ts`, `membership-entitlement.test.ts`, `tests/growth-ui.spec.ts` |

## Rollout

All schema changes are additive (six new tables, `accounts.membership_source`), so `db:push`
creates them; no data is migrated. The access policy defaults to *3-day trial, then a membership
is required*. Switching growth on still locks nobody out at once: existing accounts start their
trial then, and the confirmation shows how many. With the trial off, the confirmation shows how
many accounts lose their own keys instead.

## Known limits

- Refunds are not offered; `trade.cancel` can refund only a trade that raced a withdrawal.
- One currency (CNY) until a gateway needs another.
- Alipay public-key mode only; certificate mode (`app_cert_sn`) is not implemented.
- A double payment (two old codes both paid) fulfils twice: the payer gets both periods.
  It is visible in the order console; there is no automatic refund.
