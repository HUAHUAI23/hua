# Contributing to Mina

Thanks for your interest in contributing to Mina! This document explains how to
get set up, the conventions we follow, and the licensing terms that apply to
contributions.

## Licensing & the CLA (please read first)

Mina is **source-available, not open source**. It is distributed under the
[PolyForm Noncommercial License 1.0.0](./LICENSE): you may use, modify, and
share it for **noncommercial** purposes only. Any commercial use requires a
separate license from the copyright holder.

So that the project can keep being offered under **both** the noncommercial
license **and** separate commercial licenses, every contributor must agree to
the **Contributor License Agreement ([CLA.md](./CLA.md))**. In short, the CLA
lets the maintainer relicense your contribution (including under commercial
terms) while you keep the copyright to your own work.

**You only need to agree once.** See [How to sign the CLA](#how-to-sign-the-cla)
below. We cannot merge a contribution until the CLA is on file.

## Before you start

- For anything beyond a trivial fix, **open an issue first** to discuss the
  change. This avoids duplicated work and wasted effort.
- Search existing issues and pull requests before opening a new one.
- Security issues: please **do not** open a public issue. See
  [SECURITY.md](./SECURITY.md) if present, or contact the maintainer privately.

## Development setup

Mina is a [Bun](https://bun.sh) + [Turborepo](https://turbo.build) monorepo.

**Prerequisites:** Bun `>=1.3.11 <1.4.0` (the repo pins `bun@1.3.11`).

```bash
bun install          # install all workspace dependencies
bun run dev:setup    # compile i18n messages (required before first run)
bun run dev          # run the whole stack (turbo dev)
```

Useful scripts (run from the repo root):

| Command | Description |
| --- | --- |
| `bun run dev:api` / `bun run dev:web` | Run a single app |
| `bun run typecheck` | Type-check all workspaces |
| `bun run test` | Run unit/integration tests |
| `bun run test:e2e` | Run Playwright end-to-end tests |
| `bun run build` | Build all workspaces |
| `bun run check` | theme check + typecheck + test + build (run before pushing) |
| `bun run check:boundaries` | Enforce API module boundaries |
| `bun run check:theme` | Reject `dark:` variants and raw palette classes; colours come from theme tokens |
| `MINA_UI_THEME=dark bunx playwright test -c <config>` | Run a UI suite in the dark theme; UI changes are checked in both themes |

The workspace layout is `apps/*` (deployable apps: `api`, `web`) and
`packages/*` (shared: `contracts`, `i18n`, …). For deeper context see
[`docs/project-onboarding-guide.md`](./docs/project-onboarding-guide.md),
[`docs/development-standards.md`](./docs/development-standards.md), and
[`docs/architecture.md`](./docs/architecture.md).

## Commit conventions

We use [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<scope>): <short summary>
```

- **Types:** `feat`, `fix`, `chore`, `docs`, `refactor`, `test`, `perf`, `ci`.
- **Scopes** are the affected area, e.g. `agent`, `tasks`, `workflow-canvas`,
  `billing`, `i18n`, `docker`.
- Keep the subject in the imperative mood and under ~72 characters.

Example: `feat(agent): pluggable prompt packages management`

## Pull request process

1. Fork the repo (or branch, if you have access) and create a topic branch.
2. Make your change with tests where it makes sense.
3. Ensure `bun run check` passes locally.
4. Sign your commits off (DCO): `git commit -s` (see below).
5. Open a PR against `main`, describe the change, and link the related issue.
6. Make sure the CLA is on file (the first PR will prompt you if it isn't).

A maintainer will review; please respond to review feedback and keep the branch
up to date with `main`.

## How to sign the CLA

Agreeing to the CLA has two lightweight parts:

1. **Developer Certificate of Origin (DCO).** Sign off every commit so you
   certify you have the right to submit it:

   ```bash
   git commit -s -m "feat(scope): your change"
   ```

   This appends a `Signed-off-by: Your Name <you@example.com>` trailer. Make
   sure your git `user.name` and `user.email` are your real identity.

2. **The CLA itself ([CLA.md](./CLA.md)).** By opening a pull request and
   signing off your commits, you agree to the terms of the CLA. If a CLA
   assistant/bot is configured on the repository, follow its prompt on your
   first PR to record your agreement. Contributing on behalf of a company?
   Your company must agree to the **Entity CLA** in [CLA.md](./CLA.md) — have an
   authorized signer contact the maintainer.

## Code of conduct

Be respectful and constructive. Harassment or abusive behavior is not
tolerated. Maintainers may remove contributions or block participation that
violates this expectation.

---

Questions? Open a discussion or issue, or contact the maintainer
([@HUAHUAI23](https://github.com/HUAHUAI23)). Thank you for contributing! 🙌
