# @hua/ui-settings-models

Hua 模型目录与 BYOK 连接设置客户端插件。

## 职责

- 在设置页注册 `hua-models`（模型与连接）、`hua-usage`（用量）和 `hua-prompts`（提示词模块）三个导航分区。
- 提示词模块页调用 `@hua/prompt-packs` Remote API（`promptPacks.list` / `save` / `reset` / `watch`），按 7 条执行链与双语（`zh-Hans` / `en`）展示中间可编辑模块及修订号，支持编辑正文、启用/停用、恢复默认，并在修订号冲突时保留本地草稿且支持同步修订号或重载最新内容；内置系统协议与输出协议保持只读锁定、不可编辑。
- 模型与连接页展示已注册的 LLM / 图片 / 视频（及音频）模型目录与用户的 BYOK 连接列表。
- 仅显示 Host 返回的密钥掩码状态，不在客户端存储或回显明文密钥。
- 「新增连接」弹窗（`ConnectionDialog`）分三步：用途、厂商、连接信息。厂商、官方地址、API 格式和模型全部来自 `connections.vendors`，本包不另存。官方渠道只需填写密钥；中转站还需填写地址。连接名称自动生成，可以修改。
- 可用模型、模型名对应、权重和 API 格式放在默认收起的「高级设置」中，有改动时收起状态显示「已修改」。模型用可搜索的多选（`ModelPicker`），默认允许全部；登记表不知道模型的厂商（`compatible`）必须添加至少一个模型名，此时该项直接显示。
- 编辑已有连接直接打开连接信息。Host 不返回地址和密钥：留空表示不改，填写新地址时必须重新填写密钥。启用和停用不需要地址或密钥。
- 保存后自动测试一次（`connections.test(id)`，不产生生成费用），用一句话说明结果。失败时可以返回修改，已填写的内容保留。没有检查密钥时（模拟模式、上游没有免费检查方式）只说明做了什么，不显示为可用。某项用途正在使用云端时，保存后可以一键改用自己的连接。
- 提供各能力（`llm`/`image`/`video`/`audio`）的 BYOK / cloud 互斥来源开关（无隐式回退），以及订阅 `hua/generation/connection-health` 实时更新连接健康/熔断状态与权重。
- 用量页调用 `@hua/usage` Remote API（`huaUsage.breakdown`），按时间范围、模型与来源展示调用次数、成功/失败数与 BYOK 参考费用明细，覆盖空状态、加载态与错误态。
- 模型与连接页的「对话模型价格」列出 `connections.listChatModelPrices` 返回的每个对话模型，标明价格来源（内置、自己填写、未知），按每百万 token 查看并填写输入、输出、缓存读取、缓存写入单价与币种（CNY/USD），可恢复内置价格或清除自己填写的价格。
- 其他客户端插件发出 `hua/models/open-price`（`provider/model`）事件即可打开设置页并展开该模型的价格表单；本插件经 `settings/open-section` 打开设置面板。
- 所有样式使用 harness `--dsw-alias-*` 语义 token（ADR-0008），所有文案通过中英文 i18n 字典提供。
