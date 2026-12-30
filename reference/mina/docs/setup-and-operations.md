# Setup and Operations

## Requirements

- Bun `1.4.3`, matching `packageManager` in `package.json` and the Docker build stage
- A terminal environment that can run Bun workspaces

## Installation

```bash
bun install
```

## Environment

Create a local environment file from the example values:

```bash
cp .env.example .env.local
```

Environment variables are validated with `@t3-oss/env-core` and Zod during startup or tooling execution. Invalid enum, boolean, URL, or numeric values fail fast instead of silently falling back.

### Variables

| Variable | Purpose | Default |
| --- | --- | --- |
| `MINA_API_PORT` | Bun API port | `3001` |
| `MINA_WEB_PORT` | Vite web dev server port | `3000` |
| `MINA_ALLOWED_ORIGIN` | Comma-separated HTTP(S) browser origins; defaults for API CORS and WebSocket access until overridden in Admin → Access domains | `http://localhost:3000` |
| `MINA_LOG_LEVEL` | Pino log level | `info` |
| `MINA_DATABASE_URL` | PostgreSQL URL used by the API runtime and database tooling | `postgres://postgres:postgres@localhost:5432/mina` |
| `MINA_DATABASE_POOL_MAX` | PostgreSQL connections per API replica | `10` |
| `MINA_REDIS_URL` | Redis for running several API replicas (realtime relay, canvas collaboration, in-flight replies). Unset: run one replica. | unset |
| `MINA_REDIS_PREFIX` | Prefix for Redis channels and keys; replicas of one deployment must share it | `mina` |
| `MINA_POSTGRES_TEST_DATABASE_URL` | Optional PostgreSQL URL for opt-in Drizzle repository integration tests | empty |
| `MINA_AI_API_KEY` | Bearer key for the workflow chat OpenAI-compatible endpoint | empty |
| `MINA_AI_BASE_URL` | Workflow chat OpenAI-compatible API base URL | empty |
| `MINA_AI_MODEL` | Workflow chat model id accepted by `MINA_AI_BASE_URL` | empty |
| `MINA_AI_PROVIDER_NAME` | Provider label used by AI SDK metadata, LLM traces, and AI token billing dimensions | `mina-ai` |
| `MINA_AI_TIMEOUT_MS` | Workflow chat model call timeout in milliseconds | `120000` |
| `MINA_CHAT_RUN_TIMEOUT_MS` | Total assistant task deadline across calls and quality review; explicit deployment values override this default | `3600000` |
| `MINA_CHAT_MAX_CONCURRENT_RUNS` | Assistant runs executing at once in one process. Further threads wait in a local queue with their runs still `queued`; a run's deadline starts only when it is claimed. | `48` |
| `MINA_AI_ADMISSION_CONCURRENCY` | Concurrent model calls per platform endpoint/key, enforced across processes through PostgreSQL leases. Set to the upstream quota. | `16` |
| `MINA_AI_ADMISSION_MAX_WAITING` | Calls that may wait for a platform key slot before new calls are rejected as rate limited | `256` |
| `MINA_AI_USER_ADMISSION_CONCURRENCY` | Concurrent model calls per user (BYOK) endpoint/key within one process | `5` |
| `MINA_AI_USER_ADMISSION_MAX_WAITING` | Calls that may wait for a user key slot within one process | `64` |
| `MINA_BYOK_ENABLED` | Exposes account BYOK management and allows new user-key bindings | `false` |
| `MINA_SECRET_ENCRYPTION_KEY_CURRENT_VERSION` | Integer key version used for newly sealed BYOK secrets; required when BYOK is enabled | empty |
| `MINA_SECRET_ENCRYPTION_KEYS` | Comma-separated `version:base64-key` AES-256 keyring; each decoded key must be exactly 32 bytes | empty |
| `MINA_SYSTEM_CREDENTIALS_ENABLED` | Environment default for the platform system-key outbound switch; a persisted admin setting overrides it after first write | `true` |
| `MINA_SCRIPT_AI_FAST_MODEL` | Optional low-latency model for script-workbench steps; falls back to the main script model | empty |
| `MINA_SCRIPT_AI_MAIN_MODEL` | Main script-workbench model; falls back to `MINA_AI_MODEL` | empty |
| `MINA_SCRIPT_AI_JUDGE_MODEL` | Optional judge/review model for script-workbench modules; falls back to the main script model | empty |
| `MINA_SCRIPT_AI_STRUCTURED_OUTPUT_MODE` | System-provider extraction capability: `text`, `json`, or `schema`. Creative steps and selection writing always use plain text. | `text` |
| `MINA_AUTH_LOCKOUT_ENABLED` | Enables temporary account lockout after repeated password failures | `true` |
| `MINA_AUTH_LOCKOUT_THRESHOLD` | Failed password attempts required before lockout | `3` |
| `MINA_AUTH_LOCKOUT_WINDOW_MINUTES` | Rolling window for counting failed password attempts | `15` |
| `MINA_AUTH_LOCKOUT_DURATION_MINUTES` | Temporary lock duration after the threshold is reached; set `0` with lockout disabled for no lock | `15` |
| `MINA_SCHEDULER_CRON` | Croner expression for task/workflow/chat recovery scheduler ticks | `*/5 * * * * *` |
| `MINA_SCHEDULER_ENABLED` | Enables the background task/workflow/chat scheduler outside tests | `false` |
| `MINA_PROVIDER_MEDIA_URL_EXPIRES_SECONDS` | Signed input media URL lifetime for third-party provider calls | `14400` |
| `MINA_REGISTRATION_IP_LIMIT` | Registration attempts allowed from one source IP inside the configured window | `3` |
| `MINA_REGISTRATION_ENABLED` | Allows public registration. Set `false` to reject new registrations and hide the registration entry; existing login and sessions remain available. Restart the API after changes. | `true` |
| `MINA_REGISTRATION_IP_WINDOW_MINUTES` | Rolling window for registration IP rate limiting | `60` |
| `MINA_REGISTRATION_IP_BLOCK_MINUTES` | Temporary block duration for a source IP after exceeding the registration limit | `1440` |
| `MINA_TRUST_PROXY_HEADERS` | Enables source IP and coarse location extraction from `CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP`, and Mina location headers. Enable only when the API is reachable exclusively through the trusted proxy/CDN that sets them. | `false` |
| `MINA_TRUSTED_PROXY_HOPS` | Number of trusted proxies including the directly connected proxy. XFF excludes that direct peer: one proxy selects the rightmost XFF entry. Used only when `MINA_TRUST_PROXY_HEADERS=true`. | `1` |
| `MINA_STORAGE_DRIVER` | Object storage driver. Runtime accepts `s3`. | `s3` |
| `MINA_STORAGE_ROOT_PREFIX` | Root prefix for per-account object storage keys | `users` |
| `MINA_PROVIDER_REQUEST_TIMEOUT_SECONDS` | Default per-request timeout for media provider HTTP calls (Google, Volcengine, OpenAI). Provider work runs inline on the scheduler tick, so an unbounded call would stall task starts, polling and live status delivery. Admin → AI services sets a timeout per provider that replaces this default for both platform keys and users' own keys; the task execution watchdog is then extended to that timeout plus 120 s. A call that runs out of time fails as `PROVIDER_REQUEST_TIMEOUT` and is not resubmitted. | `180` |
| `MINA_TASK_MAX_RUNNING_SECONDS` | Maximum wall-clock time for a running provider task before it fails. Also the boundary the scheduler uses to sweep tasks stranded in `running`. | `21600` |
| `MINA_TASK_POLL_BATCH_SIZE` | Maximum async provider tasks claimed per scheduler tick | `32` |
| `MINA_TASK_START_CONCURRENCY` | Process-wide slots for starting tasks. Synchronous image models hold a slot for the whole generation. | `16` |
| `MINA_TASK_POLL_CONCURRENCY` | Process-wide slots for polling and expiring running tasks | `32` |
| `MINA_TASK_START_ON_CREATE` | Start a new task immediately when a start slot is free; otherwise the next scheduler tick claims it | `true` |
| `MINA_TASK_POLL_DEFAULT_INTERVAL_SECONDS` | Default delay before polling a pending provider task again | `10` |
| `MINA_TASK_POLL_LEASE_SECONDS` | Poll claim lease duration for concurrent schedulers | `30` |
| `MINA_TASK_POLL_MAX_INTERVAL_SECONDS` | Maximum provider polling delay or retry backoff | `120` |
| `MINA_TASK_PROVIDER_ERROR_MAX_RETRIES` | Maximum transport-level provider polling retries before task failure | `8` |
| `MINA_S3_REGION` | S3 client region when `MINA_STORAGE_DRIVER=s3` | `us-east-1` |
| `MINA_S3_BUCKET` | S3 bucket when `MINA_STORAGE_DRIVER=s3` | empty |
| `MINA_S3_ENDPOINT` | Optional S3-compatible endpoint | empty |
| `MINA_S3_INTERNAL_ENDPOINT` | Optional private-network endpoint for server-side object reads and writes (for example the in-cluster object storage service). Presigned browser URLs keep using `MINA_S3_ENDPOINT`, so uploads of generated media never leave through public egress | empty |
| `MINA_S3_ACCESS_KEY_ID` | Optional explicit S3 access key | empty |
| `MINA_S3_SECRET_ACCESS_KEY` | Optional explicit S3 secret key | empty |
| `MINA_S3_FORCE_PATH_STYLE` | Enables path-style S3 URLs for compatible providers | `false` |
| `MINA_S3_PUBLIC_BASE_URL` | Optional public base URL for stored object URLs | empty |
| `VITE_API_BASE_URL` | Browser-visible API base URL | `/` |

