---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-12-18-hua-session-inputs

[English](2026-12-18-hua-session-inputs.md) | 中文

## 概述

登记自由对话绑定与消息来源、链与参考片模型请求、旧版预授权估算及审批审计扩展。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-12-18-hua-session-inputs
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-24-session-auto-resume-source"
    after: "ee8bf46e3bd45d09f64a9ab46be6c04c8a9e99cc6746e9f038307c0f239618ec"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-24-session-auto-resume-source"
    after: "0a162fb400bc0b500f5eb85155687d02fab39d345c231dc3d2776419eb72e97f"
    decision: same-version
  - root: "event:hua/approval"
    previous: "2026-12-17-hua-approval-audit"
    after: "31c832fce10979c5e73288cc3a9fa0143cb33bb0fa93e2950b66e5e2b164fb97"
    decision: same-version
  - root: "event:hua/chain-request"
    previous: null
    after: "bd832b9928923240553128444c2543cafaabe4c2a5146bcc4bc43ffe663cbbc9"
    decision: same-version
  - root: "event:hua/free-chat-binding"
    previous: null
    after: "72b7bb426212406bf3bba581f95bba3445ca88fa170e14fbda5179ba6b382aa0"
    decision: same-version
  - root: "event:hua/reference-request"
    previous: null
    after: "449668dd1348695d59f9cbe75de47aec57e36715c22ea202180c481b61242b4b"
    decision: same-version
  - root: "event:hua/spend-authorized"
    previous: null
    after: "915bbe55b1bc4ea70b5b9d149959cd2aee21439b5d55aa2032cb8a61cb67cb6d"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-24-session-auto-resume-source"
    after: "296698a505d2c7b2eba444c882fd74a66a4f823eb55a5dea923e4333a6170f9c"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-24-session-auto-resume-source"
    after: "fa79ea44ff46e93834c5b9080ea1a46e8e9a11c95a9c7ba45b9ca163e7ef96c6"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

新读者在没有绑定时不选择预设或知识库，缺少请求事件时返回空记录，接受缺少 sessionSpent 的审批记录和所有原有审批结论，并保留旧版预授权事件的读取能力。旧读者可以跳过标记为可忽略的未知事件。消息、收件箱与标题请求中的 hua-free-chat 来源随普通消息正文保存，旧读者无需解析检索元数据即可保留正文。allowed-session 结论与已用金额仅供审计，读取记录不会授予工具执行权限。

<a id="verification"></a>
## 验证

持久化 schema、版本头、链回放和参考片视觉调用共 102 项测试通过。自由对话与审批策略 Host 共 25 项测试通过。

<a id="dev-note"></a>
## 开发备注

无。
