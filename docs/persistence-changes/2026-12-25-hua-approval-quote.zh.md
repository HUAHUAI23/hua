---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-25-hua-approval-quote

[English](2026-12-25-hua-approval-quote.md) | 中文

## 概述

在 Hua 审批审计中加入实际提交的计价规格，以及云端报价的价格版本和截止时间。同时登记此前改动已加入但未登记的链请求上下文可选字段。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

新增字段均为可选。已有审批记录仍然有效，展示时不显示规格和截止时间。旧读取方可以忽略新增字段，hua/approval 仍是可忽略的审计数据，不授予花费权限。报价不含账号 ID 和环境。缺少新增上下文字段的已有链请求仍然有效。

<a id="verification"></a>
## 验证

policy、tool-generate 和 tool-flows 测试覆盖写入的审批记录。ui-cards 组件测试和会话快照回放了包含与不含新字段的记录。chains 测试覆盖链请求上下文。

<a id="dev-note"></a>
## 开发备注

无。