Image and video providers (Google, Volcengine, OpenAI) have no environment variables. Configure them after startup in Admin → AI services as channels: key, address, model mappings and, for the rare relay whose request paths differ from the official ones, custom paths on the same host. A model that needs its own key gets a channel that serves only that model.

Language connection tests send an empty chat request without a model or messages, then use an anonymous authentication control or a protected model list when needed. They do not generate content or prove that a selected model can generate. The whole probe has a 60-second budget, each request at most 30 seconds, and at most one retry for a transport timeout, interrupted connection, or temporary DNS lookup failure. HTTP refusals are not retried. A fallback timeout reports the step that timed out instead of retaining the empty request's model-permission error. Account `credential.verify` audit metadata stores `probe.latencyMs`, `probe.failureStage` when applicable, and `probe.attempts` with stage, attempt, duration, HTTP status or a stable error code. A step skipped because the budget expired has `skipped: true`. Stages are `chat`, `chat_auth`, `models`, and `models_auth`; keys, headers, URLs, response bodies and raw exceptions are excluded. An inconclusive test keeps a previously verified connection usable; a rejected key on the chat endpoint still marks it invalid.

Free chat follows the same context-capacity policy as language connections: an unset limit with no learned ceiling remains unknown. Its 64,000-token history target is a soft history budget, not a rejection threshold for system prompts or explicit message references. Admission, edits and context assembly resolve the account's actual model and current serving pool, including relay aliases and configured/learned route limits. Known smaller routes are skipped before provider I/O when another route can serve the input. Context-capacity errors direct users to My connections → Manage → Advanced settings → Model capabilities; platform connection settings are managed by an administrator. No extra configuration is required to retain automatic behavior.

## Development

Run both the API and the web app:

```bash
bun run dev
```

### Endpoints

- Web: `http://localhost:3000`
- API: `http://localhost:3001`
- Health: `http://localhost:3001/api/health`
- API reference: `http://localhost:3001/docs`
- OpenAPI JSON: `http://localhost:3001/openapi.json`

Task, workflow, assistant-run, and interrupted script-step recovery require the background scheduler:

```bash
MINA_SCHEDULER_ENABLED=true bun run dev:api
```

Without the scheduler, `POST /api/tasks` and `POST /api/workflows/:id/runs` still create durable records, but tasks remain `queued` until a scheduler or worker tick starts them. Chat user messages still persist and newly created assistant runs are scheduled immediately by the request path. Assistant failures with a complete saved reply can return to `queued` with `next_retry_at` for local persistence recovery and are also scheduled by an in-process timer. Unknown provider outcomes are not automatically regenerated: stale runs without a complete saved reply become `CHAT_RUN_INTERRUPTED`, and legacy queued retries without a saved reply are guarded too. Explicit user retry can incur new provider usage. Queued runs left by a process restart, future local retries that become due while the process is down, stale running assistant runs, and stale `script_step_runs` are recovered by the scheduler. Script-step recovery marks interrupted work failed and appends a durable system message so the checkpoint can be retried safely.

### BYOK credentials

BYOK is dark by default. It stores account secrets as immutable AES-256-GCM versions, pins each durable task/chat/script operation to one version, and skips Mina credit holds and ledger writes only when the resolved binding is explicitly `byok`. Google and Volcengine always use their fixed official endpoints; only OpenAI-compatible LLM credentials accept a custom HTTPS endpoint, which is resolved to globally routable addresses and sent through the DNS-pinned, header-sanitizing, deadline/body-bounded transport.

Generate a key and configure the first keyring version before enabling the feature:

```bash
openssl rand -base64 32

MINA_BYOK_ENABLED=true
MINA_SECRET_ENCRYPTION_KEY_CURRENT_VERSION=1
MINA_SECRET_ENCRYPTION_KEYS=1:<base64-32-byte-key>
MINA_SYSTEM_CREDENTIALS_ENABLED=true
```

The version is a positive decimal integer such as `1`, not `v1`, and the keyring value must retain the matching `1:` prefix; a bare Base64 key is not a valid keyring. After changing `.env`, restart `bun run dev` because Bun hot reload watches imported source files rather than environment-file changes. If Vite reports `http proxy error ... ECONNREFUSED` for `/api`, first check `http://localhost:3001/api/health` and the earlier `@mina/api` startup error: Vite is forwarding the path to the configured API target, so refusal means no process is listening there.

This repository currently uses `apps/api/src/db/schema.ts` with `db:push` and has no committed Drizzle migration baseline. For each environment, first back up the database, verify the exact `MINA_DATABASE_URL`, review the additive schema diff against a disposable copy, and only then run:

```bash
bun --filter @mina/api db:push
```

