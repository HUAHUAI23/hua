---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-26-hua-generation-permission

English | [中文](2026-12-26-hua-generation-permission.zh.md)

## Summary

Catalog the session generation permission choice and the optional prompt.source field on chain requests.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-26-hua-generation-permission
baseline: false
changes:
  - root: "event:hua/chain-request"
    previous: "2026-12-25-hua-approval-quote"
    after: "624cfd9096d43db762c6b03d3c84ff7834b72bd0d4d9de71d57174fac2ab921f"
    decision: same-version
  - root: "event:hua/generation-permission"
    previous: null
    after: "e4e4d0483a6b9a1fceee630baeb649cef2cd118ee2d959ace952cbe7cfd7bcae"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Older readers may skip the ignorable permission event and ignore prompt.source. New readers use the configured default when no choice is recorded and accept prompts without a source.

<a id="verification"></a>
## Verification

Checked repository event discovery and header compatibility with scripts/persistence-schema.spec.ts and scripts/persistence-epoch-header.spec.ts.

<a id="dev-note"></a>
## Dev Note

None.
