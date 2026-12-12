# Membership Quotas and Invitations

> Date: 2026-10-05
> Status: implemented
> Scope: per-tier limits on work an account runs on its own (BYOK) keys, and invitation links that grant extra allowance

## What it does

- A **membership tier** sets, per rolling window (for example 5 hours), how many image tasks, video tasks and LLM tokens an account may use on its own keys. `null` means unlimited.
- An **invitation** is recorded whenever someone signs up with a valid code, from a link (`/i/<code>`) or typed into the sign-up form. The relationship is recorded whatever the reward policy says; the policy only decides whether it pays. Rewards are **grants**: separate balances that are spent only after the window allowance runs out, soonest-expiring first, and never reset.
- Platform-key work is metered in credits and is never counted here.

Order of spending for every unit: window allowance → reward grants (soonest expiry first) → `429 QUOTA_{IMAGE|VIDEO|TOKEN}_EXHAUSTED`.

## Paid membership and trials

Since 2026-10-13 tiers can be sold, new accounts can start on a trial, and the platform can require a membership once the trial ends. Payment, plans, orders and the purchase rules are in `docs/design/payments`. What changes here:

- An account's tier now carries a source (`accounts.membership_source`: `trial | purchase | admin`) and a history (`membership_periods`). Administrator assignment writes an `admin` period and supersedes the current ones.
- `growth.membership-access` → `{ trial: { enabled, days, tierId }, requireMembership }` (default: 3-day trial on the default tier, then a membership is required). One trial per account: at sign-up while growth is on, or, for accounts that predate it, from the moment growth is switched on.
- With `requireMembership`, an account without an unexpired tier of its own does **not** fall back to the default tier: the consuming statement finds no tier, grants are not spent, and the refusal is `402 MEMBERSHIP_REQUIRED` instead of a quota code. The extra cost is one statement on the refusal path only.
- The account page (`/account/membership`, now titled 会员) shows access state, plans, usage, orders and rules; the member's view gains `access` (`member | trial | default | none`) and `requireMembership`.

## Master switch

`growth.enabled` (admin → 增长 → 营销开关) gates everything above and is **off by default**. While off the product runs the code it ran before growth existed:

| Path | With growth off |
|---|---|
| Task creation | `quota.enabled()` is false, so `consumeTask` is never called; no `quota_charge` is written. |
| BYOK LLM calls | The binding keeps its original admission object; `withTokenQuota` is not installed. Trace writes skip token metering. |
| Registration / phone binding | Invite codes are ignored; no invitation is read or written. The sign-up form hides the code field (`/api/auth/config` → `invitationsEnabled: false`). |
| Admin user table | The original query, without the tier columns. |
| Member pages and endpoints | Hidden in navigation; the endpoints answer 404 and the pages show "not available" without calling them. |
| Background work | No timer and no query of its own: the switches ride on the runtime-tuning refresh's existing statement (`getRuntimeTuningWith`). The default tier is seeded on the first counted use after growth is switched on. |

Turning it on applies within one runtime-tuning refresh (≈15 s), immediately on replicas reached by the Redis bridge. Turning it off keeps tiers, assignments, grants and invitations; they apply again when it is switched back on. Turning it on also settles, once, every pending invitation whose invitee verified a phone while growth was off (the hook that would have settled it did not run). People who sign up while growth is off never get an invitation relationship, so keep it on during any promotion that relies on attribution. The quota-enforcement switch on the tier page remains a finer control inside growth.

## Rules