Use canonical padded Base64 for every 32-byte keyring value; malformed/ambiguous encodings fail startup. Do not commit a generated full-schema “first migration”, and never run `db:push`, reset, or drop against an unverified shared or production URL. A normal rollout is: back up and review/apply the additive schema first, deploy the compatible backend with `MINA_BYOK_ENABLED=false`, deploy the frontend, then enable internal BYOK followed by broader enablement. Before disabling system credentials, use the administrator readiness page to resolve every missing/invalid account capability and drain queued/running system-bound tasks; the compare-and-set update rejects an unsafe shutdown unless explicitly forced and commits its audit event atomically.

For encryption-key rotation, add the new version to `MINA_SECRET_ENCRYPTION_KEYS`, switch `MINA_SECRET_ENCRYPTION_KEY_CURRENT_VERSION`, and redeploy. Keep every old key version until all retained credential versions that reference it have been re-encrypted or intentionally cryptographically shredded. Turning system credentials back on does not change accounts that selected user credentials. Rollback may set `MINA_BYOK_ENABLED=false` to stop management and new user-key resolution, but must keep the complete keyring configured while user-bound rows drain: pinned-version resolution deliberately remains available in this mode. Drain or revoke user-bound work, move intended capability settings to system, and keep immutable-version readers and old encryption keys until retained executable rows are terminal.

### Script workbench

The independent script workbench is available at `/script`; its REST surface starts at `/api/scripts`, `/api/script-documents`, and `/api/script-playbooks`. Ordinary JSON requests use bearer authentication. `/api/scripts/:id/events` uses the browser session cookie for WebSocket upgrades and checks the browser origin allowlist managed in Admin → Access domains, defaulting to `MINA_ALLOWED_ORIGIN` when no database override exists.

The built-in four-stage method pack is compiled from the authored method sources. Validate the checked-in generated artifact after editing those sources:

```bash
bun --filter @mina/api script-method:compile --check
```

When the ignored authored sources are not present, such as in a clean Docker or CI checkout, `--check` validates the checked-in pack's 41 module entries, four stage instructions, byte counts, and hashes instead. When the sources are available locally, it continues to require an exact source-to-generated match.

Regenerate it deliberately with:

```bash
bun --filter @mina/api script-method:compile
```

Script AI steps use the same OpenAI-compatible endpoint and bearer key as workflow chat. `MINA_SCRIPT_AI_FAST_MODEL`, `MINA_SCRIPT_AI_MAIN_MODEL`, and `MINA_SCRIPT_AI_JUDGE_MODEL` select the model tier; empty fast/judge values fall back to the main model, and an empty main value falls back to `MINA_AI_MODEL`. A positive account balance and an allowed risk state are required before a model-backed script step starts.

Creative steps and selection writing use plain-text streaming, one platform-bound document per call. `MINA_SCRIPT_AI_STRUCTURED_OUTPUT_MODE` applies only to structured extraction/review on the system provider: `text` requests JSON in the prompt and validates locally; `json` uses JSON mode; `schema` opts into native structured output for compatible closed shapes. Open maps and unconstrained values use JSON/text extraction. Definitive format rejections permit bounded fallback; generic HTTP 400, outages, invalid generated data and truncation do not trigger another paid creative call. BYOK remains pinned to its configured provider and explicit structured-output capability. No model-name guessing is used.

## UI System

The shared UI package lives in `packages/ui` and is consumed by `apps/web`.

The web app uses TanStack Router file-based routes under `apps/web/src/routes`. The generated route tree lives at `apps/web/src/routeTree.gen.ts`.

Generate the route tree manually when adding or renaming route files:

```bash
bun --filter @mina/web routes:generate
```

### Credit unit conversion

The platform defaults use 100 credits per CNY 1. Existing account balances and accounting
history remain in their recorded unit. To convert live top-up settings, market policy, active
market listing prices/drafts, and credit pricing rules, first inspect the dry run against the
intended database:

```bash
bun --filter @mina/api db:upgrade:credit-unit
```

Apply the reviewed conversion explicitly with `--execute`. The migration is guarded by a
version marker and runs in one transaction. Existing purchases, pending order snapshots,
ledger rows, task holds and task price snapshots are left unchanged so those orders continue
to settle and refund using the amounts recorded when they were created. Restart every API
replica after applying it so cached settings observe the new unit.

The web `dev`, `typecheck`, and `build` scripts run route generation automatically.

### Workspace promotion image themes

Workspace promotions store the modal's light and dark artwork as separate media references.
Before deploying this configuration to a database that still has the earlier single-image
setting, review the migration and then apply it explicitly:

```bash
bun --filter @mina/api db:upgrade:workspace-promotion-images
bun --filter @mina/api db:upgrade:workspace-promotion-images --execute
```

The migration carries the existing image into the light theme and leaves the dark theme empty;
the application serves the configured image as a fallback in either theme until a second image
is added. It preserves the image references and advances the setting revision. Run it against the
intended gray database before deploying the new API build.

### Preview the update notification

With the Vite development server running, open `/login?previewUpdate=1` to preview the
bottom-right update card and its bounce animation. On any already open page, run this in
the browser console to show it again without navigating:

```js
window.dispatchEvent(new Event('mina:preview-app-update'))
```

Each trigger replays the entrance animation using the real localized card. Choose Later
to dismiss it. These preview hooks are development-only; production uses version polling.
The animation respects the browser's reduced-motion preference.

## Internationalization

Mina uses `@mina/i18n` with Paraglide JS for shared API and web messages. The supported locales are:

- `en`
- `zh-Hans`

Compile the generated Paraglide runtime manually when working directly on the catalogs:

```bash
bun run i18n:compile
```

The `@mina/i18n` package `typecheck` and `build` scripts compile messages automatically. The API and web `dev`, `typecheck`, `build`, and API `test` scripts also run the compile step first so generated `packages/i18n/src/paraglide` files do not need to be committed.

When generated messages change during web development, Vite waits for the compilation lock
to clear and reloads the page with the complete language modules. This prevents an existing
locale binding from retaining old exports while updated components call newly added messages.

The web app stores the selected browser locale in `localStorage` under `mina.locale`, updates `<html lang>`, and sends it to the API through `X-Mina-Locale`. API locale resolution uses this order:

```text
X-Mina-Locale
-> mina_locale cookie
-> Accept-Language
-> en
```

Use `X-Mina-Locale` for deterministic API responses:

```bash
curl -H 'X-Mina-Locale: zh-Hans' http://localhost:3001/api/health
```

Localized API error responses keep `error.code` stable and expose `error.message` as display text. Optional fields include `error.locale`, primitive `error.params`, and validation `error.issues`. Client logic should branch on `error.code`, not `error.message`.

Add all currently available shadcn/ui primitives from the web workspace config:

```bash
bunx --bun shadcn@latest add --all -c apps/web
```

Add a single shadcn/ui primitive the same way:

```bash
bunx --bun shadcn@latest add button -c apps/web
```

The command resolves `ui` and `hooks` aliases into `packages/ui`, while `apps/web` imports global design-system styles through `@mina/ui/globals.css`.

## Quality Commands

### Type Checking

```bash
bun run typecheck
```

