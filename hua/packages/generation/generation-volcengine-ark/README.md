# @hua/generation-volcengine-ark

火山方舟（Volcengine Ark）格式（`volcengine-ark`）的 Cordis Host adapter 插件，为 `@hua/generation` 注册 Seedream 图片与 Seedance 视频 caller。

## 职责与注册范围

- 依赖 `ctx.generation`，通过 `ctx.generation.registerCaller` 注册全部内置火山 Ark caller：
  - 图片（同步）：Seedream 5.0 Pro、Seedream 5.5
  - 视频（异步）：Seedance 1.5 Pro、Seedance 2.0、Seedance 2.0 Fast、Seedance 2.0 mini、Seedance 2.5、Seedance 2.5 Flash
- 对应的 `ModelSpec` 与公开目录条目由 `@hua/model-catalog` 注册；本插件只负责注册与释放 caller，不重复注册模型。
- 插件卸载时通过 `ctx.effect` 释放全部 caller disposer 并清理本地 mock 任务状态，不保留连接、HTTP 客户端或密钥引用。

## 运行模式与 BYOK 约束

- 在 `@hua/generation` 之后挂载此插件（已接入 `hua/bundle/hua-base/cordis.patch.yml`）。
- 默认及 `HUA_MODEL_MODE=mock` 下走本地离线 fixture 回放：请求仍经过真实的 Seedream/Seedance caller 校验与报文构造，但不读取钥匙串密钥，也不调用外部 `transport`。
- 只有显式设置 `HUA_MODEL_MODE=real` 时，才使用由 `ctx.generationRouteResolver.resolve` 提供的 BYOK 路由（含校验后的 HTTPS `baseUrl` 与鉴权 `transport`）发起真实请求。
- 仅接受 `source === 'byok'` 的路由，拒绝跨来源（如 `cloud`）调用。
