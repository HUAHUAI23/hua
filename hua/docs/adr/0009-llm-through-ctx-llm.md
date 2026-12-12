# ADR-0009：桌面端所有 LLM 调用都走 `ctx.llm`，不引入 Vercel AI SDK

- 状态：已接受（2026-12-12）
- 日期：2026-12-12

## 背景

mina 的链路在 14 个文件中通过 Vercel AI SDK 6 调用 LLM（`streamChainText`）。harness 的 LLM 调用统一经过 `ctx.llm`，由 adapter 适配各家协议；Agent 的调用写入 Session。

## 决定

- 桌面端不依赖 `ai` / `@ai-sdk/*`。
- `@hua/chains` 用 `ctx.llm` 实现一个兼容层，签名与 mina 的 `streamChainText` 保持一致（流式文本、用量、取消、错误分类与重试标记）；移植过来的链代码只替换 import。
- 用户在 BYOK 设置页中添加的 LLM 连接，由 B3 注册为 `ctx.llm` 的 provider；链、Agent、会话标题生成等使用同一套连接、用量统计和取消机制。

## 代价

需要编写和维护兼容层；mina 中依赖 AI SDK 特有功能（例如结构化输出辅助函数）的地方需要逐个改写。
