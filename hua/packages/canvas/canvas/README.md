# @hua/canvas

Host Canvas Service Definition shared by the Client Remote Controller, Agent tools and canvas provider. The Host assigns each call origin and owns validation and mutation of canvas data. The Client receives snapshots and submits operations without direct Y.Doc writes.

M1 operations cover node and media-edge changes, movement, and conflict-checked text-range edits. Runtime and generation state belongs to SQLite services and is excluded from CanvasSnapshot.
