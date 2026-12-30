---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-30-hua-knowledge-catalog

[English](2026-12-30-hua-knowledge-catalog.md) | 中文

## 概述

移除对话模板绑定事件。新对话上下文快照只保留知识库清单分段。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

绑定事件只写日志，写入时带有 ignorable: true。新读取器跳过该事件，旧读取器在没有绑定事件时默认未选择预设。两者均直接回放 user/message 正文。删除的快照标识不参与正文还原，来源类型、快照形式和分段保持不变。

<a id="verification"></a>
## 验证

free-chat 测试从 JSONL 恢复会话，比对原消息并在下一轮读取重命名后的文件路径。会话展示层跳过未知且可忽略的记录。

<a id="dev-note"></a>
## 开发备注

无。
