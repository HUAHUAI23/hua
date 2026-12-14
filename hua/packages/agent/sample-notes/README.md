# @hua/sample-notes

`@hua/sample-notes` is the M0 capability seam used to demonstrate how a Hua service, Host Remote, Agent tools, Session log, and Client cards share one operation path.

## Service API

`SampleNotes` is the Service Definition used by Agent tools. `SampleNotesService` is its Host implementation and provides `add(callId, text)`, `list(session)`, and `remove(session, noteId)`. Notes are scoped to the calling Session. The list is reconstructed from successful `sample_note_add` and `sample_note_remove` tool results in the Session log. Removal is represented by its own recorded tool result, so a restored Session produces the same list. The service rejects blank or over-280-character notes and removal of a note that is no longer present with stable `HUA_SAMPLE_NOTE_*` error codes.

The Host plugin constructs the service and exposes `list` over the Typert Remote. The generated Client method resolves to `RemoteResult<readonly SampleNote[]>`. The panel renders its `value` only for an `ok` result, shows retry for a Remote error, and keeps previously loaded notes visible while reporting that error. The Client mounts the generated contribution before it calls the endpoint. Agent tools and the Client panel call the same service methods. The sample does not use a second Client-side note store.

## Agent tools

- `sample_note_add` records one short note after the user asks the Agent to remember it.
- `sample_note_list` reads notes for the current conversation.
- `sample_note_remove` removes a note by the ID returned by the list tool.

Each operation is a separate model-visible action. `metadata.ts` pairs the tools with `read` or `draft` policy metadata and their `requires` or `produces` facts, ready for the M1 `@hua/agent-kit` registry. Results contain the note ID and brief status text. Versioned `presentationMeta` stores only the result data required to rebuild the tool card. Tool result content and metadata are committed to the Session before the Client renders them.

The tools make no LLM calls, create no background jobs, and incur no monetary cost. Their descriptions and parameter text form the complete first-turn guidance.

## Host and Client composition

The Host package export installs the service and registers its tools in each Agent's scoped registry. Its plugin owns the registrations and releases them on Agent disposal or plugin unload. The Client entry mounts the generated Remote contribution before registering the read-only Session notes panel and its localized right-sidebar guide entry, then injects `remote.sampleNotes` into the panel's slot scope. The tool card reads recorded result metadata and never calls the Host, including during Session replay.

## Model Experience

The Agent receives three scoped tool declarations for add, list, and remove. The declarations carry the usage rules and the 280-character limit, while saved note text stays out of later requests until `sample_note_list` is called. The tools add no system-prompt text, so they leave the system-prompt KV-cache prefix unchanged. The request's `tools` header adds 0 tokens before composition and an estimated 223 tokens with this plugin's three declarations, using the harness token meter's four-characters-per-token schema estimate.

Add `@hua/sample-notes` to the Host bundle and its Client entry to the bundle's client injection list when composing it into another profile.

## Tests

Run the focused package tests with `source hua/scripts/engineer-env.sh E4 >/dev/null && pnpm exec vitest run hua/packages/agent/sample-notes/tests/sample-notes.spec.ts hua/packages/agent/sample-notes/tests/sample-notes.client.spec.tsx hua/packages/agent/sample-notes/tests/sample-notes-card.client.spec.tsx`.
