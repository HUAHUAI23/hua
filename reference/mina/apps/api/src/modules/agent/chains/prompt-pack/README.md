# Prompt pack

The source of truth for every chain's pluggable prompt modules. Editing a prompt means
editing markdown here; nothing else has to change.

## How it flows

```text
<locale>/<chainKey>.md          authored markdown, committed
        │  bun run prompt-pack:compile
        ▼
generated.ts                    plain TypeScript data, gitignored
        │
        ├─► index.ts ─► chains/*/prompt.ts  defaultModules for every account
        └─► src/db/seed-prompt-pack.ts      optional: materialize as editable rows
```

`generated.ts` is imported like any other module, so `bun build` bundles the prompts and
the server never reads markdown at runtime. `loader.ts` and `compile.ts` are build-time
only and must not be imported by runtime chain code.

The compile step runs automatically from the `dev`, `build`, `typecheck`, `test`, and
`db:seed:prompt-pack` scripts, the same way `@mina/i18n` compiles Paraglide output.
Run it directly with `bun --filter @mina/api prompt-pack:compile`.

## Layout

```text
prompt-pack/
├── pack.md                package name and description
├── en/<chainKey>.md       one file per chain, English modules
└── zh-Hans/<chainKey>.md  one file per chain, Simplified Chinese modules
```

Every chain key in `ChainKeySchema` needs a file in every locale of `minaLocales`.
A missing file fails the compile instead of silently shipping an empty scope.

## File format

Each `## <module name>` heading starts one pluggable prompt module. Everything up to
the next heading is that module's content. Text before the first heading is a comment
for maintainers and is not compiled.

```markdown
# writing.novel — notes for maintainers, not compiled

## Continuity discipline
Module content goes here.

## An off-by-default module
<!-- enabled: false -->
Compiled as a disabled module the user can switch on in Agent settings.
```

- Module order in the file becomes `sortOrder`.
- `<!-- enabled: false -->` on its own line disables the module.
- Headings inside fenced code blocks stay content, so modules may embed examples.
- Names are capped at 160 characters, content at 50,000, and a file may declare at
  most 50 modules — the same limits the API enforces. Duplicate names fail the compile.

## What belongs here

These files own the middle layer of the three-layer prompt only:

1. system protocol — owned by each chain's `prompt.ts`, not editable here
2. **pluggable modules — this directory**
3. output protocol — owned by each chain's `prompt.ts`, not editable here

So a module may state domain judgment, working method, quality bars, and failure
fallbacks. It must not restate the output protocol, invent field names, describe JSON
shapes, or redefine the reference grammar; those belong to the chain's code-owned
surfaces and would conflict with them.

`assets.extract` is a special case: the same modules are assembled into both the
extraction call and the per-asset image-prompt call, so its modules say which surface
they apply to.

`docs/design/agent-prompt-layering.md` is the authoring reference: which layer owns
which decision, how to write a module that survives, and a per-chain guide to what each
file has to carry.

## Seeding rows (optional)

Accounts read these modules through the chain defaults without any database rows, so
seeding is not required. Run the command with an explicit target, for example
`bun --filter @mina/api db:seed:prompt-pack -- --account-id=<account-id>`; alternatively,
use `--all-accounts`. This writes one deterministic package per account
(`prompt_package_seed_<accountId>`) when you want the modules visible as editable rows
in Agent settings. The command has no implicit demo-account target.

Stored rows win over the defaults, so a seeded account stops picking up later edits to
this directory until you re-run the seed. `--clear` deletes the seeded package and puts
the account back on the compiled defaults.
