# ADR-0015：允许追加时标记可忽略的 Session 事件

- 状态：已接受
- 日期：2026-12-15
- 相关：FCT-1 Issue #105

## 背景

Session event envelope 已支持 `ignorable: true`，读取方遇到未知且带此标记的事件时可以安全跳过。当前 `Session.append()` 无法设置该字段，Session 插件无法在写入时表达已确认可丢弃的审计与水位事件。

## 决定

为单条 append 与批量 `SessionEventInput` 增加可选的 `ignorable: true` 写入选项，并由 Session Store 将该字段保存在 event envelope 中。只有事件拥有者才能为自己声明的事件设置该标记，且必须确认读取者跳过事件不会改变 Session 或模型输入重建。已有的必读事件类型不得在 append 时设置该标记。现有 `surfaceOp` 与 `sourceEventSeqs` 规则保持不变。

该扩展不改变 Session 格式版本。没有标记的未知事件仍使读取失败，避免读取方静默丢弃可能影响重建的记录。

## 理由

FCT-1 的三个 facts 水位与审计事件只支持去重和诊断。旧读取方跳过它们可能导致重新扫描或再次注入概况，但不会使已记录的模型输入无法恢复。模型可见事实仍由 `user/message` 及其 source 持久化。

## 影响

Append API 与 Session Store 类型需要一同更新。Session envelope 持久化目录记录该字段；FCT-1 将三个 facts 事件标为可忽略，并覆盖旧读取方跳过水位事件后重新注入概况、仍可回放消息正文的兼容行为。
