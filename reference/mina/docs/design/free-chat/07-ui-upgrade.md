# Free chat UI upgrade — 2026-10-24

This supersedes the new-conversation gallery, separate project workspace and manual-save
interactions in `04-frontend.md`. The domain and immutable lane revisions remain unchanged.

## Interaction

- New conversations open on a heading and composer. Prompts are optional and selected from
  one searchable, grouped picker in the composer; choosing a prompt also chooses its pack.
- The sidebar displays projects as expandable folders. Expanding a folder preserves the open
  conversation. Its add action opens the ordinary composer with that project selected.
  Existing `/chat/projects/:id` links also render the ordinary composer.
- Folder menus rename or delete projects. Conversation menus move conversations into or out
  of projects. Deleting a project preserves its conversations. Active conversation metadata
  updates when the conversation moves.
- Folder contents load only on expansion, use cursor pagination, and offer an explicit
  show-more action. General history requests `unfiled=true` at the server, so filed history
  does not consume its pagination. Search spans all conversations after a 200 ms debounce.
- Moving a conversation or a prompt opens a searchable destination dialog after its menu
  closes. This keeps filing interactions consistent for mouse, keyboard and touch.
- The prompt library uses a 256 px navigation rail and a document editor. Back, new prompt,
  search, import/export and the prompt-set creation icon live in the rail; there is no
  full-width page header, horizontal header rule or footer action bar.
- Prompt sets are collapsible folders. Expanding a folder preserves the selected document;
  selecting or creating a prompt expands its containing folder. Search spans folders.
- Prompt rows and the composer selection display names directly, without monograms or
  placeholder descriptions. The editor contains an editable name, optional description,
  and a bounded writing area. Empty prompts offer editable novel-prose, character-profile,
  story-outline and screenplay-scene starters. Choosing a starter preserves an authored name
  and description, and never overwrites existing prompt text.
- Save feedback uses a fixed-size, focusable status glyph with a live label and tooltip,
  aligned in one row with the version tag and ink primary action on desktop. This keeps
  changing save messages from shifting the toolbar. On narrow screens the row can wrap.
  Revision and "Use in a new conversation" are
  directly visible at the upper right; the action flushes pending edits before navigating.
  Errors expose retry and preserve the draft. A blank name pauses saving with an inline
  explanation. There is no manual save/discard workflow.
- A prompt can be dragged directly onto another prompt-set folder, including a closed folder.
  The destination highlights, waits for the current draft, then opens after success. Moving
  another row preserves the open document; failures leave the source row in place. Native
  within-folder reordering remains separate. Edge dragging scrolls the left navigation.
  The searchable destination dialog remains available for touch and keyboard users.
- The viewport shell contains independent navigation and editor scrolling. The editor title,
  version and actions stay visible; long text scrolls within the bounded writing field. Short
  viewports also allow the guide/content area to scroll without moving the document actions.
  Both scroll areas contain overscroll so wheel/touch input does not move the whole page.
- Creative starters are compact white shortcuts with hairlines, 32 px icon wells and
  one-line desktop captions. Phone layouts retain the task names and accessible descriptions
  without displaying dense captions. The writing well uses the quieter sidebar surface.
- The creative document title uses a 20 px hierarchy on the existing font stack, with 16 px
  navigation titles, 14 px controls and 14 px / 28 px writing text. Functional creative-task
  icons replace generic starter decoration; prompt names remain text-only.

## Autosave and boundaries

`domain/preset-autosave.ts` owns the draft, debounce and write ordering without React, HTTP
or query-cache dependencies. `api/use-preset-autosave.ts` adapts it to transport, cache updates
and browser lifecycle. The editor renders this state. Project writes also live in an API hook.

`api/use-move-preset.ts` shares move transport/cache updates between drag/drop and the
keyboard picker. `domain/preset-transfer.ts` validates bounded, feature-specific drag data
against known user-owned source/destination packs and merges lightweight summaries without
copying prompt bodies into list caches. The rail adapter owns drag feedback, one-at-a-time
transfer gating, save-before-move and edge scrolling.

- Edits save after 700 ms of inactivity; continuous typing is bounded by a 5 second maximum
  wait. Direct field comparison skips unchanged drafts and avoids repeatedly serializing the
  prompt body just to detect a change.
- One request runs at a time. Edits made during it remain local; after acknowledgement only
  the latest draft is submitted. Reverting while a request runs also produces a compensating
  write. An old response never replaces current input.
- Switching prompts, returning to chat, trying a prompt, duplicating, moving or deleting
  waits for the current draft. A failed save prevents the transition. Export flushes first.
