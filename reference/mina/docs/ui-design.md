# UI Design System

Mina uses the ShareBrain design system: the Notion workspace character — neutral, restrained,
content first, low decoration, clear hierarchy. The authenticated product is a long-session
production workspace, so its first screen is always a usable workbench. The public `/` route
is the one promotional exception: it uses an editorial campaign rhythm and stages a
code-native workspace preview over original, product-specific cinematic imagery.

Sources of truth, in order:

1. `packages/ui/src/styles/globals.css` — the only file that declares a color value.
2. `/home/ubuntu/pro/sharebrain/packages/ui/src/styles/globals.css` and
   `/home/ubuntu/pro/sharebrain/docs/standards/ui-design.md` — the reference system.
   Light token values here are kept identical so both products read as one family. The dark
   theme is Mina's own (see **Dark theme**); ShareBrain's dark values are not followed.

Checked against notion.com itself on 2026-08-23: `#37352f`, `#e9e9e7` and `#787774` appear
verbatim in its CSS, and its accent is blue `#2383e2`. ShareBrain's values — and therefore
Mina's — sit on the real thing.

## Rules of the system

- Components and feature screens reference semantic tokens. Never a literal color, never a
  raw Tailwind palette class (`zinc-*`, `gray-*`, `neutral-*`, ...).
- Both themes live in the tokens. A component that uses tokens needs no `dark:` variant.
- No large gradients, glow shapes, or decorative illustrations.
- Boundaries are a 1px hairline or a tonal shift — never both, and never a shadow.
- Density over decoration: 32px control height, 6px radius, hairline separators.

## Color

| Token              | Value     | Use                                                 |
| ------------------ | --------- | --------------------------------------------------- |
| `background`       | `#ffffff` | page and card surface                               |
| `sidebar`          | `#fbfbfa` | sidebar and quiet rails                             |
| `muted`            | `#f7f6f3` | input wells, segmented tracks, secondary blocks     |
| `accent` / `hover` | `#f1f1ef` | the one hover value, and active list rows           |
| `secondary`        | `#efefed` | secondary button fill                               |
| `border`           | `#e9e9e7` | 1px hairlines and dividers                          |
| `border-subtle`    | `#f1f1ef` | quieter card hairline                               |
| `input`            | `#d3d1cb` | focused-field border                                |
| `foreground`       | `#37352f` | primary text, **and the primary button fill**       |
| `muted-foreground` | `#787774` | secondary text                                      |
| `primary`          | `#2f76d2` | links, selection, focus ring, badges, checked state |

Extra ramps Mina needs on top of the reference set, expressed on the same values:

- Layered canvas surfaces: `surface-container-lowest` (= background) → `-low` (= sidebar) →
  `surface-container` (= muted) → `-high` (= accent) → `-highest` (= border). Reserve these
  for canvas and panel layering; ordinary UI uses the names above.
- Quiet ink steps: `foreground-secondary` `#5f5c55`, `foreground-quaternary` `#9b9a97`
  (the tone ShareBrain reaches with `text-muted-foreground/70`), `foreground-faint` `#c7c5c1`
  (`/45`, decorative only — never body text).
- Semantic: `destructive` `#b23b2b`, `success` `#6b8e23`, `warning` `#b07d2b`; charts 1-5 are
  the ShareBrain chart ramp.
- `raised` `#ffffff` is the selected segment or tab on a muted track. It equals `background` in
  light and climbs above the track in dark.
- `overlay` is the scrim behind dialogs, sheets and drawers.
- `media-viewer` `#1b1a19` is the fixed near-black surface of the fullscreen media viewer.
- `qr-surface` `#ffffff` / `qr-ink` `#1b1a19` keep payment codes dark on white in both themes; some
  scanners refuse an inverted code. Only `PaymentQrCode` uses them.

- `market-cover-{paper,sage,clay,night,slate,ink}-{ground,ink,accent}` are the palettes of the
  creative market's cover templates. They are fixed art colors, the same in both themes, because
  a cover is a rendered image that buyers see regardless of their theme. Only the cover editor uses them.