| Rule | Behaviour |
|---|---|
| Window | Opens on the first counted use after the previous one closed; lasts `window_hours`; every counter resets. |
| Tier resolution | The account's own tier while unexpired, otherwise the default tier. Exactly one default tier always exists (seeded unlimited at startup). |
| Tier edits | Take effect immediately on every replica: limits are read inside the consuming statement. |
| Refunds | A failed or cancelled task gives its unit back to the bucket it came from (window or grant). A window that has since closed is not refunded. |
| Relationship | One per invitee user, ever (unique index): first valid code wins, a later code changes nothing. Only at registration; an existing account cannot be bound afterwards. It belongs to the inviter's account, not the code: rotating the code retires it for new sign-ups and leaves every recorded relationship in place. |
| Codes | 8 Crockford base32 characters (no I, L, O, U). Input forgives case, spaces, dashes and look-alikes (`O`→`0`, `I`/`L`→`1`). Anonymous lookups are limited to 30 per IP per 10 minutes. |
| Rewards | Settled once per invitation, under the inviter's advisory lock. The policy in force at registration is snapshotted onto the invitation: an invitation pending when rewards are switched off still pays when its trigger fires. |
| Rewards off | The invitation policy's `enabled` turns rewards off, not invitations: links and codes keep working and relationships are recorded with `reward_status = none`. |
| Trigger | `phone_verified` (default) or `registration`. SMS sign-up counts as verified; binding a phone later settles a pending invitation. |
| Risk facts | `same_ip` (the invitee signed up from the inviter's registration IP or a session IP in the last 30 days) is checked and stored for every invitation, rewards on or off: a promoter paid per head off-platform is exactly who registers their own alts. |
| Anti-abuse | With *skip shared networks* on, a `same_ip` invitation pays nobody (`rejected` / `same_ip`). A per-inviter lifetime cap stops inviter rewards but still welcomes the invitee (`rewarded` + `inviter_skip_reason = limit_reached`). An inviter banned while the invitation waited is skipped the same way (`inviter_blocked`); a banned inviter's code does not resolve at all. |

## Data model

- `membership_tiers` — limits per window; partial unique index keeps one default.
- `accounts.membership_tier_id` / `membership_expires_at` — nullable override; null follows the default.
- `account_quota_usage` — one row per account: open window and its counters.
- `quota_grants` — reward balances with per-kind granted/remaining and optional expiry.
- `invite_codes` — one code per account, shared by its link; rotating replaces it.
- `invitations` — one per invitee user (unique). Two records in one row:
  - relationship: `inviter_account_id`, `invitee_user_id`, `invitee_account_id`, `channel` (`link | code`), `invite_code` (as used), `same_ip`, `created_at`;
  - reward: `reward_status` (`none | pending | rewarded | rejected`), `reject_reason` (`same_ip`, only with `rejected`: nobody paid), `inviter_skip_reason` (`limit_reached | inviter_blocked`, only with `rewarded`: invitee paid, inviter not), `policy_snapshot`, `settled_at`.

  Amounts live in `quota_grants` (`invitation_id`, `source = invite_inviter | invite_invitee`). For analysis: every row is a relationship; `reward_status` says what it paid; `same_ip` and `channel` slice it. `channel` comes from the sign-up form and is attribution only — nothing pays on it.
- `tasks.quota_charge` — where a BYOK task's unit came from, for the refund.
- Settings rows in `system_settings`: `growth.quota-enforcement`, `growth.invite-policy`.

Shipped with `db:push`; no migration, since development data is disposable.

## Enforcement and performance

Every decision is one conditional statement in PostgreSQL, so replicas never disagree and nothing needs cross-replica coordination. Redis is not required.

| Path | Added cost |
|---|---|
| Platform-key work | none |
| BYOK image/video task | 1 statement (`UPDATE … FROM (SELECT … FOR UPDATE)` with the tier joined in); +1 only when spilling into a grant |
| BYOK LLM call | 1 read before the call (anything left in the window or a reward?) and 1–3 statements after it, charging exactly the tokens it used: window up to its limit, then rewards soonest-expiring first, then the rest past the window's limit |
| Exhausted account retrying | none: a per-replica "out until" mark, at most 30 s or until the window ends |
| Registration | 1–4 statements, only when an invite code is present |

- Checks sit on existing choke points: `TasksService.createTask`, the BYOK admission of both LLM gateways (`withTokenQuota`), and the two trace services that already see every call's usage.
- A call is let in while anything is left and charged once it finishes, however long it ran, so every token is counted and nothing lives only in a replica's memory. A window is exceeded by at most the calls already running when it ran out. (Token leases held in memory were dropped: a call that streamed past the lease's idle return was charged nothing, and its overrun was forgotten — the canary metered 28–92% of real usage on long calls.)
- Any quota-store error **fails open** with a warning: a marketing feature never stops production.
- The usage row for a new account is created with a window that ended at `-infinity`, so every concurrent first use, whatever its own `now()`, opens the real window; ending it at the inserter's `now()` let one unit be counted into the placeholder and lost on reset.

