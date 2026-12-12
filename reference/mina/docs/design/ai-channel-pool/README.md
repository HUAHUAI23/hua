# AI Channel Pools and Traffic Splitting

> Date: 2026-10-08
> Status: implemented
> Scope: several keys / endpoints per provider on the platform and per account (号池), weighted traffic splitting per model, health-aware failover — for media tasks and language models alike

## What it does

| Before | Now |
|---|---|
| The platform had exactly one key + one endpoint per provider (`ai.google`, `ai.volcengine`, …). | The platform has any number of **channels** per provider. Each is one upstream: endpoint + key + which models it serves + how it renames them. |
| An account bound **one** credential per capability; a Volcengine image key made every Google image model unavailable. | An account's capability uses **all** its active connections. A request goes only to the connections that can serve that model, so a Google key and a Volcengine key together unlock both families. |
| No load balancing, no failover. | Requests are split by **weight** (e.g. seedream 60 % relay A / 20 % relay B / 20 % official). A channel that rejects a request is skipped and the next one is tried, as long as the rejection proves nothing was generated. |

Vocabulary used in code and UI:

| Term | UI (zh) | Meaning |
|---|---|---|
| channel | 连接 (both pages) | One address and one key you can send a request to. A platform channel or a BYOK credential; the UI calls both a connection. Each belongs to an upstream (渠道: the vendor or a relay), see [ai-upstreams](../ai-upstreams/README.md). |
| pool | 号池 | The channels a scope (platform, or one account) can use for one capability. |
| weight / split | 比例 / 分流 | Relative share of traffic. `0` means **standby** (备用): used only when no weighted channel is available. |
| route | 路由 | The ordered list of channels one request will try. |

## Layers

```
            ┌──────────────── request (task start / model call) ────────────────┐
            │                                                                    │
  PlatformChannelDirectory          AccountAiCredentialResolver                  │
  (admin channels + per-model        (account's active credentials,              │
   weight overrides, cached)          weight on each credential)                 │
            │                                   │                                │
            └──────────── candidates for (provider, model) ──────────────────────┤
                                     │                                           │
                              RoutePlanner  ◄── ChannelHealth (circuit breaker)   │
                         (smooth weighted round   memory, + Redis broadcast      │
                          robin + health order)                                  │
                                     │                                           │
                         ordered attempts [a, b, standby…]                       │
                                     │                                           │
         media: ProviderRouter.start tries in order        llm: RoutedLanguageModel│
         and records the accepting channel on the          tries in order before   │
         receipt; poll/cancel reuse that channel            the first stream byte  │
                                     │                                           │
                              RouteTelemetry (memory, or Redis counters)          │
```

The kernel (`apps/api/src/modules/ai-routing/`) knows nothing about providers or credentials: it orders ids by weight and health. The two pool sources and the two call paths are adapters around it.

## Data model

Data is disposable in this stage; shipped with `db:push`, no migration.

### Platform

`platform_ai_channels`

| Column | Notes |
|---|---|
| `provider` | `google` / `volcengine` / `openai` / `llm` (the system provider ids). |
| `name`, `position` | Display; `position` also orders standby channels. |
| `base_url` | Empty = the provider's official address (media only; LLM requires one). |
| `secret` | Sealed `{ apiKey }`, AAD `platform-ai-channel:<id>`. Never returned; `key_preview` is. |
| `models` | Platform model ids this channel serves. `[]` = every model of the provider. Replaces the old per-capability endpoints and per-model keys: a key that only serves Seedance is a channel with `models = [seedance…]`. |
| `model_aliases` | Platform id → upstream name, for relays that rename models. |
| `weight` | 0–1000, default 100. Default share for every model the channel serves. `0` = standby. |
| `enabled` | Paused channels take no traffic and are not planned. |
| `last_error_code`, `last_error_at`, `last_success_at` | Durable status, written at most once a minute per channel and replica. |
| `deleted_at` | Soft delete: a task that already submitted to the channel still polls it. |

