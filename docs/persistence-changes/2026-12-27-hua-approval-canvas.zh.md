---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-27-hua-approval-canvas

[English](2026-12-27-hua-approval-canvas.md) | 中文

## 概述

画布生成的审批记录保留报价时的画布 ID。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

canvasId 为可选字段。缺少该字段的旧审批记录含义不变。旧读者忽略新增字段，回放审批记录不会重复扣费。

<a id="verification"></a>
## 验证

花费策略测试在审批中途切换画布，验证两条审批记录和提交的生成任务仍指向原画布。

<a id="dev-note"></a>
## 开发备注

无。