**Blue is not the button color.** The primary action is ink (`bg-foreground text-background`).
Blue marks links, focus, selection and checked state. The canvas keeps a neutral selection
language (`--mina-wc-primary` maps to `foreground`) so selection never competes with actions.

## Dark theme

The theme — light, dark, or match the system (the default) — is chosen under account settings
and saved with the account (`users.preferred_theme`), so it follows the user across devices.
Each device mirrors it to local storage (`apps/web/src/app/theme.ts`): a small script in
`apps/web/index.html` applies that before the first paint, and `AccountThemeSync` applies the
account's value once the user is known. `next-themes` puts `.dark` on `<html>`. Every token is redefined under `.dark` in `globals.css`; nothing else changes.

Sources: Notion's own dark theme, read from notion.com's CSS on 2026-10-30 (its `.dark` theme
tokens). Notion's dark grays are **warm** — `#191918`, `#31302e`, `#494744`, text `#f6f5f4` —
so both themes share one temperature. Where Notion has a value it is used verbatim; the steps
between are derived by two rules below and checked for contrast. The Notion app's own dark
values are not published on notion.com and are not used.

Two rules place every dark surface:

- **Distance from the page reads as lightness.** A shadow does not show on a near-black page, so
  the page is darkest and every layer above it is lighter: sidebar and popovers, then wells,
  hover, secondary fill, and the hairline last. The order of the light tokens is kept — whatever
  is more prominent than the page in light is lighter than the page in dark.
- **The canvas is the one surface below the page.** In light it is the muted stage that white
  nodes and the chat card sit on; in dark it is darker than the page, for the same reason.

| Token                                        | Light     | Dark      | Origin                            |
| -------------------------------------------- | --------- | --------- | --------------------------------- |
| `background`, `card`                         | `#ffffff` | `#191918` | Notion gray-900                   |
| `sidebar`, `popover`                         | `#fbfbfa` / `#ffffff` | `#201f1e` | one step above the page |
| `muted`                                      | `#f7f6f3` | `#262524` | Notion's 5% white hover, made solid |
| `accent` / `hover`, `border-subtle`          | `#f1f1ef` | `#2e2d2b` | between Notion's 5% and 10% white |
| `secondary`, `raised`                        | `#efefed` / `#ffffff` | `#31302e` | Notion gray-800 |
| `border`, `surface-container-highest`        | `#e9e9e7` | `#3a3937` | one step above `secondary`        |
| `input`                                      | `#d3d1cb` | `#494744` | Notion gray-700                   |
| `foreground`                                 | `#37352f` | `#f6f5f4` | Notion text                       |
| `foreground-secondary`                       | `#5f5c55` | `#dfdcd9` | Notion gray-300                   |
| `muted-foreground`                           | `#787774` | `#a39e98` | Notion gray-400 (6.6:1)           |
| `foreground-quaternary`                      | `#9b9a97` | `#78736f` | Notion gray-500                   |
| `foreground-faint`                           | `#c7c5c1` | `#615d59` | Notion gray-600, decorative only  |
| `primary`, `ring`                            | `#2f76d2` | `#3d8be0` | see below                         |
| `destructive` / `-foreground`                | `#b23b2b` / white | `#f77463` / `#191918` | Notion red-400 |
| `canvas-background`                          | = `muted` | `#121211` | below the page                    |
| `canvas-dot`                                 | = `border`| = `accent`|                                   |

The ink ramp mirrors the light one on Notion's gray scale: light text steps sit near 800, 600,
500, 400, 300; dark text steps use 200, 300, 400, 500, 600.

`primary` carries both link text and the checked fill, so it has to satisfy both: `#3d8be0`
gives 5.0:1 as text on the page and 4.35:1 on a `muted` well, and a white check mark on it is
3.5:1. Notion's `#2383e2` falls to 3.95:1 on a well; ShareBrain's `#529cca` leaves the check
mark at 3.0:1.