## Surfaces

- Account: `/account/membership` (meters, reset clock, reward balance), `/account/invites` (link and code with their own copy buttons, rules, stats, reward usage, invitation history with how each friend joined). Sharing never depends on the reward policy. Shown when BYOK is enabled.
- Admin: `/admin/membership` (tiers, live one-line preview, enforcement switch), `/admin/invite-policy` (rewards both sides, trigger, validity, cap, same-network rule, sign-up preview; with rewards off only the switch shows), and *Set membership tier* in the user table.
- Sign-up: `/i/:code` stores the code locally (30 days) and opens registration with the code filled in. Without a link, *Have an invitation code?* opens an optional field. A complete code is looked up at once: a valid one names the inviter (and the welcome reward while rewards are on), an unknown or half-typed one holds the submit button until it is fixed or cleared, and a lookup that failed never blocks sign-up.

## Known limits

- Invitee names are masked server-side; there is no admin invitation list or report yet. The columns above are what one would query.
- The inviter never sees `same_ip` on a relationship that was not rejected for it, so it cannot be used to learn how to evade the check.

## 事故记录：2026-10-06 额度时间格式导致任务调度整批失败

**现象**：开启营销后，API 日志每 5 秒出现一次 `Background task scheduler phase failed`（`phase: startQueuedTasks`），报错为 ZodError：`cost.quota.windowStartedAt` 不是合法的 ISO 时间。所有账户的排队任务都无法启动，包括按平台积分计费的任务。

**引入**：`628219e0`（feat(growth)）。三处单独看都合理的代码叠加在一起出了问题：

1. 额度仓库用 `to_json(timestamptz)` 把时段开始时间转成文本，以保留微秒，输出格式为 `2026-10-06T09:23:12.123456+00:00`。
2. 任务契约中 `quota.windowStartedAt` 定义为 `z.string().datetime()`，默认只接受以 `Z` 结尾的写法。
3. `taskFromRow` 按任务契约严格解析，失败即抛错。调度器在同一个认领事务里批量读取任务，一条失败整批回滚；坏任务按创建时间永远排在最前，因此每一轮都失败。

**为什么测试没发现**：配额集成测试只验证了数据库层的扣减与退款，没有把产出的记录再按任务契约解析；任务相关测试都在营销关闭时运行，记录里没有这个字段；界面测试使用模拟接口。

**修复**：`8dd60ef5`。

- 源头：额度仓库改用 `to_char(... at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`，输出带微秒的 `Z` 格式，退款时仍能精确匹配时段。
- 兼容：新增 `TaskQuotaChargeSchema`，时间同时接受 `Z` 与时区偏移，已写入的旧记录无需清理。
- 兜底：`taskFromRow` 对额度字段安全解析，无法解析时丢弃该字段并记录警告；最坏结果是少退一次额度，不会阻塞任务读取。
- 回归测试：数据库产出的每种扣减记录（时段、Token 租约、奖励）都必须通过任务契约并能精确退款；`taskFromRow` 能读取两种时间写法，且坏数据不抛错。

**规则**：任务记录（`taskFromRow`）上新增的任何字段，读取时都不能有抛错的可能。辅助性字段必须安全解析并降级，不能让单条数据阻塞整批调度。从数据库取出、又要通过契约校验的时间，应在 SQL 中直接输出契约要求的格式，不要依赖 `to_json` 的默认格式。
