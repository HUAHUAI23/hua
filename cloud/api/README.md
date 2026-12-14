# CLD-0 Cloud API

CLD-0 runs a Bun + Hono API backed by PostgreSQL and Redis. It supports device authorization with PKCE, account login in the system browser, rotating refresh tokens, session logout, and `GET /v1/me`.

## Local development

Load the E1 environment before every build, test, or server command.

```sh
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm --filter @hua/cloud-api db:migrate
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm --filter @hua/cloud-api db:seed-test-user
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm --filter @hua/cloud-api dev
source hua/scripts/engineer-env.sh E1 >/dev/null && pnpm --filter @hua/cloud-api test
```

The role file at `~/.config/hua/E1.env` supplies `HUA_CLOUD_ENV=development`, `HUA_CLOUD_DATABASE_URL`, `HUA_CLOUD_REDIS_URL`, `HUA_CLOUD_JWT_SECRET`, `HUA_CLOUD_PUBLIC_URL`, and the optional `HUA_CLOUD_API_HOST` / `HUA_CLOUD_API_PORT`. Never put connection URLs, passwords, or signing secrets in the repository or command output. The test-account seeder requires `HUA_CLOUD_TEST_USERNAME` and `HUA_CLOUD_TEST_PASSWORD`, creates one free personal account, and fails if that account already exists.

`HUA_CLOUD_PUBLIC_URL` must use HTTPS, except for a loopback address during local development. The browser login accepts the test account created by the seeder and returns to the app through `hua://auth/callback`.

## Database

Apply the forward-only Drizzle migration before starting the API. Auth codes and refresh tokens are stored as SHA-256 digests. Device codes expire after ten minutes, callback codes expire after two minutes and can be consumed once, access tokens last one hour, and refresh tokens rotate with a 90-day lifetime.

`POST /v1/auth/logout` revokes the session identified by a refresh token. It returns `204` when the session was revoked or is already absent. Desktop clients delete local tokens before making this best-effort request.
