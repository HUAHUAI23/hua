# @hua/canvas-yjs

Host provider for authoritative canvas rooms. It restores each room from its latest SQLite snapshot and subsequent Yjs updates, and stores each accepted Host transaction as an append-only update.

Canvas nodes use nested Y.Maps. Prompt and text fields use Y.Text. The provider validates node and edge projections before returning them to callers.

The provider accepts transactions from Host code only. Client and Agent callers use the public Canvas Service and never submit a raw Yjs update.

Stored node schemas reject unknown fields. Adding a persisted field requires a release that reads both old and new data before writing it, or a migration that upgrades stored data first.

The provider accepts transactions from Host code only. Client and Agent callers use the public Canvas Service and never submit a raw Yjs update.