### Tests

```bash
bun run test
```

The API test suite uses explicit fakes under `apps/api/src/test` for unit and route coverage. Test doubles live in `doubles/<bounded-context>`, plain object builders live in `builders`, and multi-service fixtures live in `scenarios`. Application runtime dependencies still require PostgreSQL-backed repositories; the test script only overrides `MINA_STORAGE_DRIVER=s3` so stale local `.env` values cannot select a removed storage adapter.

### Production Build

```bash
bun run build
```

### Browser Tests

Playwright must use a disposable PostgreSQL database because the suite creates account and workbench records:

```bash
MINA_E2E_DATABASE_URL=postgres://postgres:postgres@localhost:5432/mina_e2e \
  bun run test:e2e -- tests/screenwriting.spec.ts
```

The browser test starts the API with `MINA_DATABASE_URL` redirected to that disposable database. Never point `MINA_E2E_DATABASE_URL` at a shared development or production database.

## Container Image

The repository includes a production `Dockerfile` and a GitHub Actions workflow that publishes images to GitHub Container Registry.

The image builds both workspaces with Bun, serves the Vite web build, and routes `/api`, `/docs`, `/openapi.json`, and API WebSocket endpoints to the Hono API from one exposed port.

### CI Publishing

The workflow lives at `.github/workflows/publish-image.yml`.

- Pull requests build the binary image and verify its runtime, embedded assets, PostgreSQL/WebSocket integration and source-file exclusions without pushing it.
- Pushes to `main` publish `ghcr.io/<owner>/<repo>:main`, `:latest`, and `:sha-<commit>`.
- Version tags such as `v1.2.3` additionally publish semver tags such as `:1.2.3` and `:1.2`.
- Manual runs can override the image name with the `image_name` input.

The workflow uses the repository `GITHUB_TOKEN` with `packages: write` permission, so no extra registry secret is required for the default GHCR target.

Published images include SBOM and provenance attestations and are signed with Cosign using GitHub OIDC. The runtime contains the standalone executable, FFmpeg and system libraries. See [binary deployment](deployment/binary.md) for embedded resources, optional bytecode, migration commands and source-protection limits.

### Local Image Build

```bash
docker build -t mina:local .
```

### Run The Image

```bash
docker run --rm --stop-timeout 60 -p 3000:3000 \
  -e MINA_DATABASE_URL=postgres://postgres:postgres@host.docker.internal:5432/mina \
  -e MINA_ALLOWED_ORIGIN=http://localhost:3000 \
  -e MINA_S3_BUCKET=your-bucket \
  -e MINA_S3_REGION=us-east-1 \
  ghcr.io/huahuai23/mina:latest
```

The container listens on `PORT`, defaulting to `3000`. `MINA_API_PORT` is set from `PORT` by the container start script when it is not provided.

Use the same runtime variables documented above for database, AI providers, task scheduler, and S3-compatible storage. Enable background task, workflow, and chat recovery in the container with `MINA_SCHEDULER_ENABLED=true`.

