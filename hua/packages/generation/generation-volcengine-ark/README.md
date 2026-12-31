# @hua/generation-volcengine-ark

火山方舟（Volcengine Ark）格式（`volcengine-ark`）的 Cordis Host adapter 插件，为 `@hua/generation` 注册 Seedream 图片与 Seedance 视频 caller。

## 职责与注册范围

本插件声明 `shareProtocol: true`，允许[中转站插件](../../../docs/design/upstream-plugins.md#2-复用火山协议)通过 `protocol: 'volcengine'` 复用图片、视频调用器和免费检查。

- 依赖 `ctx.generation` 和 `ctx.connections`，通过 `registerGenerationVendor` 注册模型、调用器、路径与连接测试：
  - 图片（同步）：Seedream 5.0 Pro、Seedream 5.5
  - 视频（异步）：Seedance 1.5 Pro、Seedance 2.0、Seedance 2.0 Fast、Seedance 2.0 mini、Seedance 2.5、Seedance 2.5 Flash
- 模型参数、能力、参考素材限制和价格由本插件的 `src/volcengine` 声明。
- 插件卸载时释放调用器并清理模拟轮询状态，不保留连接、HTTP 客户端或密钥引用。离线视频任务号包含独立的 UUID、时长和是否返回尾帧。重新启用或重启后，按原号查询即可取回对应结果，无需重新提交。

## 运行模式与 BYOK 约束

裸域名按方舟默认前缀读取 `/api/v3/models`，带路径的地址保留原前缀。中转站还可通过 `/v1/models` 提供模型目录。

- 在 `@hua/generation` 和 `@hua/connections` 之后挂载此插件（已接入 `hua/bundle/hua-base/cordis.patch.yml`）。
- 默认及 `HUA_MODEL_MODE=mock` 下走本地离线 fixture 回放：请求仍经过真实的 Seedream/Seedance caller 校验与报文构造，但不读取钥匙串密钥，也不调用外部 `transport`。
- 只有显式设置 `HUA_MODEL_MODE=real` 时，才使用由 `ctx.generationRouteResolver.resolve` 提供的 BYOK 路由（含校验后的 HTTPS `baseUrl` 与鉴权 `transport`）发起真实请求。
- 仅接受 `source === 'byok'` 的路由，拒绝跨来源（如 `cloud`）调用。
