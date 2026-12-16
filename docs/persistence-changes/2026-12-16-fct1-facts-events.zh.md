---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-16-fct1-facts-events

[English](2026-12-16-fct1-facts-events.md) | 中文

## 概述

新增三个用于审计与水位恢复的 hua facts 信息型 Session 事件。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-16-fct1-facts-events
baseline: false
changes:
  - root: "event:hua/facts-injected"
    previous: null
    after: "d602bcf60df7fad35f6cde538f23b2010a27de300b51002323d0c95fe3d5edf6"
    decision: same-version
  - root: "event:hua/facts-read-failed"
    previous: null
    after: "353f00007eb06532ec03b6462613cb35323cad9eb80d94aafd7272a7684c5ccd"
    decision: same-version
  - root: "event:hua/facts-watermark"
    previous: null
    after: "e779ed5ea9b0123defc9cfd1848a05741958809296bf12d114dea34bbe176bcf"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

这些事件标记为可忽略，因为它们不参与模型可见输入的重建。facts 消息仍以带 source 元数据的 user/message 记录。读取者跳过这些事件时可能重新扫描变化或再次注入概况，但不会丢失已记录消息。SESSION_FORMAT_VERSION 保持不变。

<a id="verification"></a>
## 验证

source hua/scripts/engineer-env.sh E4 >/dev/null && pnpm exec vitest run hua/packages/agent/facts/tests/facts.spec.ts packages/core/session-store/tests/plugin-records.spec.ts --reporter=dot：26 项通过。build:artifacts 与 build:check 通过。

<a id="dev-note"></a>
## 开发备注

无。
