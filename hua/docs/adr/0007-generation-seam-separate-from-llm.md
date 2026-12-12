# ADR-0007：图片和视频生成使用独立的 `ctx.generation`，不并入 `ctx.llm`

- 状态：提议
- 日期：2026-12-12

## 背景

`ctx.llm` 面向流式对话与工具调用。图片和视频生成是非流式、常常异步（提交 → 轮询 → 下载）、带媒体槽位与计费维度的调用。

## 决定

新建 `ctx.generation` 服务，按 harness capability seam 的方式组织：服务定义 + 每种 API 格式一个 adapter 插件（`generation-openai-images`、`generation-volcengine-ark`、`generation-google-genai`、`generation-cloud`）。内部移植 mina 的三层结构：ModelSpec / ConnectionSelector / ModelCaller。视觉理解（看图、看视频）继续使用 `ctx.llm` 的多模态输入。

## 理由

两者的语义差异很大，强行合并会让两边都难用；独立之后，新增模型只需要下发目录，新增 API 格式只需要新增一个 adapter。
