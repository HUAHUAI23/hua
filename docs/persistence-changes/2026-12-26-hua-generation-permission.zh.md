---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-26-hua-generation-permission

[English](2026-12-26-hua-generation-permission.md) | 中文

## 概述

补录会话生成权限选择事件与链请求中可选的 prompt.source 字段。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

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
## 兼容性

旧读取器可跳过标为可忽略的权限事件，忽略 prompt.source。新读取器在没有权限选择记录时采用配置默认值，也接受没有来源字段的提示词。

<a id="verification"></a>
## 验证

通过 scripts/persistence-schema.spec.ts 和 scripts/persistence-epoch-header.spec.ts 检查仓库事件发现与头部兼容性。

<a id="dev-note"></a>
## 开发备注

无。
