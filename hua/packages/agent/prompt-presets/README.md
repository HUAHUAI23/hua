# @hua/prompt-presets

自由对话的创作提示词由 Host 的 `ctx.promptPresets` 管理，Typert Remote 命名空间为 `promptPresets`。调用方取得渲染结果后自行决定何时发送。

- `list(category?)` 按分类精确筛选，先返回内置模板，再按创建顺序返回用户模板。`get(id)` 读取一条。每条的 `variables` 按首次出现顺序列出所需变量。
- `create({ name, category, template })` 创建用户模板，`update(id, patch)` 至少提供一个有效字段，省略或显式传入 `undefined` 的字段保留原值。`delete(id)` 软删除。内置模板的个人版本按固定的 `builtin:` 标识保存，覆盖显示默认值，删除个人版本即恢复当前默认值。更新和删除可传末位参数 `expected` 校验上次读取的名称、分类和正文，内容冲突时不写入。用户模板使用 UUIDv7，由 `@hua/db` 在同一事务写入 `prompt_presets` 和备份队列（实体类型 `prompt_preset`）。
- `render(id, { 主题: '雨夜' })` 将模板中的 `{{主题}}` 替换为原样文本。变量名由中英文字母等 Unicode 字母、数字和下划线组成，不能以数字开头，最长 64 个字符。允许括号内两端有空白。缺少或多传变量、占位符不完整均报错。变量值只替换一次。模板与渲染结果各限 64 KiB（UTF-8）。
