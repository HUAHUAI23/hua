---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-16-fct1-facts-events

English | [中文](2026-12-16-fct1-facts-events.zh.md)

## Summary

Adds three informational Hua facts Session events for audit and watermark recovery.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-16-fct1-facts-events
baseline: false
changes:
  - root: "event:hua/facts-injected"
    previous: null
    after: "d602bcf60df7fad35f6cde538f23b2010a27de300b51002323d0c95fe3d5edf6"
    decision: same-version
  - root: "event:hua/facts-read-failed"
    previous: null
    after: "353f00007eb06532ec03b6462613cb35323cad9eb80d94aafd7272a7684c5ccd"
    decision: same-version
  - root: "event:hua/facts-watermark"
    previous: null
    after: "e779ed5ea9b0123defc9cfd1848a05741958809296bf12d114dea34bbe176bcf"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The events are marked ignorable because they do not reconstruct model-visible input. Facts messages remain recorded as user/message with their source metadata. A reader that skips these events may rescan changes or inject an overview again without losing recorded messages. SESSION_FORMAT_VERSION remains unchanged.

<a id="verification"></a>
## Verification

source hua/scripts/engineer-env.sh E4 >/dev/null && pnpm exec vitest run hua/packages/agent/facts/tests/facts.spec.ts packages/core/session-store/tests/plugin-records.spec.ts --reporter=dot: 26 tests passed. build:artifacts and build:check passed.

<a id="dev-note"></a>
## Dev Note

None.
