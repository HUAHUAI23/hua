# @hua/tool-reference

Host 只装配一次 `@hua/tool-reference/host`。它登记本地存储，启动时对账未结束的运行，在异步作业中保留发起会话和调用 ID。每次访问重新核对会话画布及项目。原片必须是同域画布中已上传的视频或视频生成结果。不能靠传入媒体 ID 扩大访问范围。

Host 的 `routes` 数组逐项设置 `provider`、`model`、`maxFrames`、`maxOutputTokens`、`tokensPerFrame`、`messageOverheadTokens`、`currency`（CNY 或 USD）、`inputPerMillion` 和 `outputPerMillion`。模型键为 `provider/model`。未配置时可用本地功能，拒绝外发。视觉能力与上下文上限由 LLM 适配器解析。
