---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-25-hua-approval-quote

English | [中文](2026-12-25-hua-approval-quote.zh.md)

## Summary

Adds the submitted price specification and the cloud quote's price version and expiry to the Hua approval audit. Also records the optional chain request context fields that earlier changes added without a record.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-25-hua-approval-quote
baseline: false
changes:
  - root: "event:hua/approval"
    previous: "2026-12-18-hua-session-inputs"
    after: "ab0e32fe0d5fedf6de5be98c7bf893daec73aac12f4ce6ef6b240e0cda90b877"
    decision: same-version
  - root: "event:hua/chain-request"
    previous: "2026-12-18-hua-session-inputs"
    after: "d39f805fb45775762af12143ac6aa60bc6085cdb90d5b145ae1e3cea9dca3617"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Every added field is optional. Existing approval records stay valid and are shown without a specification or expiry. Older readers can ignore the added fields, and hua/approval remains ignorable audit data that never grants permission to spend. The quote omits the account ID and environment. Existing chain requests without the added context fields remain valid.

<a id="verification"></a>
## Verification

The policy, tool-generate and tool-flows suites cover written approval records. The ui-cards component suite and recorded-session snapshot replay records with and without the new fields. The chains suite covers chain request contexts.

<a id="dev-note"></a>
## Dev Note

None.
