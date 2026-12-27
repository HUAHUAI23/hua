---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-27-hua-approval-canvas

English | [中文](2026-12-27-hua-approval-canvas.zh.md)

## Summary

Canvas generation approvals retain the canvas ID that was used for pricing.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-27-hua-approval-canvas
baseline: false
changes:
  - root: "event:hua/approval"
    previous: "2026-12-25-hua-approval-quote"
    after: "dd23d00c843fc790bbed850bc96cffbfb2496c0d2f1da171c33be445a12fcc5a"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

The new canvasId field is optional. Existing approval logs without it retain their original meaning. Older readers ignore the extra field and do not replay charges from the audit log.

<a id="verification"></a>
## Verification

The policy spend test switched canvases during approval and checked the original canvas in both audit events and the dispatched generation task.

<a id="dev-note"></a>
## Dev Note

None.
