---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-30-hua-knowledge-catalog

English | [中文](2026-12-30-hua-knowledge-catalog.zh.md)

## Summary

Retire the Hua chat template binding event and store only knowledge catalog sections in new chat context snapshots.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-30-hua-knowledge-catalog
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-12-18-hua-session-inputs"
    after: "b8f729e11dc4e0da33168bd8a6a569ba2af6b864da5cdff4d2ab03526be8f8f1"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-12-18-hua-session-inputs"
    after: "ede5ea180c92635ba3c3ad8fd76010890d2c522c31feb85989cfcb627e1dc5c0"
    decision: same-version
  - root: "event:hua/approval"
    previous: "2026-12-27-hua-approval-canvas"
    after: "58eb7292ecdd0f6691fcd70d5aa3b12fc0c9256eef492f5f9283f34b513f1188"
    decision: same-version
  - root: "event:hua/chain-request"
    previous: "2026-12-26-hua-generation-permission"
    after: "1608a88d9b22c4b24e1ba02467d624f0ba80037ccf9b73b5df8d41a2a1784064"
    decision: same-version
  - root: "event:hua/free-chat-binding"
    previous: "2026-12-18-hua-session-inputs"
    after: null
    decision: same-version
  - root: "event:hua/reference-request"
    previous: "2026-12-18-hua-session-inputs"
    after: "5bcaf1cebc7fd08d971d09c90ac4b889115ffded927793a51b1aa931975048db"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-12-18-hua-session-inputs"
    after: "a3c91620852c66f92afc6110c00234c996db1f80a2c557c5bdc69e749511ae67"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-12-18-hua-session-inputs"
    after: "8cc318dca5ee446af47adc318b16300d559bf43b27563c484f1b9b8343799fa9"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The binding event was log-only and carried ignorable: true. Readers without its declaration skip it. Older readers start with no selection when it is absent. Both readers replay user/message content directly. The removed snapshot identifiers never supplied message text, and the source kind, form and sections remain unchanged.

<a id="verification"></a>
## Verification

The free-chat tests restore a JSONL session, compare the original messages and read a renamed file path on the next turn. The session surface skips unknown ignorable records.

<a id="dev-note"></a>
## Dev Note

None.
