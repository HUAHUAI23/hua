# @hua/provider-callers

本包定义桌面 Host 与云端网关共享的厂商 caller 接口。caller 接收 `ProviderCallContext`，通过调用方注入的 Fetch 兼容 `HttpTransport` 发起请求，因此共享代码不依赖 Node 或 Bun 专有 API。

`ApiFormat`、`ProviderStart` 和 `ProviderPoll` 描述统一的 start、poll、cancel 结果。具体厂商适配器在后续任务中实现，当前包不包含任何厂商 HTTP 地址、认证逻辑或重试策略。
