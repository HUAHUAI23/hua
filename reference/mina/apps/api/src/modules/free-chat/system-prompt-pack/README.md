# Free chat system prompt pack

Each `sources/*.md` file is one preset. Its filename without `.md` is the display name;
its entire UTF-8 content is the system prompt. Keep the supplied content intact.

`bun run free-chat-prompts:compile` compiles the files into server-only TypeScript.
Development, builds, type checks and tests run this automatically. No runtime file reads
or account-by-account prompt seeding are required.

The platform default can instead be an immutable snapshot of an administrator's personal
pack. Publishing replaces the whole pack. Editing/deleting the personal source does not
alter the published snapshot; resetting restores these files. Lanes freeze the chosen
system preset so updates and resets do not change existing conversations.

Names and descriptions are public. System content, exports, copies and traces require
the existing AI process visibility permission; only administrators manage or copy whole
system packs for editing. System packs are read-only through preset mutation endpoints.
