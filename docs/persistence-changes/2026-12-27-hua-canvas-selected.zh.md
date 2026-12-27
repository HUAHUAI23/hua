---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-27-hua-canvas-selected

[English](2026-12-27-hua-canvas-selected.md) | 中文

## 概述

可忽略事件 hua/canvas-selected 记录操作会话、画布及选择来源。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

旧读者可跳过此事件。没有选择记录的旧会话继续沿用原主画布。回放选择不会创建画布或变更主会话。

<a id="verification"></a>
## 验证

画布工具契约测试已验证日志重建、检查点恢复、目标被删后重新选择和两会话并发编辑。

<a id="dev-note"></a>
## 开发备注

无。