`platform_ai_model_routes (provider, model, channel_id, weight)` — an optional per-model override. When a model has rows, they are its whole split: a channel serving the model but missing from the rows gets `0` (standby). Deleting the rows returns the model to the channels' default weights ("跟随默认"). Deleting a channel removes its rows, and a split left with no positive weight is dropped with them rather than kept as an all-standby split.

`system_settings` rows `ai.<provider>` keep only **service** settings: enabled model lists, request timeout, LLM tiers (chat/main/fast/judge), provider name, structured-output mode and limits. Endpoint, keys and aliases moved to channels — one value, one place.

**Environment bootstrap.** Only the language service has one: until its first channel is saved it uses a read-only `env:llm` channel built from `MINA_AI_*`. Image and video providers have no environment configuration — every channel, including one that serves a single model with its own key, is stored from the console.

### Account (BYOK)

- `ai_provider_credentials.weight` (0–1000, default 100) — the credential's share inside its capability pool.
- `account_ai_capability_settings` keeps `source` (`system` | `user`) and `revision`; `credential_id` is gone. `source = user` means "use my connections".
- Pool membership is derived, never stored: active credentials of the capability whose current version is neither revoked nor invalid. Archiving a connection removes it from the pool; a 401 marks the version invalid and removes it too.
- A connection serves a model when its provider matches and its allowed-model list is empty or contains the model.

## Routing rules

1. **Candidates** — channels of the scope that serve `(provider, model)`, enabled and usable.
2. **Order** — among available weighted candidates, the first is picked by **smooth weighted round robin** (nginx SWRR); the remaining weighted candidates follow by weight, then standby (weight `0`) in position order, then channels currently cooling down, soonest-recovering first. SWRR is per replica: each replica alone produces the configured proportions, so their sum does too, without coordination. Exact 60/20/20 over every 5 requests rather than "on average".
3. **Failover** is safe only when the previous attempt provably created nothing:

| Outcome of an attempt | Try the next channel? | Health |
|---|---|---|
| `ProviderRequestNotSentError` (not configured, …) | yes | unavailable |
| HTTP 401 / 403 | yes | auth (long cooldown) |
| HTTP 404 (the relay lacks the model) | yes | not found (long cooldown) |
| HTTP 408 / 429 / 5xx answered by the provider | yes | rate limited / unavailable |
| HTTP 400 / 413 / 422 (the request itself) | no — another channel would reject it too | — |
| timeout, connection reset, any unknown outcome | **no** — the provider may be generating and billing | — |
| request too large | no | — |

   This matches the task receipt rule ("an HTTP answer at submission means the provider did not accept it"), so failover never creates a second paid generation. Language models fail over only before the first streamed byte reaches the caller.

4. **Health** — `ChannelHealth` is a circuit breaker per channel. Consecutive failures open it for a cooldown: rate limit `Retry-After` or 30 s doubling, unavailable 15 s doubling (cap 5 min), auth / not-found 10 min. When the cooldown ends the next request is the probe; a success closes it. A channel in cooldown is still tried last, so a burst of errors on every channel degrades to "try anyway" instead of "fail without asking".

## Memory or Redis

Nothing in routing requires Redis; with `MINA_REDIS_URL` set, replicas share what is worth sharing.

| State | Without Redis | With Redis |
|---|---|---|
| SWRR position | per replica (correct in aggregate) | same — no coordination needed |
| Health / cooldowns | per replica | each transition is broadcast on the bridge (`ai-route-health`), so a key that just failed on one replica is skipped by all |
| Channel configuration | cached ≤10 s per replica, dropped at once on the saving replica | the save is announced (`ai-route-config`) and every replica reloads |
| Traffic statistics (admin) | rolling hour on the replica that answers | shared per-minute counters (`HINCRBY`, 2 h expiry), so the console shows the whole fleet |

The hot path never waits on Redis: health is read from memory, statistics are fire-and-forget.

## Media tasks

- **Creation** decides only the billing source (`system` / `user`) and checks that the pool has a channel for the model. It no longer pins a key.
- **Start** (`ProviderRouter.start`) plans the route, tries channels in order under the failover table, and returns the accepting channel as `result.route`. The receipt stores it with the result; `resumeReceipt` copies it onto the task binding, so every later write keeps `tasks.platform_channel_id` / `tasks.credential_version_id` and poll / cancel talk to the same upstream that holds the external task id.
- A failed final attempt carries the channel it ended on in its diagnostics.

