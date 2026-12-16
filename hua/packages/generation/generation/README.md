# @hua/generation

GEN 提供图片、视频和音频生成的 Host 服务定义。它维护 `ModelSpec` 与 caller 注册表，解析参数默认值，检查媒体能力，计算估价，并把已验证任务交给选定的连接。

## 边界

- `ModelSpec` 只描述模型语义，不执行网络请求。
- caller 通过 `@hua/provider-callers` 的注入式 HTTP transport 发起请求。`submit` 将可选的 `ConnectionRoute.signal` 传给本次调用，取消信号不进入任务配置。
- 持久任务、轮询恢复、结果下载和媒体入库由 TSK 与 MED 负责。
- 生成不经过 `ctx.llm`，也不注册 Agent 工具或 UI。

## 扩展

模型 adapter 注册 `ModelSpec` 与 `ModelCaller`，公共目录由 `@hua/model-catalog` 提供。`ctx.generation.validate` 的结果可直接交给 TSK 保存和提交。