`success`, `warning`, `highlight` and the chart ramp keep Mina's olive and ochre hues.
`media-viewer`, `qr-*` and `market-cover-*` are fixed and are never redefined under `.dark`:
the payment code stays a white block in the dark theme on purpose.

**`raised` is the selected piece on a muted track** — a segment, a tab. In light it is the page
white, so nothing changed there; in dark `bg-background` would sit *below* its `#262524` track
and read as a hole. Selected segments use `bg-raised`, never `bg-background`.

Rules the dark theme depends on:

- A component that uses tokens needs no `dark:` variant, and none exist.
  `bun run check:theme` (`scripts/check-theme-tokens.ts`) fails on any `dark:` variant or raw palette class in
  `apps/web`, `packages/ui` or `packages/editor`.
- Ink on ink is `bg-foreground text-background`. `text-primary-foreground` belongs on `bg-primary`
  only: on `bg-foreground` it is white on near-white in dark (avatar initials, slot badges).
- `overlay` is the modal scrim: 10% near-black in light, 50% black in dark, where a 10% scrim
  does not separate the dialog from the page.
- Contrast is measured, not judged: run the candidate through a WCAG ratio against `background`
  and `muted` before changing a dark value. The collaboration identity colours must also clear
  3:1 on the dark page.
- Verify in both themes. `bunx playwright test -c playwright.dark-theme.config.ts` checks the
  pre-paint theme, the account round trip and the raised segment, and writes a dark screenshot
  of every main route, the harnesses and a populated canvas to `temp/dark-theme/`. Any UI suite
  runs dark with `MINA_UI_THEME=dark` (`tests/ui-theme.ts` sets the browser's colour scheme and the
  app follows the system); its screenshots come out dark, and its light colour assertions are
  expected to fail in that run.

## Typography

One typeface: Inter, self-hosted as a variable font in `apps/web/public/fonts/` and declared
in `apps/web/src/app/styles.css`. Hierarchy comes from size and weight, never a second family.
CJK falls back to the platform sans through the `--font-sans` stack.

The Chinese product name is **行尘**; English retains **Mina** and the **MINA**
wordmark. Use `apps/web/src/app/brand-wordmark.tsx`, which follows the active locale
and keeps the same sans stack and weight 600. The Chinese wordmark uses 0.12em
letter spacing and 1.25 line height: 20px for public headers and desktop sign-in,
16px for the workspace rail and mobile sign-in. The English wordmark preserves
its original typography: public header 15px / 0.22em, workspace 13px / 0.1em,
desktop sign-in 18px / 0.28em (including its trailing dot), mobile sign-in
14px / 0.24em. It inherits the surface's text color and remains selectable text
with the matching `lang` attribute. Brand copy, document title and description
follow the active locale too. Body copy uses normal UI typography.

Steps: `text-micro` 11px, `text-xs` 12px, `text-caption` 13px, `text-sm` 14px, `text-base` 16px.
11px is the smallest allowed UI text. Weights stop at `font-semibold` (600).

Page title `text-base font-semibold`; section heading `text-sm font-semibold`; body and controls
`text-sm`; chat and dense reading surfaces `text-caption` with `leading-6`; metadata `text-xs`.

Creative prompt and output documents use `text-xl font-semibold tracking-tight` (20px) for the document
title, with 14px / 28px writing text for long writing sessions. Their navigation stays on the shared
16px rail title and 14px control scale. This is a document-title hierarchy, using the same
Inter/CJK font stack; it does not introduce a separate decorative typeface.

## Radius

One tight ladder driven by `--radius: 0.375rem`: `rounded-xs` 2, `rounded-sm` 4,
`rounded-md` 6, `rounded-xl`/`rounded-2xl` 10, `rounded-3xl` 12, `rounded-full`.
`rounded-md` is the default for buttons, inputs, cards, popovers and panels alike;
`rounded-full` is only for avatars, status dots and badge pills inside the product. The public
marketing page may also use it for its primary call to action. Never `rounded-[Npx]`.

