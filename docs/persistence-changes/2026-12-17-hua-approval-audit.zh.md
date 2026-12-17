---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-17-hua-approval-audit

[English](2026-12-17-hua-approval-audit.md) | 中文

## 概述

新增可由旧读取器忽略的 Hua 花费审批审计事件。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

已有 Session 记录保持不变。新读取器保留并展示 hua/approval 请求和结果审计记录，但不会用它重建模型历史或授权工具执行。旧读取器可以跳过该事件，因为每次写入都带有 ignorable: true，省略审计记录不会改变会话重建或工具执行。

<a id="verification"></a>
## 验证

source hua/scripts/engineer-env.sh E2 >/dev/null && pnpm exec vitest run hua/packages/agent/agent-kit/tests/index.spec.ts hua/packages/agent/policy/tests/host.spec.ts hua/packages/agent/tool-generate/tests/index.spec.ts：40 项测试通过。source hua/scripts/engineer-env.sh E2 >/dev/null && pnpm exec tsc --build hua/packages/agent/policy/tsconfig.json hua/packages/agent/tool-generate/tsconfig.json --pretty false：通过。

<a id="dev-note"></a>
## 开发备注

无。
