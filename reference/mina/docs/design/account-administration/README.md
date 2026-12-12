# Account and administration redesign

## Information architecture

Account navigation and administration use the same `SettingsNavigation` component: a
32px row with a 16px icon, neutral active surface, grouped labels, and a
horizontal rail on narrow screens. The workspace rail uses the same rows and groups creation,
resources, and administration. A permission-filtered quick-navigation dialog searches page
names and routes; Ctrl/Cmd K opens it outside editable fields. The rail is 240px wide. Titles start at the top of the content area instead
of moving vertically with the amount of content.
Section titles are text only. Workspace, account and administration menu items retain
small, muted functional icons and consistent alignment. The AI services, platform service
configuration and availability policy entries use distinct layer, server and switch symbols.
Avoid colored tiles and oversized header graphics; adjust individual icons without removing
unrelated navigation affordances.

Personal settings:

- Account: profile; sign-in and security (phone binding and password).
- Usage: storage; credits and billing, when platform billing is available.
- AI and preferences: AI services; assistant preferences; appearance and language.

Administration:

- Users and resources: users; blacklist; user billing; storage; platform tasks.
- Platform settings: AI service configuration; model pricing; AI availability policy; SMS and authentication.

`/account/platform-ai` redirects to `/admin/ai-policy`. API authorization remains
administrator-only. Profile no longer includes sign-in configuration. Appearance no
longer repeats phone binding or presents the single supported theme as a disabled choice.
Authentication policy is organized into sign-in/registration, SMS limits, and account
protection; changing tabs preserves the draft.

## Connecting personal AI services