## Controls

- **Button** — default is ink: `bg-foreground text-background hover:bg-foreground/90`,
  `h-8 px-3 rounded-md text-sm font-medium`. `outline` / `secondary` / `ghost` all hover to
  `bg-accent`. `link` is the only blue variant.
- **Input / Textarea** — a filled well: `bg-muted` with a transparent border at rest,
  `hover:bg-accent`, and on focus `bg-background` + `border-input` +
  `ring-2 ring-(--ring-soft)`. No permanent outline.
- **Menus and selects** — content `rounded-md border border-border bg-popover p-1 shadow-floating`;
  items `rounded-sm px-2 py-1.5 text-sm focus:bg-accent`.
- **Number field** — `NumberStepper` (`apps/web/src/components/form/NumberStepper.tsx`), not
  `<input type="number">`: an h-8 `bg-muted` well holding a `−` button, a centered
  `tabular-nums` text input with `inputMode="numeric"`, and a `+` button. The buttons disable
  at the ends of the range rather than disappearing, ↑/↓ step and Shift+↑/↓ jump. A native
  number input changes value on a stray scroll wheel and hides its spinners on touch.
- **Duration field** — `DurationField` composes two steppers over one value in seconds, plus
  the common lengths as preset chips and a plain-language echo ("每集约 3 分 30 秒"). A single
  minutes box cannot express 90 seconds, and a single seconds box makes the reader do
  arithmetic.
- **Card** — `rounded-md border border-border-subtle bg-card`, no shadow.
- **Segmented control** — `rounded-md bg-muted p-0.5` track, active segment `bg-raised`.
- **List row** — `min-h-8 rounded-md text-sm hover:bg-accent`, active `bg-accent`. No dividers.

## Avatars

- A generated registration avatar is one deterministic solid color block from the Mina
  collaboration identity palette. It contains no face, initials, text, line art, texture or
  decorative geometry. The round avatar component provides the visible crop and hairline.
- The user id selects the color, so the same person keeps the same identity color across
  registration, sharing and presence. A user-uploaded image replaces the generated block.

## Elevation

- In-flow surfaces carry no shadow. A hairline is the separator.
- Floating layers (popover, dropdown, dialog, sheet, canvas menus and toolbars) get
  `border border-border` **plus** `shadow-floating` — a plain two-layer drop, never an outline.
  `shadow-floating` deliberately carries no ring layer, so it never double-draws with the
  border; do not add `ring-1` on top of it.
- Do not mount an overlay inside another open overlay. A Popover rendered inside an open
  DropdownMenu never appears: both dismiss layers fight over focus and outside-click. Give the
  second surface its own top-level trigger, or make it a Dialog, which is its own layer.
- A gutter between two panels is never transparent. It inherits the color of the surface it
  sits in (`bg-canvas-background` beside the canvas), or it reads as a bright strip over the
  page shell.

## Interaction states

- Hover on any neutral surface goes to `bg-accent`. It is the only hover value.
- Focus is `focus-visible:ring-2 focus-visible:ring-(--ring-soft)`; fields also swap to
  `bg-background` and `border-input`. Never a heavy 3px ring, never a colored glow.
- Every interactive element needs a visible hover or focus change. Performance is not a
  reason to drop interaction feedback.
- A state class must differ from the base class. `bg-muted hover:bg-muted` is dead code, and
  it appears easily when a `light dark:` pair is collapsed onto one token — check the base
  value after every such collapse.