- Browser back and route navigation also await the draft through the router blocker.
- Leaving the editor, hiding the tab and Ctrl/Cmd+S flush pending edits. Browser unload
  warns when a draft or write is pending. This does not claim guaranteed delivery after the
  browser is forcibly terminated, or cross-device conflict resolution.
- Successful responses update the preset detail and the loaded pack summary directly.
  Autosave does not refetch the full library or show a toast for each saved revision.

Use the existing `@mina/ui` controls, semantic tokens and locale-bound messages. The layout
uses 32 px controls, 6 px control radii, quiet rows, hairlines and ink actions from `ui-design.md`.

## Sources and validation

The implementation follows the official React guidance on effect cleanup and asynchronous
race conditions ([useEffect](https://react.dev/reference/react/useEffect)) and TanStack Query's
[updates from mutation responses](https://tanstack.com/query/latest/docs/framework/react/guides/updates-from-mutation-responses)
and [lazy queries](https://tanstack.com/query/latest/docs/framework/react/guides/disabling-queries),
TanStack Router's [navigation blocking](https://tanstack.com/router/latest/docs/framework/react/guide/navigation-blocking),
and [Radix dropdown submenu anatomy](https://www.radix-ui.com/primitives/docs/components/dropdown-menu).
Docs were checked with Context7 and web search on 2026-10-23. The concrete debounce windows
are product choices; the documentation does not prescribe those durations.

Tests cover debounce, maximum wait, serialized writes, edits/reverts during slow saves,
failed saves, retry and empty names. Browser tests exercise folder expansion, prompt
selection, save/switch/return behavior, request counts, responsive layouts and computed
styles against the production CSS. API tests cover the authenticated unfiled list contract
and module import boundaries.

Verification results:

- Web unit suite: 718 passed, including bounded drag payload validation and immutable
  lightweight transfer-cache updates.
- Free chat API suite: 24 passed; 16 PostgreSQL integration cases skipped because
  `MINA_POSTGRES_TEST_DATABASE_URL` is not configured.
- Frontend production build and web/API TypeScript checks passed.
- Browser coverage now includes 31 scenarios. The final focused rerun passed all six affected
  scenarios: creative starter insertion, save-before-drag transfer to a closed folder,
  failed/inactive-row transfer, same-folder sorting, independent long-list/long-text scrolling
  (including a 390 × 600 viewport), and the visible use-in-chat action. The broader run also
  passed locale/theme style probes, navigation, autosave/retry and existing chat flows.
- Same-folder drag ordering uses the original destination index so moving a row downward by
  one position takes effect. Cross-folder drops use a separate payload and move mutation.
- Production Vite output retains the existing large-chunk warning; this change does not
  introduce a new package or change the application's bundling architecture.

The visual refinement uses approximately 72 px desktop starter shortcuts with concise,
fully readable captions, restrained icon wells and hover-only action arrows. Version,
fixed-width save feedback and the primary action share a baseline; the writing surface is
quieter at rest. The six focused visual/interaction scenarios passed, including actual
computed toolbar alignment (within 1 px), ink button fill, compact card geometry, save
failure/retry and long-content scrolling. After the caption refinement, the guide and
locale/theme checks passed again against the final production build. Web unit tests remain
718 passing; the final production build and TypeScript checks passed.

## Conversation and document refinement (2026-10-24)

- Lane switching and the new-lane form search all account prompt sets, grouped by set name.
  Choosing a prompt does not mutate the conversation's pack. The form reuses `PresetPicker`
  with a two-line field presentation; composer triggers remain name-only. History sources
  use aligned secondary controls and the dialog owns its footer spacing and scrolling.
- Assistant actions are direct controls, including regeneration and branching. Run details
  sit above the reply, matching the script workbench's work-process placement, and retain
  the shared trace renderer, error recovery and keyboard focus return.
- `OutputsPanel` replaces the blocking desktop sheet with a reserved document column.
  Its searchable file list, Markdown reader and plain-text editor use the existing component
  library. Documents have 20 px semibold titles, 14 px / 28 px body text and top actions.
  Excerpts flatten Markdown syntax; revisions load and cache on demand. Lists, document
  bodies and chat scroll independently. Below 768 px the reader uses a full-width sheet;
  its side-specific width classes explicitly override the shared sheet's 75% default.
- Locale catalogs include the close action and revised document guidance in both languages.
  No package or backend protocol was added.

Delivery verification: 720 web unit tests passed; TypeScript and the production Vite build
passed. All 36 distinct browser scenarios passed across bounded batches: the initial 24
regressions, the eight conversation/document scenarios, eight remaining style/library
regressions, and the final three picker checks (overlap between batches is intentional).
The final picker rerun preserves the name-only composer structure after adding the field
variant. New browser checks include cross-pack lane payloads, direct regeneration and
branching, trace placement/focus, 60-document search/scroll, 80-section reading, edit/save,
revision loading, a measured 390 px mobile sheet and both locales in both themes.

### Inline run details

The trace dialog has been removed. `MessageRunDetails` directly reuses the production
workbench's `AgentRunTimeline` for messages with live or persisted steps. Its optional
summary label leaves other workbench consumers unchanged. Steps and model calls expand
in the transcript; completed messages settle stale running steps before rendering.
Context preparation and summary steps have localized labels. Older messages without
step snapshots retain an inline disclosure with lazy call loading, caching and retry.
The conversation controller no longer owns trace selection or dialog state.

Inline refinement verification: TypeScript and production build passed, along with all
720 web unit tests and four focused browser scenarios. Browser assertions cover the
absence of trace dialogs, nested inline steps, lazy/cached trace requests, keyboard
collapse/expand, continued composing and mobile error/retry behavior.

## Header and floating cards (2026-10-24)

- The conversation header carries only the project breadcrumb and editable title on the left,
  and the outputs, outline and overflow controls on the right. It has no bottom hairline.
  Lane and model are chosen in the composer strip, beside the message they apply to, matching
  the canvas composer's model placement; neither is repeated in the header. On phones the model
  chip is hidden, as on the new-conversation composer.
- Outline and outputs share `FloatingPanel`: a `rounded-md border bg-background shadow-floating`
  card with a 44 px title row and close button, floating just under the header buttons in a
  `pt-1 pr-3 pb-3` column. It takes focus on open, closes with Esc (menus, dialogs and
  popovers inside it close first), and returns focus to the opener. Only one card is open at a
  time; the controller holds one panel state, and nothing reopens on the next visit.
- The outline card fits its content and scrolls within the column. At 1280 px and wider its
  column reserves width, so the transcript recentres instead of being covered; narrower, it
  floats over the conversation. Jumping to a question keeps the card open; the current
  question is marked with a 2 px selection rule.
- The outputs card fills the column height and keeps the existing list, reader and editor.
  It stays open while the user keeps writing. Below 768 px it remains a full-width sheet with
  the same title row.

### Second pass: cards, documents, lanes and empty states

- Header: the outputs and outline toggles are labelled 32 px buttons (13 px text, 16 px
  `FileText` / `TableOfContents` icons, a small count chip); rail controls and the overflow
  button use the same 32 px size. Card titles are 14 px semibold.
- Outline: questions hang off one hairline per lane; the question in view takes a 2 px
  selection rule on it. The active lane carries a quiet "current" chip; outputs under a
  question use the document icon.
- Outputs: the list shows name, a two-line excerpt and one fact line; the @ action appears
  on hover/focus (always on touch). The document view (`OutputDocument.tsx`) has an ink
  "reference" action, copy and edit icons, a "Revision N" picker in place of the old r-number
  and menu entries, and an overflow menu for locate, origin, download and delete. Delete asks
  first. Editing happens in place (20 px title field, quiet writing well) with ⌘S to save;
  Esc leaves an untouched edit and never closes the card over unsaved text.
- Icons: outputs are documents everywhere (`FileText`), collecting is `FilePlus2`, uploaded
  files are `Paperclip`, and branching is `Split` instead of a git glyph.
- Lanes: folded lane rows show the lane icon, turns, and the carry state as a neutral status
  chip with a dot instead of link-coloured text. The current lane divider uses a "current"
  chip. Carried messages share one continuous 2 px rail whose tone says how they are carried,
  replacing the broken dashed/dotted bars.
- Run details in free chat show the token count without the breakdown tooltip
  (`AgentRunTimeline usageHint={false}`); other surfaces keep it.
- Empty states share `PanelEmpty`: an icon well, title, short description and, where the next
  step is not obvious, numbered steps and one action (outputs: how to collect, edit and @
  reference, plus a jump to other conversations' outputs; no-match: clear search; outline,
  empty lane and missing conversation use the same shell).

Verification: web TypeScript checks and the production build passed; 720 web unit tests
passed; all 40 free chat browser scenarios passed, including the new empty-state/rail
scenario and delete-confirmation, Esc-safety and revision-picker steps.

### Third pass: empty-state art, project filing and context settings

- `PanelEmpty` draws a small flat illustration — three aligned, offset sheets on solid tokens
  (the group-cover motif; no tilt, gradient, glow or in-flow shadow) with the surface's icon
  on the front sheet. Guided steps hang on one hairline so they read as a sequence.
- Conversations drag from the sidebar onto a project folder; dragging a filed conversation
  shows a dashed "drop here to remove from the project" zone over the history list, and the
  whole history area accepts the drop. Targets highlight (`bg-accent ring-1 ring-border`), one
  move runs at a time, the destination folder opens after success, and failures leave the row
  in place. `api/use-move-conversation.ts` is the single move mutation for drag and dialog;
  `domain/conversation-transfer.ts` validates the bounded drag payload; the adapter and its
  context live in `projects/use-conversation-transfer.tsx`. The dialog remains the keyboard
  and touch path.
- "Move to project" says where the conversation is now, lists projects with folder icons and
  conversation counts, marks the current one with a chip, shows a spinner on the destination
  being saved, and offers "remove from project" only when there is one to leave. The composer
  project chip shares the same list (`ProjectCommand variant="pick"`).
- Context settings: settings rows pair title, hint and switch; when compaction is on, a live
  proportional preview shows the turns folded into the summary and the ones kept verbatim;
  detail and model sit side by side. A lane that follows the conversation shows a sentence
  describing the inherited setting instead of a greyed-out form. Off explains what happens
  without compaction. The "use as my default" checkbox moves into the footer beside the actions.

Verification: TypeScript checks, production build and 720 web unit tests passed; all 41 free
chat browser scenarios passed, including drag onto a folder, drag out to the history list,
the move dialog's current-place description and the compaction preview / follow summary.

### Fourth pass: new-lane dialog and prompt editor

- New lane: field labels are quiet 12 px captions. The four ways of carrying history are
  selectable cards (icon, name, one-line meaning; `aria-label` keeps the name as the radio's
  accessible name) — the checked card takes the blue selection border and a check. The mode's
  details (source lane, recent turns, per-lane picking, the fork or blank note) sit in one
  tinted panel beneath, and per-lane rows inside it are white. AI compression is a settings row
  that disappears for a blank start instead of greying out. The estimate moved into the footer
  beside the actions as a context budget: a meter of the share of the model window (warning
  colour when over), the turn/reference line and the compression result.
- Prompt editor: save state and revision form one bordered cluster — a fixed-size status glyph
  (success tone when saved) and "Revision N" with a dot when older lanes still use an earlier
  revision — next to the ink "use in a new conversation" action. Revision labels drop the
  "r" prefix. The inline title and description shift tone on focus instead of drawing a boxed
  outline. Creative starters became small sheets: icon, name and purpose, plus the opening of
  the prompt they will write; a one-line hint explains that the result stays editable.

Verification: TypeScript checks, production build and 720 web unit tests passed; all 41 free
chat browser scenarios passed, now including the card radios, the budget meter, hiding
compression for a blank start and the settled card borders.

### Fifth pass: starter sketches and small corrections

- The revision label no longer has a tooltip that repeats it; when lanes still use an older
  revision, that note is shown inline beside it ("· 1 lane on an older revision").
- Creative starters show a format sketch instead of the prompt text: a miniature page rising
  from a quiet well, drawn with token lines in the shape of the result — indented paragraphs,
  a profile with avatar and fields, a nested outline, screenplay layout with a centred cue and
  dialogue. Lines darken one step on hover; nothing moves.
- The compression focus in the new-lane dialog is a multi-line text box (3 rows, grows to a
  bounded height, then scrolls), since focus notes often run to several lines.
- The outputs empty state's secondary action is a plain text link with a trailing arrow, not
  a bordered button with an icon.

Verification: TypeScript checks, production build and 720 web unit tests passed; all 41 free
chat browser scenarios passed, including the no-tooltip revision, the textarea focus field and
the borderless text link.

### Naming: timeline, not outline

The question index is called 时间线 / Timeline in the interface. "大纲" collided with the story
outlines users write here (the 故事大纲 starter, 分集大纲 outputs) and read as a creative
document. The header toggle, card title, close label and empty state use the new name, and the
icon is `GitCommitVertical` (a point on a rail, matching the card's hairline layout). Code,
query keys and the `/outline` endpoint keep `outline`; it is internal and never shown.
Earlier sections of this document that say "outline" refer to this card.

Earlier verification: web TypeScript checks and the production build passed; 720 web unit tests
passed; all 39 free chat browser scenarios passed, including a new scenario for the borderless
header, composer lane/model controls, card geometry and focus, one-card-at-a-time switching
and the floating outline below 1280 px.
