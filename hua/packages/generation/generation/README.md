# @hua/generation

GEN 提供图片、视频和音频生成的 Host 服务定义。它维护 `ModelSpec` 与 caller 注册表，解析参数默认值，检查媒体能力，计算估价，并把已验证任务交给选定的连接。

## 边界

- `ModelSpec` 只描述模型语义，不执行网络请求。
- caller 通过 `@hua/provider-callers` 的注入式 HTTP transport 发起请求。
- `submit` 将路由的 `baseUrl`、`taskId`、`submissionToken` 和 `signal` 传给 caller。任务 ID 与提交 token 不会自动写入 HTTP 请求，路由仅在 Host 内用于本次操作。
- 持久任务、轮询恢复、结果下载和媒体入库由 TSK 与 MED 负责。
- 生成不经过 `ctx.llm`，也不注册 Agent 工具或 UI。

## 扩展

模型 adapter 注册 `ModelSpec` 与 `ModelCaller`，公共目录由 `@hua/model-catalog` 提供。`ctx.generation.validate` 的结果可直接交给 TSK 保存和提交。
