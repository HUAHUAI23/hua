# @hua/ui-settings-models

Hua 模型目录与 BYOK 连接设置客户端插件。

## 职责

- 在设置页注册 `hua-models`（模型与连接）、`hua-usage`（用量）和 `hua-prompts`（提示词模块）三个导航分区。
- 提示词模块页调用 `@hua/prompt-packs` Remote API（`promptPacks.list` / `save` / `reset` / `watch`），按 7 条执行链与双语（`zh-Hans` / `en`）展示中间可编辑模块及修订号，支持编辑正文、启用/停用、恢复默认，并在修订号冲突时保留本地草稿且支持同步修订号或重载最新内容；内置系统协议与输出协议保持只读锁定、不可编辑。
- 模型与连接页展示已注册的 LLM / 图片 / 视频（及音频）模型目录与用户的 BYOK 连接列表。
- 仅显示 Host 返回的密钥掩码状态，不在客户端存储或回显明文密钥。
- 提供 BYOK 连接的新增、编辑、启用/禁用与删除表单，覆盖厂商格式、Base URL、密钥写入、支持模型列表与权重校验。
- 提供单连接连通性测试交互（调用 `connections.test(id)` 展示耗时或可操作错误提示）、各能力（`llm`/`image`/`video`/`audio`）的 BYOK / cloud 互斥来源开关（无隐式回退），以及订阅 `hua/generation/connection-health` 实时更新连接健康/熔断状态与权重。
- 用量页调用 `@hua/usage` Remote API（`huaUsage.breakdown`），按时间范围、模型与来源展示调用次数、成功/失败数与 BYOK 参考费用明细，覆盖空状态、加载态与错误态。
- 模型与连接页的「对话模型价格」列出 `connections.listChatModelPrices` 返回的每个对话模型，标明价格来源（内置、自己填写、未知），按每百万 token 查看并填写输入、输出、缓存读取、缓存写入单价与币种（CNY/USD），可恢复内置价格或清除自己填写的价格。
- 其他客户端插件发出 `hua/models/open-price`（`provider/model`）事件即可打开设置页并展开该模型的价格表单；本插件经 `settings/open-section` 打开设置面板。
- 所有样式使用 harness `--dsw-alias-*` 语义 token（ADR-0008），所有文案通过中英文 i18n 字典提供。