## Language models

- A pool for one logical model becomes one `RoutedLanguageModel` (AI SDK `LanguageModelV3`). Each `doGenerate` / `doStream` plans a route and delegates to that channel's model; errors thrown before a stream is returned are classified by the table above.
- Platform pools route a logical model id (`chatModel`, `mainModel`, …) to the channels that serve it, applying each channel's alias. Account pools route a tier: each connection answers with its own chat / main / fast / judge model.
- **Tiers by workspace** (2026-10-12): `chat` is the canvas and production studio assistant, which looks at images; `main` / `fast` / `judge` are the script workbench, which only works with text. A connection's `chatModel` is optional and falls back to `mainModel`, so a connection saved before keeps one model for both. A 蘑菇云 bundle fills each from the relay's default (`deepseek-v4.1-flash`, which also reads images) on its own, so a text-only script model never becomes the canvas model by accident. The settings forms show them as 「画布与制片工作台」 and 「剧本工作台」 (`components/settings/language-model-uses.tsx`); the connection test asks both models when they differ.
- Admission stays per pool (`concurrencyKey`) and gets one slot multiple per weighted channel (`acquire(key, { slots })`), so adding a channel adds capacity.
- Structured output uses the strictest mode every member supports.
- Runs no longer pin a credential version; each call records the version (account) or channel (platform) it used in `diagnostics.route`.

## Administration and account UI

- **Admin → AI 服务**: per provider, three sections — 连接 (channels with status, share, last-hour traffic, enable switch, test), 分流 (each enabled model's split as a bar; 调整 opens the split editor; 跟随连接比例 / 单独设置), 服务设置 (enabled models, timeout, LLM tiers and limits).
- **Account → AI 服务**: each capability is a segmented control 平台 AI / 我的连接. With 我的连接 the row shows the pool bar and 调整分流. Connections show their share and live status.
- The split editor is one shared component: weights as steppers, the resulting percentages live beside them and as a bar, `0` labelled 备用.

## Verification

- Kernel unit tests: SWRR proportions, health backoff and bridge sharing, failover classification, telemetry in memory and Redis (`routing-kernel.test.ts`).
- Media routing against fake channels: exact 6/2/2 split, failover on 503, none on 400 or timeouts, per-model override and standby, pinned polling after deletion, environment bootstrap (`media-routing.test.ts`). LLM failover through the real AI SDK (`ai-chat-provider.test.ts`).
- PostgreSQL: channel store, splits, account pool updates and the delete/choose race (`channel-pools.integration.test.ts`, run with `scripts/test-offline.py`).
- End to end (2026-10-08, local API + web, throwaway database, local mock relays): channels added in the console routed real tasks 3:1 after the failing heavy relay was tried once and cooled down; a per-model override split 1:1; every task recorded its accepting channel. With Redis and two replicas, a cooldown on one replica was honoured by the other, a channel paused on one replica stopped receiving traffic on the other at once, and both reported the same cluster traffic.

## Code map

| Area | Files |
|---|---|
| Kernel | `modules/ai-routing/route-planner.ts`, `weighted-rotation.ts`, `channel-health.ts`, `route-telemetry.ts`, `failover.ts` |
| Platform channels | `modules/ai-routing/platform-channels.*`, `platform-channel-directory.ts` |
| Media path | `modules/tasks/routing/provider-router.ts`, `modules/tasks/routing/channel-selector.ts`, `lifecycle.ts` (`resumeReceipt`); upstreams and formats in [ai-upstreams](../ai-upstreams/README.md) |
| LLM path | `lib/ai/routed-language-model.ts`, `modules/ai-routing/llm-pool.ts`, chat / script factories |
| Account pool | `modules/ai-credentials/credential-resolver.ts` (`pool`, `describe`) |
| UI | `features/admin/components/admin-ai-services-panel.tsx` + `ai-channels/*`, `features/account/components/ai-credentials-panel.tsx`, `components/settings/traffic-split-editor.tsx` |
