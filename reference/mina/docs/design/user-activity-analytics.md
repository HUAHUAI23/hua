# User Activity Analytics

The administrator page at `/admin/user-activity` combines range-based usage analytics, a daily visitor list, and active-user details. The page reads existing task, AI, billing, and account records on demand. The only new write is one daily visit row after a browser session has been validated.

## Metric definitions

- Website visitors are distinct, non-deleted users with a `user_activity_visits` row in the selected inclusive UTC date range. This is a verified-session visit, not a login event and not a count of API requests.
- Effective active users are distinct account owners who created an image/video task or made a completed AI call during the selected range. Task status does not affect activity; a login or visit alone does not qualify.
- Visitor-to-use conversion is the intersection of distinct visitors and effective active users over the selected range divided by distinct visitors. The events need not occur on the same day. No visitors yields an unavailable rate.
- New users are non-deleted user accounts grouped by `users.created_at` UTC date.
- The trend chart contains daily effective active users and new users. Either line can be hidden independently. Website visitors remain a summary metric and are not a trend line.
- Daily visitor details list users with a validated session visit on the selected end date, ordered by first visit time. Existing visits are not backfilled.
- Daily activity counts distinct users per UTC calendar day. Image/video task totals count created tasks; successful totals count tasks with `succeeded` status. AI calls count `agent_llm_calls` rows with a non-null, non-pending finish reason.
- Top-ups count successful `billing_top_ups` by `completed_at` and sum actual `payment_amount` in CNY. Membership purchases, refunds, credits, and adjustments are excluded.
- User rows include users with effective activity in the selected range. Activity counts and active days use that range; recent recharge uses the trailing 30 days as of the first page request.

## Visit collection and storage

After `AuthProvider` restores and validates a session, it sends `POST /api/user-activity/visit` asynchronously. A browser local-storage marker suppresses repeat reports for the same user and UTC day; the server's `(user_id, visit_date)` primary key is the authoritative deduplicator across devices. The write stores the first visit timestamp. No heartbeat or ordinary API request writes visit data, and a failed report does not block product use.

`user_activity_visits` stores one row per user per UTC day. The date-first index supports daily administrator lists; the primary key supports idempotency and user/date lookups. The table is created by the idempotent `bun --filter @mina/api db:upgrade:user-activity` command. It is append-only except account deletion cascade. Retention can be introduced later if the daily ledger's growth warrants it.

## Query protection

Overview, active-user, and daily visitor reads are administrator-only. Range queries are bounded to 90 inclusive days, page size is at most 50, and analytics SQL has a four-second statement timeout. Per-admin analytics requests are rate-limited in process and identical reads are cached/coalesced for 30 seconds. The browser cache uses the same staleness interval and does not poll or refetch on focus.

The active-user table accepts only the six contract-defined sort fields. Keyset cursors include sort, direction, value, user ID, and the first-page `asOf` timestamp; ties are resolved by user ID. Date, search, and sort changes produce a new query and reset pagination. Search values remain bound query parameters.

The existing `users_active_created_idx`, `agent_llm_calls_started_account_idx`, and `billing_top_ups_completed_account_idx` support date and usage scans. If production measurements show sustained slow queries, introduce a rebuildable daily aggregate in a later phase while keeping business ledgers as the source of truth.

## Verification

API unit and PostgreSQL integration tests cover authorization, bounded ranges, visit idempotency, UTC daily aggregation, conversion intersections, task and AI definitions, and keyset sorting. PostgreSQL integration tests require `MINA_POSTGRES_TEST_DATABASE_URL`. Browser tests cover the long page, metrics, independent chart toggles, searchable/paginated lists, sort controls, custom ranges, and a narrow viewport.