“AI services” replaces the technical credential label. A compact purpose list shows the
active connection and charging source. Saved providers are managed in a separate list,
with a single connection action and no decorative icons. Connecting follows use → provider → connection
information. Provider-specific fields, key-console links, explicit labels and examples
explain the setup. Model restrictions, endpoint mappings and alternate LLM tiers are
advanced settings. Mapping rows replace raw JSON. Secrets are hidden by default. Saving an invalid endpoint reports the exact rejection beside
its address field (scheme, port, URL credentials, private address, DNS or redirect). Connection
tests preserve a stable, localized diagnostic for authorization, permissions, missing model-list
endpoint, rate limits, invalid responses, provider failures, timeouts and TLS failures. A failed
test never emits a success notification; the result remains visible after reloading. Upstream
response bodies and raw exception messages are not exposed. Image/video tests query the model
list without generating media. LLM tests send a short, non-streaming chat request to the saved
main model, with a 16-token output limit; the UI explains the potential provider charge. They
require a valid chat-completion response, not a successful model-list response. Alternate models
and structured-output support are not tested by this connection check.
If a provider explicitly rejects `max_tokens`, the test retries once with the same small limit
as `max_completion_tokens`, as described by the
[OpenAI request contract](https://github.com/openai/openai-python/blob/main/src/openai/types/chat/completion_create_params.py).
Authentication failures and successful completions are never automatically retried.

Existing capabilities remain: multiple connections, switching to platform AI, rename,
key/version replacement, verification, archiving and revocation. Version changes require
re-entering the key; renaming alone does not. Verification is a separate explicit action
that uses the provider-appropriate check above. Failures leave the form available to correct.

The pinned HTTPS lookup handles both the single-address and `all: true` callback contracts,
returning only previously validated addresses while allowing IPv4/IPv6 connection fallback.
A real socket regression test covers the runtime path used by Bun/Node. API key fields keep
one visibility control and hide the browser-native reveal button, following
[Microsoft's password-reveal guidance](https://learn.microsoft.com/en-us/microsoft-edge/web-platform/password-reveal).

Purpose selection uses the shared Select component, including keyboard navigation and
disabled options. Secondary connection actions live in one overflow menu. Delete opens a
confirmation dialog; selected connections must first be switched to another service. A failed
deletion keeps the dialog and connection available for retry.

`DELETE /api/account/ai-credentials/:credentialId` is account-scoped and serializes against
selection changes. Deletion removes the connection from management queries and marks it
deleted, revokes all versions, and erases their encrypted secrets, IVs and authentication tags
in the same transaction as the audit event. Historical version identities remain for task,
LLM-call and billing references. Deleted connections cannot be edited or reactivated, and
pinned work can no longer resolve their keys. The confirmation explains this effect on queued
or running work. This uses the existing text state column and needs no database migration.

## Model pricing

`/admin/pricing` edits the `pricing_rules` table that already decides what work
costs. Pricing is also the availability switch: `listAvailableModelKeys` hides a
model with no rule active *now* from every model picker, so the page leads with
coverage — how many sellable models have no live price — and puts the rule table
under it. A model with `activeRuleCount: 0` is one the product is not selling.

A rule is identified by task kind, provider, model, tier (`pricingKey`) and
billing metric; only price, priority and active window are editable. Changing
the identity would silently re-target a rule rather than re-price it, so that is
a delete and a create, and the edit dialog shows the identity instead of
offering it. Two rules that match the same request at the same priority are
refused at creation: pricing would otherwise pick between them arbitrarily.

The models offered for pricing come from the runtime, not a second list. Each
provider adapter declares a `pricingProfile` — its billing metric and the tiers
its `getPricingInput` can produce — so the tier picker offers the resolutions and
sizes the runtime actually bills by; Seedance Fast, for example, does not offer
1080p. Language models come from the resolved LLM configuration, priced under
the configured `providerName` with `default` always present, because both LLM
trace services fall back to it when a call carries no model id. A price may be
written against an unregistered model id, and the table marks it as such: it is
legal but never applies.

- `GET /api/admin/pricing/models` — every priceable model with its current price.
- `GET|POST /api/admin/pricing/rules`, `PATCH|DELETE /api/admin/pricing/rules/:ruleId`.

Deleting removes the row outright. What a task actually charged is already on
the task and in the billing ledger, so a removed rule loses nothing auditable;
ending a price while keeping the record is what `activeTo` is for.

Credit amounts are bounded by what the ledger can store. Every credit column is
`numeric(16, 6)`, so `CreditAmountSchema` rejects a value past
`CREDIT_AMOUNT_MAX` or with more than six decimals as a field error, and the
resulting balance is checked under the balance row lock — two in-range top-ups
can still overflow, and only the lock holder can see their sum.

## Blacklist and account blocking

A block is a record, not just a status: `users` carries `blocked_at`,
`blocked_until`, `blocked_reason` and `blocked_by_user_id`, and the owned account
moves with the user in the same transaction — the login gate reads the user row
while the operation guard reads the account's, so writing only one blocks sign-in
while leaving queued work spending credit. Blocking revokes every live session;
a blocked account that keeps working in the tab it is already signed in on is not
blocked.

`blocked_until` null is a permanent ban. A ban with a deadline stops applying the
instant it passes, whether or not the release sweep has run: the sign-in gate
treats a lapsed ban as lifted and puts the row right on the spot, and a scheduler
phase releases the rest so the console, the guard and anyone who never signs in
again agree. A refused sign-in tells the user when the ban lifts; "blocked, come
back later" with no date is a support ticket.

`/admin/blacklist` lists in-force, timed, permanent and lapsed bans, ordered by
who comes back next. Duration is chosen from presets and turned into a deadline
on the server, so a wrong browser clock cannot shorten or extend a ban.

- `POST|DELETE /api/admin/users/:userId/block`
- `GET /api/admin/users?block=in_force|temporary|permanent|expired`

## Support sign-in links

An administrator can issue a one-time URL that signs the holder in as a given
user, so a support question is answered from the screen the user is looking at.
The link is a credential and is treated as one: only its hash is stored, it is
returned exactly once at creation, it is claimed in a single statement so two
clicks cannot both succeed, it expires within 15–120 minutes, and it requires a
reason that is written to the entered account's own auth history — both when the
link is issued and when it is opened.

What the resulting session may do is narrower than an ordinary one. It lasts an
hour rather than a week, `sessions.impersonated_by_user_id` records who opened it
so every action stays attributable to a person, every screen carries a banner
saying the session is a support session, and the credential-changing endpoints —
password change and phone binding — refuse it outright. A support session may
operate the account; it may never take it over. Both ordinary and administrator
accounts can be entered, including the issuing administrator's own account.
The resulting session retains the target's role and records the issuing
administrator. Blocked accounts cannot be entered.

- `POST|GET /api/admin/users/:userId/impersonation`, `DELETE .../impersonation/:grantId`
- `POST /api/auth/impersonate` — public, because the token is the whole credential.

## Administration query performance

Every administration list is platform-wide, so none of the account-scoped indexes
the product runs on can serve it. `users` carries `(deleted_at, created_at, id)`,
`(deleted_at, status, …)` and `(deleted_at, role, …)` for the console's default
page and its status and role tabs, plus a partial index on blocked rows for the
blacklist and the release sweep. `sessions` carries `(user_id, created_at)` for
the last-login columns the user row computes as correlated subqueries, and a
partial index on live sessions for its session count. `tasks` carries
`(created_at, id)`, `(updated_at, id)` and `(kind, created_at, id)`.

Pricing is read on every task start and every model-catalog render, so its hot
reads are pushed into SQL rather than scanning the rule table: `estimate` matches
task kind, provider, model and metric against `pricing_rules_lookup_idx` and
decides only tier precedence and window in memory, and `listAvailableModelKeys`
reads three columns of the open rules through `pricing_rules_window_idx`.

## Platform configuration persistence

`system_settings` stores one row for each `ai.google`, `ai.volcengine`, and `ai.llm` key.
The row contains:

| Column | Purpose |
| --- | --- |
| `key` | Namespaced unique configuration key |
| `config` | Typed non-secret JSON, or null for an environment-default tombstone |
| `secret` | AES-256-GCM sealed API key and per-model keys |
| `revision` | Monotonic compare-and-swap version |
| `updated_by_user_id`, `updated_at` | Last editor and timestamp |

This is a typed configuration store, not an arbitrary environment-variable editor.
Existing authentication and AI availability policy tables retain their specialized
contracts and concurrency checks.

Resolution is **whole-provider replacement**: no configured row means environment
values; an override means the entire saved provider configuration. A saved empty API
key does not fall back to the environment key. Omitted keys during editing preserve
the currently effective secret, including an environment key on the first save.
Per-model blank values preserve existing keys; omitted map entries are removed when
a replacement map is supplied. The UI explains this behavior and exposes explicit
key removal and provider reset.

Secrets use the existing versioned `MINA_SECRET_ENCRYPTION_*` keyring with provider-bound
additional authenticated data. Public responses contain only key presence and suffix
previews. Audit events contain provider, revision and action, never configuration values
or keys. Configuration and audit insertion share a transaction. Reset writes a null
configuration with a new revision, preventing stale forms from recreating an old override.
Concurrent changes return HTTP 409 and require a reload.

Endpoints (administrator authorization required):

- `GET /api/admin/system-settings`
- `PUT /api/admin/system-settings/:provider` with `expectedRevision` and `config` (keys and addresses live on channels)
- `DELETE /api/admin/system-settings/:provider` with `expectedRevision`

## Reusable model choices

`system_model_options` persists provider, capability, model ID, display label, origin and
creator. Its composite primary key deduplicates a model within a provider and capability.
The additive upgrade inserts the media IDs already implemented by Mina and LLM IDs from
the current environment, without overwriting existing entries. It can be rerun safely.

The administrator picker supports name/ID search, multiple image/video selections, single
LLM selections, keyboard navigation, and explicit custom creation. Creating an option saves
it immediately for reuse; applying the service configuration is a separate Save action.
Saving a configuration also records its model IDs transactionally, including API-only edits.
Clearing model restrictions restores all integrated models; removing a selection does not
delete a shared catalogue entry. Adding a model entry does not implement a provider adapter.

- `GET /api/admin/system-settings/models` lists saved options.
- `POST /api/admin/system-settings/models` validates and adds a custom option.

Both routes require administrator authorization. New options and their audit event share a
transaction; concurrent identical additions are idempotent. No API key is stored in this table.

## Runtime behavior

No process-global mutable environment or configuration cache is used. The committed
provider configuration is resolved at each task start/poll/cancel and each new script
or assistant execution binding. A request keeps its resolved snapshot while in flight;
subsequent requests observe changes across API replicas without restarting.

- Google: API key, endpoint and timeout apply to image and video operations.
- Volcengine: default/per-model keys, endpoint, image/video mappings and timeout apply to
  Seedream, Seedream Pro, Seedance and Seedance 2.5. Model-key lookup handles mapped endpoints.
- LLM: endpoint, key, assistant model, script main/fast/judge tiers, structured-output mode
  and timeout are resolved for new script/assistant bindings.
- Model catalog availability reads effective keys and model allow-lists. Task starts also
  enforce allow-lists, so a stale catalog cannot bypass a disabled model. Polling already
  running work is still permitted by model lists. The separate platform kill switch can
  stop all platform calls, including polling, and shows this impact before confirmation.

An already submitted provider operation is not restarted. Rotating a key or changing an
endpoint may prevent access to an operation created under the old provider account;
operators should account for outstanding work. LLM execution bindings keep one consistent
configuration for their current run. New settings do not add unimplemented model adapters:
image/video model IDs must still exist in the registry and applicable pricing catalog.

## Administrator-created accounts

`POST /api/admin/users` accepts a username, initial password, optional display name/email,
and role (ordinary user by default). Input is normalized, passwords use the normal password
hasher, uniqueness is enforced by the database, and account, password and audit rows commit
atomically. Existing account hooks initialize default assets and avatar. Creation does not
issue a login session or change the administrator's identity. The dialog clears its sensitive
mutation state and refreshes the user list on success. Credentials are handed to the user
outside Mina; this operation does not send email or SMS.

## Rollout and verification

Schema is applied by hand once the deployment is up; nothing applies it on boot.
`db:push` from a checkout creates everything this console needs — the blacklist
columns on `users`, the support sign-in link table and its `sessions` marker,
and the platform-wide administration indexes:

```sh
bun --filter @mina/api db:push
cd apps/api && bun run db:upgrade:system-settings
```

Sign-in is down between the deployment and the schema step: the session insert
writes `impersonated_by_user_id` and the administration user reads select
`users.blocked_*`, so an un-upgraded database rejects both. Apply the schema
first and keep the window short. Nothing added here is required by the previous
build, so a rollback still works against an upgraded database.

Fresh database schema setup includes both tables; run the upgrade to seed model options. The migration does not copy secrets
or create overrides. The upgrade script is included in the container image. Database/keyring
access, storage and server bootstrap settings remain deployment configuration.

Validation covers request authorization, malformed input, secret masking, encrypted storage,
key preservation/removal, reset revisions, duplicate user creation, real PostgreSQL concurrency
and audit transactions, actual provider request routing with intercepted network calls, and
script/assistant model binding. Browser tests cover both navigation rails, sole phone-binding
location, guided connection and switching, provider saves/reset, user creation, legacy redirects,
SMS policy edits and desktop/mobile layout. External provider calls in tests are intercepted;
no paid AI generation or outbound SMS is initiated.

After building, run browser checks against the production bundle to avoid development hot
updates interrupting form interactions:

```sh
MINA_UI_PREVIEW=1 bunx playwright test --config playwright.settings-ui.config.ts
```

The isolated administration task-table harness is a development-only HTML entry. Run its
check separately with `bunx playwright test --config playwright.settings-ui.config.ts tests/admin-console-ui.spec.ts`.

## Navigation references

The organization follows the separation of workspace navigation, personal preferences and
administration documented in [Notion’s sidebar guide](https://www.notion.com/help/navigate-with-the-sidebar).
Quick navigation follows the direct-access pattern described in [Linear’s Favorites guide](https://linear.app/docs/favorites).
These references inform information architecture; Mina’s local UI design document remains the
source for typography, spacing, colors and controls.
