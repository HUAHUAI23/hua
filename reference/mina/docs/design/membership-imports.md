# Bulk membership grants

Administrators open **Growth → Bulk membership grants** at `/admin/membership-import`.
Operators cannot see the entry or call any import endpoint. Every service method also asserts
administrator access. The operation works while the growth switch is off; the switch continues to
control whether membership entitlements are enforced in the member workspace.

## Workbook contract

- Only `.xlsx`, up to 8 MB and 500 nonempty data rows per selected worksheet.
- The first physical row must contain `网站用户注册手机号` and `赠送的月数`, each exactly once.
  Column order is free. Other columns are ignored and are never persisted.
- Phone numbers should be Excel text containing the registered mainland China mobile number,
  such as `13800138000`. `+86` and `86` prefixes are accepted and normalized to `+8613800138000`.
  Numeric cells are accepted when their stored value is a safe integer with all digits intact.
- Months should be numeric integers from 1 to 120. Text containing only the integer is accepted.
  Units (`3个月`), fractions, dates, booleans, and formulas in required cells are rejected.
- The selected worksheet includes hidden and filtered-out rows. Empty rows are ignored; original
  Excel row numbers remain visible. Every occurrence of a duplicated phone is flagged.
- The template at `/membership-import-template.xlsx` contains the required headers and formats the
  phone column as text. It has no example recipient, so uploading it cannot accidentally grant a user.
- ZIP entry counts, expanded size, XML entity declarations, and physical row counts are bounded.
  Password-protected files are refused. Invalid files produce a localized semantic API error.

## Membership behavior (option A)

The chosen tier takes effect immediately. Its finite expiry is calculated by adding the row's
calendar months to the later of execution time and the account's active finite expiry. UTC calendar
arithmetic preserves the time of day and clamps the day to the target month's end. For example,
31 January plus one month ends on 28/29 February. An expired membership starts from execution time.
A permanent membership is skipped. Suspended/deleted/ambiguous accounts and unregistered phones are
skipped; the import never registers users or changes account status.

An administrative period supersedes earlier live periods, just like the existing individual grant.
The finite remaining duration is preserved in the resulting expiry. This is an administrative
assignment, not a purchase, and grants no cash value or payment order.

Preview reads do not persist anything. Execution rechecks account status, phone matching, tier, and
expiry under row locks, so the actual result can differ from the preview if membership changes in
between. The confirmation explains this. Problem rows are excluded from the submitted grant; rows
that become ineligible during execution are retained as skipped results.

## Layering and reliability

- Shared Zod contracts own the workbook bounds, row shapes, issues and batch responses.
- The growth parser owns bounded OOXML extraction using the existing ZIP dependency.
- The service owns administrator authorization, preview rules and the quota cache callback.
- A repository port owns persistence; its Drizzle adapter serializes each chunk on the batch and
  account rows. App composition wires it to the existing quota service.
- Routes own authentication, multipart/body limits and validation.
- Web transport, query/mutation hooks and presentation live in their existing feature directories.
  The screen uses shared UI controls, locale-bound copy, semantic tokens and i18n formatters.

The first screen keeps the title, template action and import controls together without a visible
explanatory subtitle. Required Excel headers stay visible; detailed input rules expand on demand.
File selection reports worksheet-read status. Preview and result tables share a presentation
component with counted filters, issue export and pagination only when needed. Opening a persisted
batch focuses its progress/results and highlights the selected history row; **New grant** returns
to a fresh file selection. These states are verified in both themes, both locales and narrow layouts.

A create request carries a UUID idempotency key and a canonical payload digest. A reused key returns
its existing batch; reusing it for another payload returns `MEMBERSHIP_IMPORT_CONFLICT`. Each chunk
processes at most 50 pending rows in one transaction. All account locks are acquired in a stable
order. Membership periods, account state, item results and counters commit together. A failed
transaction leaves pending rows available for retry. Unique `(batch, row)` and `(batch, account)`
indexes protect duplicate fulfillment. A successful row is never reset to pending.

The page advances chunks sequentially and exposes progress. Closing it stops future requests;
**Continue grants** in the persisted history resumes pending work, including after a reload.
A new key represents a new deliberate grant and is not deduplicated against earlier grant lists.
The current replica's quota refusal cache is cleared after a commit; other replicas follow the
existing bounded refusal cache TTL (at most 30 seconds).

## Storage and performance

Two new tables, `membership_grant_batches` and `membership_grant_batch_items`, retain only the grant
input, administrator, tier snapshot, before/after expiry, semantic outcome and period reference.
No columns on `users`, `accounts` or `membership_periods` change. The original workbook, extra fields
and preview are not stored. Each successful recipient adds one item and one existing membership
period. History lists use the `(created_at, id)` cursor index, return 20 summaries per page, and do
not return item payloads. Details are capped at 500 rows; the UI renders 50 per page.

Phone matching uses the existing unique phone index and one batched lookup, followed by a fresh
lookup after the chunk's account locks. This is an on-demand administration path; it adds no reads,
polls or scans to ordinary member requests. There is no background scheduler or new infrastructure.

The integration suite exercises 500 actual grants in ten chunks on isolated local PostgreSQL,
concurrent same-key creation, repeated execution and competing account extensions. Local timing is
an engineering baseline rather than a production latency guarantee.

## Rollout

Before deploying API code against an existing database, run from `apps/api`:

```sh
bun run db:upgrade:membership-imports
```

The additive, repeatable transaction creates only the two new tables, constraints, foreign keys and
indexes. It uses a five-second lock timeout and does not backfill or rewrite existing rows. Fresh
installations include the same definitions through `db:push`. The feature does not apply the sample
workbook or grant any real memberships during deployment.
