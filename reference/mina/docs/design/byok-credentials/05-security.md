# 05 — Security

BYOK stores third-party secrets and can send authenticated traffic to a user-selected LLM endpoint. Encryption, tenant isolation, outbound controls, audit and emergency revocation are release gates.

## 1. Threat model

| Threat | Required control |
|---|---|
| Database read exposes provider keys | AES-256-GCM envelope encryption; keys live outside the database |
| Ciphertext row copied across tenant/version | AAD binds account, logical credential and immutable version |
| Credential/version ID guessing | every read resolves expected account, capability and provider |
| Public response or log leaks key | write-only input, masked preview, structured allowlist logging |
| Custom LLM URL reaches internal services | HTTPS/public-address endpoint policy plus hardened transport |
| DNS changes after validation | validate at each call and bind/verify the actual remote address |
| Redirect reaches private host | automatic redirects disabled; every allowed hop revalidated |
| User key silently falls back to Mina | resolver has no fallback branch |
| BYOK still charges platform credit | source-derived billing and ledger-negative tests |
| Platform shutdown remains stale on one instance | strong setting read before every system-key outbound call |
| Authentication errors cause retry storm | 401/403 terminal classification and invalid-version status |

## 2. Encryption and keyring

Secrets use AES-256-GCM with a fresh 96-bit IV per write.

```ts
interface SecretBox {
  seal(plaintext: string, aad: string): SealedSecret
  open(sealed: SealedSecret, aad: string): string
}
```

AAD:

```text
accountId:credentialId:credentialVersionId
```

The environment supplies an explicit versioned keyring and current version. Startup fails when BYOK is enabled and:

- the current version is missing;
- any key is not exactly 32 decoded bytes;
- versions are duplicated or malformed;
- no keyring is configured.

Rotation procedure:

1. Add the new key and set it current.
2. New credential versions use the new key.
3. Re-encrypt old version envelopes with the same AAD in bounded batches.
4. Audit the number of rows remaining on each key version.
5. Remove an old key only when the remaining count is zero or secrets were intentionally shredded.

No plaintext or keyring value is emitted in readiness, health responses or logs.

## 3. Authorization and tenancy

Account credential routes use the authenticated account. Admin platform writes additionally require global `user.role === admin`.

Repository/service methods accept explicit expected identity:

```ts
getPinnedVersion({
  accountId,
  capability,
  provider,
  versionId,
})
```

The query joins version → logical credential and filters all expected fields before decryption. A caller cannot fetch a version and validate ownership afterward.

Collaborator operations resolve the durable resource owner. Audit records both actor user and billable owner account.

## 4. Endpoint policy

Google and Volcengine do not accept a user base URL in this release. Their clients use fixed, code-owned HTTPS endpoints.

OpenAI-compatible LLM endpoints must satisfy:

- `https:` in production;
- no username, password, query string or fragment;
- hostname rather than an unreviewed raw private/reserved IP;
- allowed port policy, defaulting to 443;
- normalized path with provider client endpoints appended safely;
- every resolved IPv4/IPv6 address is public and globally routable.

Rejected ranges include loopback, private, link-local, carrier-grade NAT, multicast, documentation, benchmark, transition/NAT64 and other special-use networks. IPv4-mapped IPv6 is normalized before classification; native IPv6 is restricted to globally routable unicast space with documented/reserved subranges removed.

String validation at credential write time is only early feedback. The same policy is applied during verification and every runtime request.

## 5. Hardened outbound transport

All custom-endpoint traffic passes through one transport abstraction:

```ts
interface CredentialHttpTransport {
  request(input: SafeCredentialRequest): Promise<SafeCredentialResponse>
}
```

Required behavior:

- resolve and validate DNS asynchronously;
- ensure the connection's remote address is one of the validated public addresses, or route through an egress proxy enforcing the same policy;
- use `redirect: manual`; revalidate any explicitly followed Location;
- apply one overall deadline across DNS resolution, connect and response streaming, plus caller cancellation;
- cap request body and stream response bytes before buffering;
- allow only required methods and safe headers, discarding caller-supplied Host, content-length and hop-by-hop/proxy headers;
- remove Authorization/API-key headers from errors and telemetry.

