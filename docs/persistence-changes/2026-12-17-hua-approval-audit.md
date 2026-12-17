---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-17-hua-approval-audit

English | [中文](2026-12-17-hua-approval-audit.zh.md)

## Summary

Adds an ignorable Hua spend approval audit event.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-17-hua-approval-audit
baseline: false
changes:
  - root: "event:hua/approval"
    previous: null
    after: "edca89cd03b47eb727c5b29b4731e52d9d1a5b0e59f58ce41685ec7dc2435c34"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Existing session records remain unchanged. New readers preserve and expose hua/approval as audit-only request and result records, and do not use it to reconstruct model history or authorize execution. Older readers can skip the event because every write carries ignorable: true and omitting the audit record does not alter session reconstruction or tool execution.

<a id="verification"></a>
## Verification

source hua/scripts/engineer-env.sh E2 >/dev/null && pnpm exec vitest run hua/packages/agent/agent-kit/tests/index.spec.ts hua/packages/agent/policy/tests/host.spec.ts hua/packages/agent/tool-generate/tests/index.spec.ts: 40 tests passed. source hua/scripts/engineer-env.sh E2 >/dev/null && pnpm exec tsc --build hua/packages/agent/policy/tsconfig.json hua/packages/agent/tool-generate/tsconfig.json --pretty false: passed.

<a id="dev-note"></a>
## Dev Note

None.