Without `MINA_REDIS_URL`, run exactly one API process: realtime events, canvas collaboration and in-flight assistant replies then live in that process. To run several replicas, see [Multiple Replicas](#multiple-replicas). SIGTERM/SIGINT stops new work, drains accepted requests and background calls, closes WebSockets with code 1012, compacts collaboration rooms, then closes the database pool. `MINA_SHUTDOWN_GRACE_SECONDS` defaults to 30; allow at least 60 seconds at the container boundary for abort and cleanup too. Increase both budgets together if longer drains are required. Docker's [stop timeout](https://docs.docker.com/reference/cli/docker/container/stop/#timeout) must not cut this sequence short.

`GET /api/health/live` reports process liveness; `GET /api/health/ready` reports whether it accepts work. Readiness becomes unavailable during shutdown (503 if a request reaches the handler before the listener closes). These are process checks, not database or provider health checks. Interrupted shutdown exits with status 1; graceful shutdown exits with status 0. See the [shutdown verification and recovery notes](performance/implementation-runbook.md#单实例停止与恢复).

### Multiple Replicas

Replicas behind a Kubernetes Service or a Docker Compose `deploy.replicas` setting share PostgreSQL and one Redis. Set the same `MINA_REDIS_URL` and `MINA_REDIS_PREFIX` on every replica; with Redis configured each replica relays:

- chat, workflow (canvas runtime, task status, collaboration access) and script events, so a browser's WebSocket can sit on any replica;
- canvas (Yjs) document updates and cursors between replicas holding the same canvas. Each replica persists what its own sockets send; peers apply relayed updates and merge peer snapshots, and catch up from PostgreSQL after a lost Redis subscription;
- the in-flight text of assistant replies, so any replica can answer a reconnecting or recovering browser, and cancellation, which stops the reply on the replica running it at once.

No sticky sessions are required; the load balancer only has to pass WebSocket upgrades and keep idle WebSockets open for at least a minute. Redis holds no durable data (realtime channels and two-minute keys); it needs no persistence. If Redis is unavailable, replicas keep serving their own sockets, cross-replica delivery pauses, browsers recover through their normal HTTP refresh, and canvases catch up from PostgreSQL when Redis returns.

Budgets that are per replica multiply with the replica count: `MINA_CHAT_MAX_CONCURRENT_RUNS`, task start/poll slots, 2048 WebSocket connections, `MINA_AI_USER_ADMISSION_CONCURRENCY` per user key, and `MINA_DATABASE_POOL_MAX` connections. Keep `replicas × MINA_DATABASE_POOL_MAX` below PostgreSQL `max_connections` with room for administration. Platform model admission (`MINA_AI_ADMISSION_CONCURRENCY`) is enforced across replicas through PostgreSQL. The background scheduler may run on every replica: tasks and assistant runs are claimed with row locks. Give each pod or container the shutdown budget described above (`terminationGracePeriodSeconds` of at least 60 on Kubernetes).

Payments are safe with any number of replicas: notifications, the payer's polling and the scheduler's `advancePayments` pass may reach the same payment on different replicas, and only the conditional settlement that wins runs fulfilment (docs/design/payments). Keep the scheduler enabled on at least one replica so expired payment codes are withdrawn at the provider.

### Payments

Administrators configure payment methods in **Admin → Payment methods** (`/admin/payments`); no environment variable is involved, but the keys are sealed with `MINA_SECRET_ENCRYPTION_KEYS`, which must be set. For Alipay face-to-face payment:

1. Create an application on the Alipay open platform with 当面付 enabled, choose RSA2 public-key signing, and generate the application key pair with the Alipay key tool.
2. Enter the App ID, the application private key and the **Alipay** public key (not the application public key). Use *Sandbox* with the sandbox application to test without real money.
3. The notification address is `https://<public host>/api/payments/notify/alipay`. It must be reachable from the internet; without it payments still complete because the server queries Alipay, only a little later.
4. *Test* signs a harmless query; switch the method on once it passes.

Members buy plans configured per tier in **Admin → Membership tiers**; trial length and whether a membership is required after it are set in **Admin → Trial and access**. Both apply only while the growth switch is on.

Administrators use **Admin → Growth overview** (`/admin/orders`) for receipt trends,
order operations, and the current member list. Before deploying this workspace to an
existing database, run `bun --filter @mina/api db:upgrade:growth-analytics` with the target
`MINA_DATABASE_URL`. The repeatable command adds three indexes concurrently, outside a
transaction; it does not add business tables or columns, or rewrite business records.
Fresh schema installs include the same indexes. Metric definitions and historical payment
environment limitations are documented in [Growth operations workspace](design/growth-analytics.md).

### Free chat

Free chat (`/chat`, docs/design/free-chat) needs no configuration: it runs on the account's language model like the canvas assistant. **Admin → Runtime tuning** sets how many free chat replies one account may generate at once (`chat.freeChatRunsPerAccount`, default 3); the rest wait in the queue.

Before deploying free chat to an existing database, run `bun --filter @mina/api db:upgrade:free-chat` with the target `MINA_DATABASE_URL`. The upgrade is repeatable and structure-only: it creates the `free_chat_*` and `chat_message_versions` tables, adds nullable or constant-default columns to `chat_messages` and `chat_assistant_runs`, builds their indexes concurrently, and adds foreign keys that are missing. Run it before starting the updated API; do not use `db:push` on a database that holds real data.

### Creative Market

The market is off until an administrator turns it on in **Admin → Creative market → Market settings** (`/admin/market/settings`). That page also sets who may list (members only or everyone), the price range and suggested steps, the commission, the settlement period, trial turns and trial retention. Credit packs for top-up are set in **Admin → Credit top-ups** (`/admin/credit-top-up`) and are paid through the payment methods configured above.

Before deploying the market to an existing database, run `bun --filter @mina/api db:upgrade:creative-market` with the target `MINA_DATABASE_URL`. This is an incremental, repeatable upgrade:
- It creates the market tables and adds the shell, trial and credit columns.
- It builds indexes on existing tables concurrently.
- It adds new constraints as `NOT VALID` and validates them afterwards.

It never rewrites business records. Do not use `db:push` on a database that holds real data. Fresh schema installs already contain the same structure.

Before deploying the creator-center archive update to an existing market installation, run
`bun --filter @mina/api db:upgrade:market-listing-archive`. It adds the nullable
`market_listings.seller_archived_at` column and builds the seller archive index concurrently;
it is repeatable and is also included in the full creative-market upgrade. Run it before starting
the updated API. Fresh schema installs include both already.

Creators can permanently delete never-submitted drafts, or archive drafts and delisted listings
without a pending review. The **Archived** tab restores them without relisting. Archiving preserves
orders, settlements, moderation history, buyer licences and their covers. In-use market covers
cannot be removed from the storage file list. Cover redirects use 35-minute signed URLs with a
30-minute private cache lifetime (shared with every private media redirect), and image retries
request a fresh redirect.

### Concurrency And Scheduling Settings

Administrators tune these limits in **Admin → Concurrency & scheduling** (`/admin/runtime-tuning`) without a restart:

| Setting | Environment default | Scope |
| --- | --- | --- |
| Replies generated at once | `MINA_CHAT_MAX_CONCURRENT_RUNS` | per replica |
| Platform model concurrency / queue limit | `MINA_AI_ADMISSION_CONCURRENCY` / `MINA_AI_ADMISSION_MAX_WAITING` | global |
| Own-key concurrency / queue limit | `MINA_AI_USER_ADMISSION_CONCURRENCY` / `MINA_AI_USER_ADMISSION_MAX_WAITING` | per replica, per key |
| Submit on creation | `MINA_TASK_START_ON_CREATE` | per replica |
| Tasks submitted / checked at once | `MINA_TASK_START_CONCURRENCY` / `MINA_TASK_POLL_CONCURRENCY` | per replica |
| Progress check interval / longest wait after failures | `MINA_TASK_POLL_DEFAULT_INTERVAL_SECONDS` / `MINA_TASK_POLL_MAX_INTERVAL_SECONDS` | per task |
| Claim limit per pass, failed check retries, longest task run time | `MINA_TASK_POLL_BATCH_SIZE`, `MINA_TASK_PROVIDER_ERROR_MAX_RETRIES`, `MINA_TASK_MAX_RUNNING_SECONDS` | per replica / per task |

The environment variables are only the defaults. A saved configuration is stored in `system_settings` (key `runtime.tuning`), audited, and replaces every default on every replica: the saving replica applies it at once, other replicas within 15 seconds, or at once when `MINA_REDIS_URL` is set. Restoring defaults removes the saved configuration. The lease, execution and cancellation timeouts and the scheduler cadence (`MINA_SCHEDULER_CRON`) stay environment-only.

Independent script episode targets start up to the current model pool capacity; later targets wait
outside provider admission until a running target finishes. The capacity follows the configured
concurrency and pool slots. Shared admission still enforces the limit across simultaneous batches.
These batch calls use the model's configured `streamTimeoutMs` as their queue budget (one hour by
default), bounded by the generation round deadline. Model first-chunk and idle timers start after
admission. Cancelling a step prevents undispatched targets from starting, and unchanged completed
drafts remain reusable on recovery. Queue timeouts record `failurePhase: queue` and
`requestOutcome: not_sent` separately from failures after a provider request.

### Static Asset Delivery

The container start script is the only thing in front of the browser, so it negotiates
compression itself: text assets (`.js`, `.css`, `.html`, `.json`, `.map`, `.svg`, `.txt`)
above 1 KB are served as brotli or gzip based on `Accept-Encoding`, encoded once per file
and cached for the process lifetime. Fonts, images, and media are already compressed and
are passed through untouched. Every compressible response carries `Vary: Accept-Encoding`,
so a shared cache or proxy in front of the container stays correct.

The web app loads no third-party assets. Fonts are self-hosted from `apps/web/public/fonts`,
and the API reference at `/docs` serves the Scalar bundle from `/docs/standalone.js` instead
of a public CDN, so the whole product renders on a restricted or offline network. Keep it
that way: a stylesheet, font, or script pulled from an external host reintroduces a
single point of failure that is invisible on a fast connection.

The default production shape is same-origin: serve the web app and API together, leave `VITE_API_BASE_URL=/`, and configure each public site origin. The same deployment can be reached through multiple domains; each domain must already have working DNS, TLS, and proxy routing to that deployment. Configure the allowed addresses in **Admin → Access domains** (`/admin/browser-access`). This page supports adding and removing origins, adding the current address, and restoring environment defaults.

For an initial deployment, `MINA_ALLOWED_ORIGIN` accepts a single origin or a comma-separated list:

```dotenv
MINA_ALLOWED_ORIGIN=https://studio.example.com,https://studio.hosting.example
```

Use complete `http://` or `https://` origins, optionally with a port. Paths, query strings, fragments, credentials, and wildcards are rejected. Values are normalized and deduplicated; up to 100 origins are supported. An invalid environment list fails startup instead of silently blocking every WebSocket connection.

Administrator saves persist as `{ "allowedOrigins": [...] }` in `system_settings.config`, under the key `web.browser-access`. This reuses the existing JSONB table without a SQL schema migration. Updates use revision checks and an audit record in the same transaction. A reset clears the override while retaining its revision. The database override replaces the environment list; it is not merged with it.

HTTP CORS and all browser WebSocket endpoints use the same configuration snapshot per request. There is no process cache, so saves apply to new requests and connections across replicas without a restart. Existing WebSocket connections are not forcibly disconnected. Refresh the browser to verify a change; environment-only changes require restarting or redeploying the backend with the new environment.

The browser session cookie is host-scoped, so users sign in separately on each domain; accounts and data remain shared. It is used by media content reads, browser WebSocket upgrades, and logout of the current browser session; ordinary JSON APIs still use bearer authorization. Allowing several site domains does not enable a frontend on one site to share cookies with an API on another. If a future deployment splits the web and API across sites, the cookie `SameSite=None; Secure` policy and CSRF/origin checks must be designed together before enabling cookie-authenticated browser media and WebSocket traffic across origins.

### Full Verification

```bash
bun run check
```

### Import Boundary Check

```bash
bun run check:boundaries
```

This verifies backend contract imports, API/domain layering, and web-to-API package boundaries.

### API Documentation Smoke Check

Verify the API docs endpoints without starting a separate server:

```bash
bun -e "import { createApp } from './apps/api/src/app/create-app.ts'; const app = createApp(); console.log((await app.request('/openapi.json')).status); console.log((await app.request('/docs')).status)"
```

## Database

The API runtime uses PostgreSQL-backed Drizzle repositories for business persistence.

Database command entrypoints live under `apps/api/scripts/db`; reusable schema and connection helpers stay under `apps/api/src/db`.

During active development, sync the current Drizzle schema directly to the configured database without writing migration files:

```bash
bun --filter @mina/api db:push
```

Schema changes live in `apps/api/src/db/schema.ts`. Use `db:push` during active local development after pulling these changes, or generate/apply migrations once the schema is ready for a migration-backed environment.

Nothing applies schema on boot: the runtime image carries no `drizzle-kit`, and
`scripts/docker/start.ts` only serves the build. Schema is applied by hand with
`db:push` from a checkout, after the deployment is up.

Until that has run, a build carrying schema changes may not work at all rather
than merely missing its new features. The administration console is the current
example: the session insert writes `sessions.impersonated_by_user_id` and the
administration user reads select the `users.blocked_*` columns, so an
un-upgraded database rejects every sign-in. Applying the schema is therefore the
first thing to do once the deployment is up, and sign-in is down for that
window. The columns it adds are nullable and the indexes additive, so a rollback
to the previous build still works against an upgraded database. On a populated
database each `CREATE INDEX` briefly takes a write lock on its table.

Screenwriting follows this same development workflow. Tables, indexes, checks, and composite foreign keys are defined in `schema.ts`; the former standalone SQL increment directory and `db:increment` runner have been removed. Its database integration tests generate fresh table definitions from this schema instead of reading SQL files or copying installed tables.

The series workbench and iterative asset model add `episodes`, `story_documents`, `story_document_revisions`, `episode_assets`, and `story_asset_variants`. Existing rows also change shape: `chat_threads.project_id` / `chat_threads.purpose` support project and stage threads; `chat_assistant_runs.document_target` / `chat_assistant_runs.run_intent` persist the landing target and typed generate/revise/fill-gaps/append intent; `episode_assets.variant_id` stores the episode default state; `story_asset_images.variant_id` is required; and `story_assets.production_recipe` remains the editable generation recipe. This is a development-stage schema break, so reset or push the configured development database before opening `/studio/:projectId` or running agent chains. A database still carrying `chain_options` is not compatible with this revision.

The current schema includes security and abuse-prevention state in addition to product data: users and accounts carry `status` and `risk_status`, password credentials carry failed-login counters and `locked_until`, sessions and users persist login/registration source context, and `auth_events` plus `registration_ip_blocks` retain security event evidence. After pulling security schema changes in a development database, run `bun --filter @mina/api db:push` before exercising auth, registration, or upload flows.

Reset Mina-owned development tables and then sync the current schema:

```bash
bun --filter @mina/api db:reset:push
```

Reset also removes the retired `mina_schema_increments` ledger when present. This ledger is not recreated by push. The former one-time update of interrupted development steps is unnecessary after reset because no old execution rows remain.

Create or drop the configured development database itself:

```bash
bun --filter @mina/api db:create
bun --filter @mina/api db:drop
```

Generate Drizzle migrations after the schema is finalized:

```bash
bun --filter @mina/api db:generate
```

Apply migrations to the configured database:

```bash
bun --filter @mina/api db:migrate
```

To test the full migration workflow from an empty database, drop the configured database, recreate it, generate migrations, and apply them:

```bash
bun --filter @mina/api db:migration:test
```

Seed or refresh the platform's default pricing rules:

```bash
bun --filter @mina/api db:seed
```

Agent chain prompt modules are authored as markdown in `apps/api/src/modules/agent/chains/prompt-pack/<locale>/<chainKey>.md`, one file per chain and locale; see the README there for the file format. `prompt-pack:compile` turns them into a generated TypeScript module that the chains import, so the prompts are bundled by `bun run build` and the server never reads markdown at runtime. The compile step runs automatically from `dev`, `build`, `typecheck`, `test`, and `db:seed:prompt-pack`; run it directly with `bun --filter @mina/api prompt-pack:compile` after editing a prompt during a long-lived dev session.

Every account reads these modules through the chain defaults, so no database write is needed to roll out a prompt change. Materializing them as editable rows in Agent settings is optional:

```bash
bun --filter @mina/api db:seed:prompt-pack -- --account-id=<account-id>
bun --filter @mina/api db:seed:prompt-pack -- --dry-run  # report only, no writes
bun --filter @mina/api db:seed:prompt-pack -- --all-accounts
bun --filter @mina/api db:seed:prompt-pack -- --account-id=<account-id> --clear
```

The seed writes one deterministic package per account (`prompt_package_seed_<accountId>`) and activates it, leaving user-created packages alone. Stored rows win over the defaults, so a seeded account stops picking up later markdown edits until the seed is re-run; `--clear` deletes the seeded package and returns the account to the compiled defaults.

The base seed never creates users, accounts, password credentials, sessions, or credit balances. It only inserts or refreshes active pricing rules for image count, video duration/resolution, and default AI chat token usage, and removes obsolete pricing rules owned by the seed. Accounts must be created through registration or an explicit provisioning workflow. Newly registered accounts start with `0` credits and require an explicit billing/top-up path before paid task holds or positive-cost AI usage can succeed.

Billing data lives in `accounts.credit_balance`, `billing_holds`, `billing_top_ups`, and `billing_transactions`. During local development, run `bun --filter @mina/api db:push` after pulling schema changes so the account balance field, hold table, payment top-up table, ledger table, and filtering indexes exist before creating tasks. Hold operation keys are account-scoped; repository lookups and uniqueness must always include `account_id` with `operation_key`. Billing transaction filters use indexed columns (`account_id`, `type`, `source_type`, `task_kind`, `provider`, `model`, `billing_metric`, `created_at`, `id`), including common `source_type + type + metric + model` AI token screening and task `task_kind + provider/model` screening paths, so operational bill searches should use `/api/billing/transactions` query parameters instead of ad hoc JSON metadata scans. The ledger API orders and paginates by `(created_at, id)` to avoid skipping rows created in the same timestamp bucket, and accepts `createdFrom`/`createdTo` ISO timestamps for date-range filtering. `GET /api/billing/trend` is the supported dashboard aggregate for `7d`, `30d`, and `3mo`; it uses the same account/date index path, groups ledger rows by UTC day, subtracts task refunds from daily spend, and does not scan metadata JSON. Use `GET /api/billing/transactions/:id` for detail views instead of expanding every list row: AI token usage is available from ledger metadata, and task charges hydrate the task config/cost plus `workflow_run_node_tasks` canvas runtime link so users can trace the bill to a workflow, run, node, and generation parameters.

AI chat token billing is not best-effort. `LlmTraceService` attempts to write the debug trace and, for successful calls with token usage and a positive price, charges the ledger with a stable idempotency key derived from the assistant run, message, step, attempt, configured provider, model, and call start time. The configured provider comes from `MINA_AI_PROVIDER_NAME` and defaults to `mina-ai`, so provider/model-specific AI token pricing and bill filters use the same dimension users see in the trace. A trace write failure is logged and ignored without making the call free; a zero-cost pricing rule skips the ledger write; a positive billing write failure raises `AI_BILLING_FAILED` and the assistant run is persisted as failed instead of storing a free successful answer.

Task list data is also performance-sensitive. `GET /api/tasks` is the supported task-screening endpoint and must stay bounded by `limit` plus cursor pagination. It filters on structured task columns (`account_id`, `kind`, `status`, `provider`, `model`, `created_at`, `id`) with indexes for the single-dimension filters, `kind + status`, `kind + provider`, the common `kind + model` path, the full `kind + provider + model` path, and status-qualified `kind + status + model/provider + model` screening. Do not build operational task screening by loading all account tasks and filtering in memory.

Projects overview is a workspace resource board, not a screening endpoint. It returns summaries for projects and canvases, not workflow definitions. Keep its queries backed by account/deleted/updated indexes and keep ungrouped-workflow detection in SQL (`NOT EXISTS` over `project_workflows`) rather than materializing every member workflow id in application memory.

Chat thread history is also bounded. `GET /api/chat/threads` accepts `limit` and `cursor`, filters by account plus optional workflow, and pages by `(updated_at, id)` using the `chat_threads` account/status/workflow indexes. Keep thread history menus on incremental loading instead of fetching all active workflow conversations.

Workflow run history is bounded for the same reason. `GET /api/workflows/:id/runs` accepts `limit` and `cursor`, pages by `(created_at, id)`, and uses the `workflow_runs_workflow_created_idx` index before hydrating run snapshots, edges, node states, and dependencies.

Workflow node task history is bounded as well. `GET /api/workflows/:id/nodes/:nodeId/tasks` accepts `limit` and `cursor`, pages over `workflow_run_node_tasks(workflow_id, node_id, created_at, id)`, and hydrates only the selected page's tasks. Keep the canvas task history rail on incremental loading; do not fetch all historical node tasks for a long-lived workflow node.

New environments receive text asset support through `bun --filter @mina/api db:push`. Populated environments such as canary require a reviewed one-off upgrade outside Git: back up the affected asset tables, then transactionally add `asset_library_items.text_content`, drop the `media_object_id` NOT NULL requirement, and add the exclusive content constraint defined in `schema.ts`. Check that every original row, key, and index is unchanged before committing. Do not run a broad `db:push` against canary as part of this upgrade. Missing image/video style system tags are added by the normal account-scoped tag initialization; no business data backfill is required.

Asset Library grids must use the cursor-paged `GET /api/assets` response all the way through the web route. The first page may include compact folder data for navigation, but asset cards are incrementally loaded by cursor so older reusable media remains reachable without an unbounded initial request. Source-project filter candidates must come from the bounded `GET /api/assets/source-projects` aggregate instead of being derived from whichever asset cards are currently loaded.

Story assets are a deliberate exception to ordinary history pagination: project/workflow asset boards and agent manifests need the complete current scope so counts, references, variant state, and LLM `@ref`/`@var_` resolution remain coherent. Keep this read path indexed instead of paginated by default: `story_assets(account_id, scope_type, scope_id, deleted_at, asset_type, name, id)` for the parent list, `story_asset_variants(account_id, story_asset_id, deleted_at, is_default, state_key)` for state hydration, relation indexes on active image/voice rows, and active variant-scoped media uniqueness so retrying image or voice binding cannot create duplicate manifest references.

When a standalone workflow is added to a project or a project is created from existing workflows, `ProjectsService` invokes the story-asset scope migrator so workflow-scoped assets move into the project scope as part of the same business operation. The move reports ref-key rewrites, rolls back completed asset moves on failure, and project membership creation is compensated only after those asset moves have been restored. If asset rollback itself fails, the project is left visible with its memberships so moved assets do not become stranded under a deleted project scope. Do not make the web client responsible for this consistency rule; frontend mutations should only invalidate affected `canvasAssetScopeKeys.scope(workflowId)` queries so cached 30-second scope lookups refresh after membership changes.

Run PostgreSQL-backed repository concurrency tests against a disposable database:

```bash
MINA_POSTGRES_TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/mina_test bun --filter @mina/api test ./src/modules/workflows/repositories/drizzle-workflow-repositories.integration.test.ts
```

The test creates and drops an isolated schema inside the configured database.

Run Playwright E2E only against a disposable database. The E2E suite registers users and creates workflow/media records, so `MINA_E2E_DATABASE_URL` is required and is mapped to the API server's `MINA_DATABASE_URL` by `playwright.config.ts`; the scheduler is forced off for that API process.

```bash
MINA_E2E_DATABASE_URL=postgres://postgres:postgres@localhost:5432/mina_e2e bun run test:e2e
```

Use `MINA_E2E_API_PORT` and `MINA_E2E_WEB_PORT` when the default `3001/3000` ports are occupied. Playwright maps the web port to Vite's `MINA_WEB_PORT` and the API port to both the API server and the web dev proxy.

Playwright collects only the browser workflow canvas and visual smoke suites (`tests/workflow-canvas.spec.ts`, `tests/visual-smoke.spec.ts`). Other files under `tests/` are Bun/contract checks and should continue to run through their owning package scripts or direct `bun test` commands.

Component harness suites need no database: they mount production components on a Vite page under `apps/web/src/test-harnesses/*` and mock HTTP with `page.route`. Run one with its own config, for example:

```bash
bunx playwright test --config playwright.series-studio-ui.config.ts   # script import dialog
bunx playwright test --config playwright.screenwriting-ui.config.ts   # script workbench and library
bunx playwright test --config playwright.admin-ui.config.ts           # administration rail and task media
```

## Operational Notes

1. The web app proxies `/api/*` to the local Bun API during development.
2. In production, prefer the same-origin container path with `VITE_API_BASE_URL=/`. Split-origin deployments need an explicit cookie and CSRF/origin policy before they can rely on browser session cookies for media or WebSocket requests.
3. `POST /api/auth/register` and `POST /api/auth/login` use the PostgreSQL-backed accounts repository. OAuth tables are present in the Drizzle schema, but OAuth runtime flows are not implemented yet.
4. The task/workflow core uses Drizzle repositories for tasks, media objects, pricing rules, workflow definitions, workflow runs, node states, node task links, and lifecycle events.
5. The asset library stores catalog, folder, tag, and source-snapshot rows over existing `media_objects`; deleting an asset library item does not delete the underlying media object.
6. Set `MINA_SCHEDULER_ENABLED=true` to run the Croner-backed task starter, async task poller, and workflow reconciler in the API process. A future standalone worker can run the same service loop.
7. `POST /api/tasks` creates a standalone `queued` task and returns immediately. Use `GET /api/tasks/:id` for status and `GET /api/tasks/:id/resources` for persisted input/output resources.
8. Workflow runs create and link node tasks, then rely on the scheduler/worker path to start providers and reconcile nodes from task status. Workflow creation does not block on provider execution.
9. Async providers return `pending`, `succeeded`, `failed`, or `cancelled` when polled. Pending tasks remain `running` and are retried after `MINA_TASK_POLL_DEFAULT_INTERVAL_SECONDS` or the provider-specific delay.
10. Each scheduler tick also sweeps tasks still `running` past `expires_at` and fails them. The async polling claim requires a provider task id, so a sync task whose process died mid provider call is reachable by no other claim query; without the sweep it would hold its credit reservation forever and its canvas node would never stop showing progress. Lower `MINA_TASK_MAX_RUNNING_SECONDS` to reclaim such tasks sooner.
11. Settled task statuses are pushed to workflow event subscribers one task at a time, as each task settles, not once per claimed batch. Scheduler phases are isolated, so a failing phase no longer skips the phases after it.
12. Task lifecycle events are recorded in `task_events`; workflow run and node lifecycle events are recorded in `workflow_run_events`.
13. Object storage keys are account-scoped under `users/{accountId}/...`; use `MINA_STORAGE_DRIVER=s3` plus the S3 variables for S3-compatible providers.


### 自由剧本工作台开发重置

工作台方法包与运行模型已升级 v3，不使用兼容 SQL。需要清空剧本开发数据并同步最终结构时执行：

```bash
bun --filter @mina/api db:reset:script-workbench
```

此命令删除工作台开发数据并重建表，仅处理明确列出的剧本工作台/废弃表；保留账户、项目、制作工作室 `script_batches` 及其他业务表。有外部依赖时拒绝重置，不使用 CASCADE。默认方法下次访问时按账户初始化。不要用全库 reset 代替此命令。架构与验证见 [自由创作说明](design/script-workbench-validation/18-free-creation.md)。

Audit legacy scripts with missing method bindings first (dry-run by default):

```bash
bun --filter @mina/api db:upgrade:script-method-bindings
```

After reviewing the candidate count and pausing writers, apply the backfill explicitly:

```bash
bun --filter @mina/api db:upgrade:script-method-bindings --execute
```

## Live platform AI configuration

Before running the account/administration redesign against an existing database, run
`bun run db:upgrade:system-settings` from `apps/api`. This additive command creates the
`system_settings` table without changing users or importing environment secrets. It is
also available in the container image.

Administrators can configure Google, Volcengine and the OpenAI-compatible language service
under **Administration → AI service configuration**. Environment values remain the default
until a provider override is saved; saved empty keys intentionally disable the corresponding
key instead of falling back. **Restore environment defaults** removes the override while
preserving a concurrency revision. New provider requests and new LLM execution bindings use
the committed settings across replicas without restarting. In-flight requests keep their
current configuration, and changing provider accounts may affect polling existing operations.

Saving secrets requires the existing `MINA_SECRET_ENCRYPTION_KEY_CURRENT_VERSION` and
`MINA_SECRET_ENCRYPTION_KEYS` keyring. Back up this keyring with the database and retain old
key versions while encrypted records use them. Database connection, encryption master keys,
server bootstrap and storage configuration remain environment-owned. Details and HTTP
contracts are in [account and administration design](design/account-administration/README.md).

### Silent story asset image synchronization schema

Before starting the changed API, run `bun --filter @mina/api db:upgrade:story-asset-image-sync`, or initialize a fresh development database through `db:push`. The transactional, repeatable installer adds private image-sync work, manual-selection fences and automatic image ownership. It drops the superseded development tables `asset_publications` and `task_completion_events`; there is no history backfill. Recovery is independent of `MINA_SCHEDULER_ENABLED` and drains during shutdown. Terminal records default to seven days, while active work and latest ordering fences are retained. No new historical-image expiry is introduced. See [the design](design/story-asset-image-sync.md).

## Bulk membership grants

Before deploying bulk membership grants to an existing database, run `bun run db:upgrade:membership-imports` from `apps/api`. The repeatable upgrade only creates the two grant batch tables and their indexes/constraints. Fresh databases get them through `db:push`. See [Bulk membership grants](design/membership-imports.md) for the workbook contract and retry behavior.

### Agent Plaza execution rollout

1. Back up the database and stop older processes that can accept approvals, start work or claim jobs. On an existing database, run `bun --filter @mina/api db:upgrade:agent-plaza` with the target `MINA_DATABASE_URL` before starting the updated API. This repeatable upgrade includes the execution migration. On an installation with the previous Plaza schema already in place, `bun --filter @mina/api db:upgrade:agent-execution` runs just the execution migration. Fresh databases use `db:push`.
2. **The upgrade also changes open approvals.** It closes legacy approvals without a plan for `generate_shot_videos`, `generate_asset_images`, `edit_asset_image` and `render_final_cut` with a request for a new quote. Accepted work retains its original references. Do not reconstruct approvals from the current canvas.
3. Start the updated API, scheduler, agent, workflow and task workers with the same configuration. The bundled Docker image sets `NODE_ENV=production`. Without `MINA_AGENT_EXECUTION_ROLLOUT`, production and test decline new plans and development enables all three tools. An explicit `{}` disables new plans in every environment. Update the web client before piloting. For one account, set `MINA_AGENT_EXECUTION_ROLLOUT` to `{"generate_asset_images":{"mode":"active","accounts":["ACCOUNT_ID"],"percent":0},"generate_shot_videos":{"mode":"active","accounts":["ACCOUNT_ID"],"percent":0},"render_final_cut":{"mode":"active","accounts":["ACCOUNT_ID"],"percent":0}}`. Use the same internal account ID in all three places and restart the participating processes. An active rule without an account list or percentage enables **all accounts**. An unlisted tool stays disabled. Image edits need the image generation rule for rendering. [The review and recovery checklist](design/agent-plaza/43-production-reviews.md) covers existing sessions and partial plans.
4. Use `bun --filter @mina/api agent:execution-report ACCOUNT_ID SESSION_ID` with an authorized read-only database connection for a scoped report. To stop new confirmations and outstanding admissions for a tool, set its mode to `suspended` on all participants. Keep receipt reconciliation running. A rollback must understand the new execution constraints. Keep the tables and indexes. See the [rollout and verification checklist](design/agent-plaza/42-execution-rollout.md).

The scheduler needs `ffmpeg` and `ffprobe` for the final cut. The API image includes both. From a prepared checkout, `python3 scripts/test-offline.py --agent-ui light` runs the fixture UI suite without model credentials or external network access.
