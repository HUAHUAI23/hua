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

## 选用精简版

下载 [compact.json](compact.json) 原文件，在画布设置的「提示词包」中点「导入」，核对「精简提示词（试用）」的内容后点「激活」。导入只创建独立副本。切回时激活原来的个人包，或点「恢复默认」使用旧版。尚无真实模型对比结论，内置默认值不变。

对照来源为 `reference/mina/apps/api/src/modules/agent/chains/prompt-pack/{zh-Hans,en}` 的同名 Markdown。按 [创作自主原则](../../../../reference/mina/docs/design/agent-plaza/46-creative-autonomy.md) 精简可编辑段。下表同时适用于中英文。链的系统和输出协议仍由 Host 装配，包文件不携带协议、权限或包的激活状态。

| 提示词 | 精简版取舍 | hua 链保留的约束 |
| --- | --- | --- |
| writing.screenplay | 采用新版 16 段。用证据、因果与对白容量代替固定节拍和钩子要求，区分整理与改编。 | screenplay 保留原话、称谓、顺序和 Markdown 纯正文，禁止 @ref。工作台分步创作仍用自己的方法模块与启用判断。 |
| style.bind | 采用新版 10 段。区分全局与局部的影响，去掉固定提炼步骤与配色偏好。 | style 按 current 区分完整 JSON 与局部更新，保留未改字段。 |
| assets.extract | 改写为前五段和授权段。保留别名、重名、持续造型与继承依据，删去六段参考图制作指导，提取只产生差异。 | assets_extract 保留清单匹配、原文证据、临时引用及确认后分配 ID，禁止工具调用、写入与生图。 |
| writing.storyboard | 采用新版 35 段。保留局部修订范围与画布绑定依据，让模型按信息与时长安排镜头、表演和转场。 | storyboard 保留 #shot、稳定镜号、整数时长、构图时间、接续、首帧、对白顺序和清单引用。 |
| production.storyboard_to_video | 采用新版的连续性与摄影依据，改写范围、选图和起幅三段。移除固定厂商与参考图排序偏好，避免引入 mina 专用标记。 | shots_compile 只处理 shotIds 指定的一镜，沿用 @名称 和状态键，保留手改、时长、首帧段和本地编译器能力检查。 |
| production.review | 保留新版空间依据，改写证据、对照与结论。只读计划或已有看片记录，避免暗示看过未提供的帧。 | review 原样引用本镜依据，保留 JSON、unknowns、不执行重做和费用限制。 |
| production.watch | 采用新版可见证据段，省去与外层重复的观察指令。 | watch 保留源秒数、声音未知、对照字段与缺失媒体标记。 |

mina 其余入口没有对应的可选链键。conversation.general 属于对话与画布工具，assets.curation 属于资产维护，production.single_shot 和 production.node_form_revise 针对单镜生成和节点编辑，reference.analyze 拆解参考片。它们的工具或写入范围不适用于上述七链。writing.novel、writing.episode_plan、writing.episode_breakdown 用于小说和分集，不替换剧本链及工作台规则。
