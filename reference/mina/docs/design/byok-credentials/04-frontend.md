# 04 — Frontend

## 1. Information architecture

The account area adds one entry, **AI credentials**, alongside profile, password, settings, storage and billing. The implementation uses the existing `AccountPageShell`; the global sidebar remains owned by `app-shell.tsx`.

An admin-only **AI platform** entry links to `/account/platform-ai`. Hiding the navigation item is convenience only; the API enforces the global `admin` role.

## 2. Account credential page

`/account/ai-credentials` loads one overview:

```ts
interface AiCredentialOverview {
  items: AiCredential[]
  settings: Record<AiCapability, AiCapabilitySetting>
  platform: PublicAiPlatformSettings
}
```

`platform.byokEnabled` is the UI exposure gate. Credential and platform-control navigation remain hidden until it is true; a direct disabled credential API request still returns the backend feature-disabled error.

The page renders three capability cards: image, video and LLM. Each card shows:

- effective source and billing label;
- selected credential label/provider;
- masked key preview only;
- verification status, last use and safe error code;
- create, edit, verify, activate, retire and revoke actions as permitted;
- platform-disabled explanation when `source=system` cannot run.

There is no assertion that an account can never be missing a binding. Missing and invalid states are first-class UI states.

## 3. Provider-specific forms

The form follows the contracts' discriminated union.

### Google image/video

- label;
- capability;
- API key;
- optional Mina registry model allowlist;
- no editable base URL.

### Volcengine image/video

- label;
- capability;
- API key;
- allowed Mina models;
- per-model Ark model/deployment mapping;
- no editable base URL.

### OpenAI-compatible LLM

- label;
- HTTPS base URL;
- API key;
- required main model;
- optional fast and judge models;
- explicit “supports structured output” declaration with compatibility warning.

The inline credential editor never pre-fills an API key. A label-only save sends no version payload. Changing the key or the endpoint requires key re-entry; changing models or other config keeps the saved key. Either creates a new version.

## 4. Atomic save and activation

Creating the first credential defaults to `activate=true`, but the choice remains visible. “Save and enable” is one backend transaction; the UI does not create then issue a separate settings mutation.

Retiring the selected credential requires a modal that chooses either:

- a compatible replacement; or
- an explicit system selection.

If system credentials are disabled and there is no replacement, retirement is blocked. This avoids silent fallback and avoids persisting an impossible `source=user` with no credential.

Revocation is visually stronger than retirement. It warns that queued/running work pinned to that version can fail.

## 5. Secret handling in the browser

- API responses never contain the secret.
- The API-key input uses password semantics and is excluded from persisted query data. Secret-bearing mutations use zero mutation-cache retention and explicitly reset after completion.
- After a successful mutation, the input and component-local state are cleared immediately.
- Error UI uses classified safe codes; it never renders raw upstream bodies.
- Copy buttons exist only for public identifiers or masked previews, never for secrets.

## 6. Query keys and invalidation

```ts
export const accountKeys = {
  aiCredentials: () => ['account', 'ai-credentials'] as const,
  aiPlatform: () => ['account', 'ai-platform'] as const,
}
```

Any create, rotate, activate, retire, revoke or successful verification invalidates:

- credential overview;
- task model catalog;
- task cost estimates;
- generation profile/default-model queries;
- public platform capability state when relevant.

Mutation payloads containing `apiKey` are never stored as optimistic query data.

Label-only edits do not require a key. Editing endpoint/model policy or rotating a key creates a new immutable version. Only a changed address (or a rotated key) needs the API key typed again; a model change sends the version without a key and the server keeps the saved one. The UI never attempts to reconstruct a secret from a masked read.

## 7. Billing display

`TaskModelDescriptor.billingMode` and `TaskCostEstimate.billingMode` drive copy:

| Billing mode | UI |
|---|---|
| `platform_credit` | estimated Mina credits and current balance behavior |
| `byok` | zero Mina credits; “Your provider bills this key” |

The frontend does not derive billing mode from provider names or the existence of credential rows.

When global credit billing is disabled:

- hide credit balance and billing-history navigation;
- preserve storage usage, storage settings and storage links;
- render a storage-only sidebar card rather than removing the whole current card;
- avoid a flash of billing UI by loading the lightweight public platform setting with the authenticated shell bootstrap/query.

## 8. Platform admin page

`/account/platform-ai` shows:

- current system-credential state and revision;
- missing and invalid account counts per capability;
- active system-bound task count;
- the effect on existing queued system tasks;
- last update time when the source is database.

Disable flow:

1. Load readiness preview.
2. Show per-capability impact, not a single ambiguous total.
3. Submit `expectedRevision`.
4. On 409, reload preview and require a new confirmation.
5. `force=true` is an explicit secondary admin action, never the default.

Ordinary users can read effective public flags but cannot read account counts or write settings.

## 9. Routing and navigation

Authenticated shell rendering filters account navigation so billing, AI credentials and admin items depend on platform state and role.

New file routes:

```text
/account/ai-credentials
/account/platform-ai
```

The generated route tree is regenerated by the existing web scripts.

## 10. Errors and localization

New configuration errors cover missing, invalid, retired, revoked, provider/model mismatch, endpoint rejection, feature disabled, platform disabled, rate limit, settings conflict and readiness conflict.

`packages/i18n/src/api-errors.ts` must update all three layers used by the project: allowed message keys, message-key mappings and error-code mappings. English and Simplified Chinese catalog entries are added together.

Existing provider authentication failure copy remains in use for real 401/403 responses. Credential-management errors expose stable localized codes without exposing the internal version ID.

## 11. Frontend tests

- create and save-and-enable submits one mutation;
- a returned credential never populates the key field;
- label-only edit sends no version payload;
- retire requires replacement/system choice;
- platform-disabled and missing states render accurately;
- query invalidation includes models, estimates and generation profiles;
- BYOK estimates show provider billing and zero Mina credits;
- storage remains visible while billing is hidden;
- admin revision conflict forces readiness refresh.

The repository already runs web tests through `apps/web/package.json` and the root Turbo test pipeline; no special claim or manual-only test path is needed.