- A resize gutter shows a grip on hover, not a full-height rule.
- A control that takes you to something (a stage result, a step's document) answers every click,
  including one whose target is already on screen: the target lights its outline once
  (`mina-locate-flash`, a `ring-2 ring-ring` that fades over 900ms, a single step under reduced
  motion) and takes focus. While its target is open the control shows the pressed state,
  `aria-pressed` with `bg-accent`.
- Update notices use a compact floating surface (`rounded-xl`, 22rem from `sm` up) with a
  14px heading, 13px supporting text and 32px actions. The release tile is two plates: the
  running version as a `bg-foreground/15` plate behind, the new one in ink in front, cut from
  it by a 2px ring in the card colour, with a neutral 16px arrow-to-bar icon. The ink tile
  top-left and the ink refresh action bottom-right balance the card. A load failure swaps
  the tile for a single `bg-muted` plate with a warning icon. Keep one content surface;
  omit brand labels, decorative status dots, colored header bars and a separate footer
  panel. Place the notice at the bottom right. On entry the card bounces once, the new
  plate settles onto the old one and the arrow docks under its bar; all of it is skipped
  under reduced motion.

## Chat and AI work process

Follows `/home/ubuntu/pro/sharebrain/apps/web/src/features/knowledge-chat`:

- The panel is a floating card, not a flush rail: its column keeps `py-3 pr-3` and the card
  itself is `rounded-md border border-border bg-background shadow-floating`. The column still
  reserves layout width so the canvas viewport and its bottom dock stay centred on the visible
  stage. The canvas dock follows this card's control scale (32-36px controls, `text-sm`),
  not a larger one of its own.
- Message column `mx-auto grid min-h-full w-full max-w-[680px] content-end gap-5 p-4`; the panel header is a 44px row. `content-end` is required: one- and two-message transcripts remain content-sized at the bottom and must never stretch auto grid rows into full-height bubbles.
- The header holds exactly four controls — new (`Plus`), history (`History`), overflow
  (`MoreHorizontal`) and close (`PanelRightClose`) — as 28px ghost icon buttons with no border
  and no open-state chrome. Anything else belongs in the overflow menu.
- **User turn**: `ml-auto max-w-[88%] rounded-md bg-muted px-3 py-2 text-caption leading-6`.
  A quiet gray block — never a colored bubble, never white-on-brand text.
- **Assistant turn**: plain body text, no container, `text-caption leading-6`.
- **Markdown**: 13px / 24px, headings 15/14/13 `font-semibold`, inline code
  `rounded-sm bg-muted px-1 font-mono text-xs`, code block `rounded-sm border border-border bg-muted`,
  links `text-foreground underline underline-offset-2`, blockquote `border-l-2 border-border pl-3`.
- **Work process**: a disclosure, not a card. The summary row is a chevron + status dot + one
  line at `text-xs text-muted-foreground` with `hover:bg-accent`. Expanded, the steps are an
  `<ol>` hanging off a thin `border-l border-border pl-3.5` rule; each row is dot + label +
  detail with the duration pushed right in `tabular-nums`. A running step pulses a 6px dot,
  a finished one is a flat `bg-border` dot, a failed one is `bg-destructive`.
- **Composer**: one `rounded-md border border-input bg-background` box with
  `focus-within:ring-2 focus-within:ring-(--ring-soft)`, split into a text area and a 36px
  action strip divided by a hairline. Attachments use `Paperclip`, send uses `Send` on the ink
  button. The bound-chain chip is a button that opens the same picker the `/` key opens.
- A disclosure's own summary row is its only collapse control; never add a separate
  collapse-all button beside it. Secondary row actions (copy, retry) stay at `opacity-0`
  until the row is hovered or focused.

## Icons

`lucide-react`, monochrome thin line. The base rule `.lucide { stroke-width: 1.75 }` sets the
weight; it is scoped to lucide on purpose, so charts and React Flow edges keep their own
strokes. Icon buttons require `aria-label`.

Icons are 16px in every 28-32px control. A size variant must never re-declare the glyph size:
`Button` sets `[&_svg:not([class*='size-'])]:size-4` once on the base, and only `xs`/`icon-xs`
override it. Otherwise one row ends up mixing 14px component buttons with 16px raw Radix
triggers, which is exactly the kind of drift a reader notices before a reviewer does.

## Performance

No `backdrop-blur`, `filter: blur()`, `drop-shadow()`, `mix-blend-mode`, `mask-image`, or large
translucent stacks. Prefer solid token colors over alpha compositing and a single `box-shadow`
over layered shadows. Continuous animation is limited to transient status affordances (the
run-step dot, spinners, skeletons) and must honor `prefers-reduced-motion`.

## Layout

- The first authenticated screen is a workbench, not a landing page.
- The public `/` page may use an editorial marketing hierarchy, but it keeps the product token
  system, uses the real workflow as its visual subject, and avoids gradients, glow art, stock
  campaign photography, fake navigation and oversized decorative motion. A full-width visual
  stage may combine original cinematic production imagery with a real workspace mockup.
- Public copy follows the production model in `docs/design/series-workbench`: script
  normalization, project style, episodes, assets, storyboards and video form one continuous
  production system. Prefer concrete production language and durable capabilities (context,
  consistency, traceable stage state) over generic AI-assistant claims or inspirational slogans.
- The `/login` screen is a single sign-in / register card over an original cinematic project
  wall. The wall is atmospheric only: no brand copy, readable document text, logos, claims or
  dead links. Field labels may be visually hidden when clear placeholders preserve the compact
  form and accessible labels remain in the DOM.
- The sidebar uses block-level rows with a light-gray hover block and no strong dividers.
- Page sections do not nest cards; cards are for repeated items, tool panels and modals.
- Fixed-format elements keep stable sizes so hover or async text never shifts layout.
- Canvas cover fallbacks use one flat artboard on a solid neutral surface. No dot textures,
  dangling connections, tilted stacks or hover movement. Group covers use three aligned,
  slightly offset sheets so even an empty group is distinct from a single canvas. Available
  canvas previews fill these sheets; blank rear sheets are a group symbol, not a canvas count.

## Verifying a change

Measure; do not eyeball. Screenshot comparisons answer "does this look off", never "why".
The reliable loop is to build, then read computed styles from the real class strings:

1. `bun run build:web`, then serve `apps/web/dist/assets/index-*.css` next to a small probe
   page that uses the **class strings extracted from the source**, not hand-typed ones.
2. Read `getComputedStyle` for the properties in question (`fontSize`, `fontWeight`, `color`,
   svg `width`, `strokeWidth`) and compare the elements against each other.

This is how the 16px-vs-13px title and the 14px-vs-16px icon row were found; both had been
"fixed" twice by reading the source and assuming the declared value was the rendered one.

## Traps this system has already hit

- **The shared textarea grows with its content.** `Textarea` carries `field-sizing-content`,
  which is right for a composer and wrong inside a dialog: a pasted feature-length script
  stretched the import dialog past the bottom of the window instead of scrolling. A textarea
  in a bounded surface needs `field-sizing-fixed` plus a real height
  (`h-full min-h-0 resize-none overflow-y-auto` inside a `minmax(0,1fr)` row). `tailwind-merge`
  drops the base `field-sizing-content`, so the override is enough on its own.
- **A controlled textarea re-writes its whole value on every keystroke.** With a
  pasted 360k-character script that measured ~103ms per key; the same box left
  uncontrolled measured ~63ms, of which ~45ms is Chrome laying out the text and
  is paid by any textarea that size. Large paste surfaces use
  `useLargeTextField` (`apps/web/src/components/form/use-large-text-field.ts`):
  the DOM node holds the value, and only the character count crosses back into
  React, after typing settles.
- **Unlayered CSS outranks every `@layer`.** A bare `button { font: inherit }` or
  `a { color: inherit }` in a plain stylesheet beats `@layer utilities`, so Tailwind's font
  and color utilities silently stop working on buttons and links. Every element reset belongs
  in `@layer base`. See `apps/web/src/app/styles.css`.
- **Two names for one value drift apart.** `brand-accent`/`primary`,
  `foreground-tertiary`/`muted-foreground`, `font-display`/`font-sans`,
  `outline-ghost`/`border` and `surface`/`background` were all aliases of each other; half the
  app used one name and half the other, and re-theming only moved half the screen. One value,
  one name.
- **A reference is a value list, not a vibe.** Sampling "roughly Notion" colors produced a
  palette that matched nothing. Token values are copied from
  `sharebrain/packages/ui/src/styles/globals.css` verbatim, including the tones ShareBrain
  reaches through opacity (`text-muted-foreground/70` -> `foreground-quaternary`).
- **Spot-check a reference before letting it shape a system.** This repo carried a
  "Notion design analysis" doc whose `primary` was a purple `#5645d4`, and it drove the first
  version of this refactor. Fetching notion.com's CSS and grepping it took one command and
  showed 29 of its 47 colors were not on the site at all, that one included; the real accent
  is blue `#2383e2`. The doc has been deleted. Verify a reference before adopting it, and do
  not keep a second, weaker source of values next to the contract:

  ```bash
  curl -s https://www.notion.com/ -o notion.html
  grep -oE 'href="/_next/static/chunks/[^"]*\.css"' notion.html | sed 's/href="//;s/"//' \
    | sort -u | head -40 | xargs -I{} curl -s "https://www.notion.com{}" > allcss.txt
  grep -ioc 2383e2 allcss.txt
  ```

- **Brand color is not button color.** The primary action is ink; blue marks links, focus,
  selection and checked state. A blue primary button pulls every screen off-system.
- **Specs that assert class strings are the guardrail, and they must move with the system.**
  `asset-library-styles.spec.ts` and the chat component specs encode intent (radius cascade,
  primary-action treatment, hover values). Update the assertion when the intent changes;
  never loosen it to make a sweep pass.
- **A hidden layer must hide from its children too.** The episode page keeps its canvas mounted
  behind the document stages with `invisible`, but React Flow writes an inline
  `visibility: visible` on every measured node, which beats the parent: nodes showed through the
  transparent nav row and took its clicks. It went unnoticed in light because a white node on a
  white page is invisible anyway; the dark theme exposed it. A layer kept mounted but off-screen
  also takes `opacity-0` (a child cannot undo its parent's opacity) and `inert`. See
  `EpisodeCanvasLayer`.
- **Module-level registration plus a module singleton breaks under HMR.** Registering one
  item at a time into a surviving singleton throws on the second hot update. Bootstraps
  replace their catalog in one call instead of appending to it. See
  `forms/registry/client-model-registry.tsx`.

## Account and administration settings

Open directly on the work: view tabs, filters, actions, and content. When the settings
navigation or administration rail already names the page, do not repeat that name as a
visible page heading or add a generic descriptive subtitle above it. These duplicates add
noise and push the work down. Keep the page name and description visually hidden in the
shared page shell for assistive technology. Section headings remain visible when they
identify distinct content, such as a trend chart or a member table; explanations belong
next to the specific control or metric that needs them.

Analytics hierarchy comes from alignment and type, not a stack of outlined cards. Use an
open metric strip with quiet 12px labels and tabular figures; a 30px, medium-weight figure
is reserved for the primary KPI values, never page titles or controls. Let the main plot
take the wider column and place short breakdowns in a narrow rail. Avoid adding an icon
to every label: use icons for recognizable actions and navigation where they aid scanning.
Zero-data charts retain their date axis and a clear empty message, without invented bars,
decorative trends, or an oversized blank container.

Account and administration use the same workspace scale: 32px navigation and controls,
16px page titles, 14px section headings, 6px corners, neutral active rows, and 16px action
icons. They have no separate density exception. Group settings with spacing and hairlines;
account and administration menu items use consistent small, monochrome functional icons. Do not use
large decorative icons, nested cards, or repeated actions. Service assignments
and saved connections have separate, explicit labels and one connection entry point.
Phone authentication lives only under sign-in and security. Model fields offer searchable,
database-backed choices and explicitly labeled custom entry.
