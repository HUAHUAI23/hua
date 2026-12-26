# CHN 提示词包

`prompts/<语言>/<mina 入口键>.md` 保存每条链的可编辑默认模块。用 `## [key] 显示名称` 开始一个模块，正文按文件顺序组装。模块键以小写字母开头，后续可用小写字母、数字和连字符。改名或移动时保留原键，便于后续按键应用用户覆盖。键和显示名称各自在文件内唯一。

文件开头的说明不进入提示词。单独一行的 `<!-- enabled: false -->` 将模块设为默认停用。代码围栏中的标题和标记原样保留。正文统一为 LF 并去掉首尾空白后计算 SHA-256。每个文件至少保留一个启用的模块。

## 离线构建

在仓库根目录加载工程师隔离环境后执行以下命令。构建只依赖 Node 和包内源码，无需启动 Host、数据库或模型服务。

- `pnpm --filter @hua/prompt-packs compile` 从两种语言的 Markdown 重新生成 `src/generated.ts`。源文件和产物一起提交。
- `pnpm --filter @hua/prompt-packs check` 只校验，不写入。缺少任一语言或链、存在额外文件、模块重键、两种语言的键集不一致或产物过期时失败。
- `pnpm exec vitest run hua/packages/content/prompt-packs/tests` 验证解析、静态读取和产物一致性。

## 读取默认模块

`getPromptPack('writing.screenplay', 'zh-Hans')` 按 [CHN §1](../../../docs/modules/CHN.md) 的 mina 入口键和语言读取静态索引。按 `order` 遍历键，从 `byKey` 读取模块。中英文各自保留源文件顺序。包的 `digest` 是有序模块数组 JSON 的 SHA-256，改顺序、标题、默认启用状态或正文都会更新。单个模块用 `getPromptModule(chain, locale, key)` 读取，键不存在时抛错。

## 个人包

本机所有者通过 `ctx.promptPacks` 或同名 Remote 的 `catalog` 查看包、模块总数及生效状态。内置包 ID 为 `builtin`，只读。用 `createPackage` 建空包、`copyPackage` 复制指定版本、`updatePackage` 修改名称与说明、`activatePackage` 切换、`deletePackage` 删除未生效的个人包。激活时还要提供目录中的 `activeRev`。导出和导入通过 `exportPackage` 与 `importPackage` 传递 `hua.prompt-package.v1` JSON 字符串。导入生成独立的未激活包。

`readPackage(id, chain, locale)` 返回包和有序模块。用 `replaceModules(id, chain, locale, items, expectedRev)` 保存该清单，保留既有模块的 key，新增时省略 key，省略整项表示删除。每项还要传 name、content 和 isEnabled。修改清单或元数据时传包的 rev，收到 conflict 时用返回的当前版本和 draft 处理冲突。预览通过 `preview` 读取只读的系统协议、已启用模块、输出要求及完整提示词。协议来自链插件。

Host 的 `capture` 一次读取生效包和指定语言的模块。设置页的 `list` 和 `watch` 为每项附上包 ID、选择版本和模块修订号。调用 `save`、`reset` 时把读取时的 `{ packageId, activeRev, rev }` 作为最后一个参数传回。即使切回原包也会报 `HUA_PROMPT_PACK_REV_CONFLICT`，当前内容不变，草稿留在编辑器。首次覆盖内置模块会复制并激活个人包，返回新包的版本并通知所有链与语言的订阅者。升级时已有覆盖自动转入个人包，保留停用状态。包与模块经 `writeSyncable` 备份，生效选择保留在本机。
