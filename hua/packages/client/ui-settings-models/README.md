# @hua/ui-settings-models

Hua 模型目录与 BYOK 连接设置客户端插件。

## 职责

- 在设置页注册 `hua-models` 分区，展示已注册的 LLM / 图片 / 视频（及音频）模型目录与用户的 BYOK 连接列表。
- 仅显示 Host 返回的密钥掩码状态，不在客户端存储或回显明文密钥。
- 提供 BYOK 连接的新增、编辑、启用/禁用与删除表单，覆盖厂商格式、Base URL、密钥写入、支持模型列表与权重校验。
- 所有样式使用 harness `--dsw-alias-*` 语义 token（ADR-0008），所有文案通过中英文 i18n 字典提供。
