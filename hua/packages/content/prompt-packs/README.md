# CHN 内置提示词包

`prompts/<语言>/<mina 入口键>.md` 保存每条链的可编辑默认模块。用 `## [key] 显示名称` 开始一个模块，正文按文件顺序组装。模块键以小写字母开头，后续可用小写字母、数字和连字符。改名或移动时保留原键，便于后续按键应用用户覆盖。键和显示名称各自在文件内唯一。

文件开头的说明不进入提示词。单独一行的 `<!-- enabled: false -->` 将模块设为默认停用。代码围栏中的标题和标记原样保留。正文统一为 LF 并去掉首尾空白后计算 SHA-256。每个文件至少保留一个启用的模块。

## 离线构建

在仓库根目录加载工程师隔离环境后执行以下命令。构建只依赖 Node 和包内源码，无需启动 Host、数据库或模型服务。

- `pnpm --filter @hua/prompt-packs compile` 从两种语言的 Markdown 重新生成 `src/generated.ts`。源文件和产物一起提交。
- `pnpm --filter @hua/prompt-packs check` 只校验，不写入。缺少任一语言或链、存在额外文件、模块重键、两种语言的键集不一致或产物过期时失败。
- `pnpm exec vitest run hua/packages/content/prompt-packs/tests` 验证解析、静态读取和产物一致性。

## 读取默认模块

`getPromptPack('writing.screenplay', 'zh-Hans')` 按 [CHN §1](../../../docs/modules/CHN.md) 的 mina 入口键和语言读取静态索引。按 `order` 遍历键，从 `byKey` 读取模块。中英文各自保留源文件顺序。包的 `digest` 是有序模块数组 JSON 的 SHA-256，改顺序、标题、默认启用状态或正文都会更新。单个模块用 `getPromptModule(chain, locale, key)` 读取，键不存在时抛错。

本包提供 `ctx.promptPacks` Host 服务。用户覆盖保存在 `prompt_modules`，按链、语言和模块键隔离，并使用预期修订号检查并发写入。`list` 按内置顺序返回覆盖或默认内容，`reset` 写墓碑后恢复对应默认模块。`assemble` 只把系统协议、启用的中间层模块和输出协议按固定顺序拼接，协议两端不进入用户可编辑数据。

迁移和 Host 服务由 `hua-prompt-packs` 插件注册。本机所有者通过 `promptPacks` Remote 调用 `list`、`save` 和 `reset`，保存时仅接收正文与启用状态。`watch(chain, locale)` 在首次连接、重连和该清单修订后返回当前模块，连续修改可合并。`assemble` 仅供 Host 使用。内置包随应用发布，数据库只保存用户覆盖。
