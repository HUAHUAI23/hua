---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-27-hua-canvas-selected

English | [中文](2026-12-27-hua-canvas-selected.zh.md)

## Summary

The ignorable hua/canvas-selected event records the conversation, canvas and selection source.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-27-hua-canvas-selected
baseline: false
changes:
  - root: "event:hua/canvas-selected"
    previous: null
    after: "fdf19d3ba73a5b2fda161144b4202c70de858a052ba837d1b5a8ecb5de4320a9"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Older readers skip this ignorable event. In logs without a selection, the Host keeps using the original main canvas if present. Replaying a selection neither creates a canvas nor changes its main conversation.

<a id="verification"></a>
## Verification

The tool-canvas contract tests exercised log replay, checkpoint recovery, selection after deletion and concurrent edits by two sessions.

<a id="dev-note"></a>
## Dev Note

None.
