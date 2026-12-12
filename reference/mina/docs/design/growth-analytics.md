# Growth operations workspace

The `/admin/orders` route has three URL-addressable views: overview, orders, and members.
The existing growth switch and tier configuration remain separate settings pages.

## Metrics and consistency

- Amount and paid order count use successful membership purchases by `paidAt`, not creation time.
  Refunded and failed payments do not count. Amounts remain integer CNY minor units.
- New paying members are accounts whose first successful purchase in the selected payment
  environment falls in the date window. Repeat purchases count as orders, not new members.
- Payment success rate is the fraction of closed orders created in the window that succeeded;
  pending orders are excluded. No closed orders means an unavailable rate, not zero percent.
- Membership metrics and tier counts describe current account entitlements at `asOf`, across
  purchase, trial, and administrator grants. Default-tier followers and deleted accounts are excluded.
  Explicit assignments to the default tier still represent memberships. Account suspension does not
  erase membership; it remains visible for support.
- Expiring means a finite expiry after `asOf` and within seven days. Permanent means no expiry.
- Date boundaries are inclusive calendar dates in UTC; SQL uses a half-open interval ending
  the following midnight. Presets include today. Custom windows are limited to 366 days.
- Overview aggregates run in one SQL statement and therefore share a PostgreSQL snapshot.
  Lists are independent bounded reads. Member lists order by account id and use a keyset cursor.
- Payment environment comes from the existing payment-method configuration. Methods can be edited;
  historical environment attribution therefore reflects current configuration until payment-level
  environment snapshots are introduced. No synthetic historic attribution is inferred.
- Revenue is gross successful receipts, not net accounting revenue, MRR, or profit. No refund
  operation or conversion funnel instrumentation is introduced by this read model.

## Architecture

Shared Zod contracts live in the growth contract package. Routes validate and authorize; the
analytics service resolves UTC windows and owns policy; a repository port separates SQL from
service code. The Drizzle read adapter does not invoke gateways or change entitlements.
Browser transport lives in growth/api, query state in growth/hooks, and presentation in components.
Payment synchronization and membership assignments invalidate analytics and member caches.

## UI

Use the existing admin shell without a visible duplicate page title or generic subtitle.
Open directly on the view tabs and filters, as required by `docs/ui-design.md`.
Keep 32px controls, 14px section labels, Inter/CJK system typography, 6px corners,
monochrome Lucide icons, neutral surfaces, ink actions, and chart tokens. Present metrics in
one open strip with 30px medium-weight tabular values and 12px labels. Repeated metric icons
and repeated subtitles are omitted; accounting definitions remain available by keyboard and
hover. The top toolbar combines text view tabs, date presets, payment environment, and one
32px ghost refresh icon with an accessible name and tooltip.

The main trend takes the wider column, with member composition and payment methods in a
quiet side rail at desktop widths. Hairlines separate groups instead of wrapping every
section in a card. Membership bars use neutral ink; the payment series retains the chart
token. Empty trends keep their real date axis, zero baseline, and light grid, with an explicit
message instead of a blank panel. Below desktop width the rail stacks after the plot.
A single chart metric switch avoids dual axes. Preset dates precede the custom calendar.
All copy and formatting use the shared locale-bound messages and formatters. Errors offer retry,
empty datasets remain explicit, and cached refreshes do not remove the table.

## Database rollout

Reuse existing business tables. Additive indexes support paid-time analytics, first-payment
lookups, and membership expiry filters. Run `bun --filter @mina/api db:upgrade:growth-analytics`
against the target deployment before rollout. The idempotent script creates indexes concurrently
and never rewrites business rows. Schema definitions retain matching indexes for fresh installs.

## Verification

- `python3 scripts/test-offline.py apps/api/src/modules/growth apps/api/src/modules/payments packages/i18n/src`
  passes 81 tests against an isolated disposable PostgreSQL instance. Coverage includes authorization,
  validation, UTC boundaries, successful versus refunded receipts, repeat buyers, payment environments,
  current membership counts, literal search, keyset paging, order filters, and repeatable index creation.
- `bunx --no-install playwright test --config playwright.growth-analytics.config.ts` covers 28 browser
  regressions against the production web build with mocked HTTP. It covers analytics and existing
  growth flows, member editing and user-detail handoffs, payment synchronization and cancellation,
  date/environment filters, retry and empty states, both locales, and narrow screens.
- Browser assertions read actual computed font, color, control height, radius, icon size, and stroke
  weight. They also check that the content follows the tabs vertically at full width, the duplicate
  page heading stays visually hidden, and phone layouts do not overflow the viewport. Empty plots
  retain visible date ticks and grid lines; dark-mode checks wait for the actual ink and surface colors.
- Web unit tests pass 672 cases. API, web, UI, and shared-contract type checks pass, as does
  `bun run check:boundaries`. Build output and browser screenshots are available locally under
  `apps/web/dist` and `temp/growth-analytics` respectively.

The isolated database tests do not access deployment data. The preview server is owned by Playwright
and shuts down after the run.