Provider factories may wrap this transport but may not call a custom user URL through raw global `fetch`.

## 6. Verification semantics

Verification is version-specific and never updates a different current version if rotation races with the request.

- LLM: endpoint policy plus an authenticated model-discovery request with a response cap. This verifies reachability/authentication only, not structured-output behavior.
- Google/Volcengine: authenticated model-list verification through the fixed official endpoint; discovered model identifiers are normalized and bounded before returning.
- Any real provider success can transition `unverified -> verified`.
- User-key 401/403 transitions the exact version to `invalid`.
- A new immutable version always starts `unverified` and clears the previous error state.

Verification uses recent audit events for distributed rate limits per account and credential. An advisory-locked transaction reserves one attempt before the provider request; completion updates that same row. A crashed attempt remains failed and consumes its slot.

## 7. Audit

Audit events cover:

- credential create and label update;
- version rotation;
- reserved verification attempts and their eventual success/failure;
- activate/source change;
- retire/revoke;
- successful platform writes, including whether readiness was forced.

Allowed metadata includes capability, provider, source, safe error code, setting revision and boolean force flag. It never includes API keys, ciphertext, auth tags, Authorization headers, raw request bodies, raw upstream bodies or complete custom URLs with query strings.

Audit failure before a management mutation aborts when atomicity is required. The platform-switch CAS and audit insert share one transaction. Usage-status observer failure after an external provider result is best-effort and cannot change the provider outcome.

## 8. Logging and error handling

The current request logger does not log request bodies, which must remain true. Regression tests assert that credential routes do not add body logging.

Safe errors expose stable codes and generic messages. Internal logs may include credential logical ID/version ID because they are server-only identifiers, but never previews combined with enough secret material to aid guessing.

Raw provider errors are classified at the adapter boundary. 401/403 are terminal. 429 and 5xx retain provider-specific retry handling. Unknown HTML/error bodies are bounded and discarded rather than forwarded to clients.

Credential verification reserves one of five ten-minute-window attempts inside a PostgreSQL advisory-locked transaction before any provider call. The reserved audit row is finalized afterward; an interrupted process therefore consumes a slot and remains visible as a failed attempt instead of opening a concurrent rate-limit bypass.

## 9. Platform kill switch

The switch is checked immediately before using any system provider secret, including task start/poll/cancel and LLM model creation/call. It is not satisfied by a cached value that can be stale across instances.

Admin disable is optimistic-concurrency protected. The readiness preview provides impact information but `force=true` remains available for an emergency. A forced disable is prominently audited.

The kill switch does not rewrite account settings or fall back user bindings. Re-enabling the switch only makes prior system selections callable again.

## 10. Retention and deletion

- Retired logical credentials remain visible in audit/history views but are absent from new-selection options.
- Immutable versions required by nonterminal tasks or durable step runs are retained.
- Trace tables use soft version references so secret shredding does not rewrite historical usage.
- Account deletion first stops or revokes active operations, then deletes/shreds credential secrets according to the account-retention policy.
- A compromised version can be revoked immediately; pinned operations receive a classified failure on their next outbound attempt.

## 11. Security test gate

Release requires tests for:

- ciphertext differs across writes and AAD mismatch fails;
- every key version decrypts only with its configured key;
- cross-account/capability/provider lookups fail before decrypt;
- public contracts and logs contain no secret/version ID;
- private/reserved IPv4, IPv6 and mapped addresses are rejected;
- redirects, DNS rebinding mismatch, timeouts and oversized bodies are stopped;
- verification limit works across two repository/service instances;
- 401/403 marks only the pinned version invalid and is not retried;
- system kill switch is observed across two application instances;
- BYOK produces no platform billing transaction.
