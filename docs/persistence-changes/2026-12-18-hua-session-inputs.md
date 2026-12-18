---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-18-hua-session-inputs

English | [中文](2026-12-18-hua-session-inputs.zh.md)

## Summary

Records free chat bindings and message sources, chain and reference video requests, the legacy spend estimate and the extended approval audit.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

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
## Compatibility

New readers start without a preset or collection when no binding exists, return empty request histories for absent events and accept approvals without sessionSpent and all prior conclusions. The legacy spend event remains readable. Older readers can skip unknown ignorable events. The hua-free-chat source accompanies ordinary message content in messages, the inbox and title requests, so readers can retain the text without interpreting the retrieval metadata. The allowed-session conclusion and spent amount are audit data. Reading them grants no permission to run a tool.

<a id="verification"></a>
## Verification

The persistence schema and epoch header tests, chain replay and reference video vision tests passed together (102 tests). The free chat and policy Host suites passed (25 tests).

<a id="dev-note"></a>
## Dev Note

None.
