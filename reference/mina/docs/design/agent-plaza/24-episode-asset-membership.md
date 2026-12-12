# 24 · 本集资产：建在哪一集，就属于哪一集

状态：已实施（2026-11-26，main）。依据：灰度会话 `agent_session_c25e5b66…`（16 个镜头只带场景与道具图，人物全丢），
对照 `agent_session_bac180c0…`（同样的建法，人物却登记到了本集）。原则：永远不要强制——补登记、补事实、写一句标准。

## 1. 根因

“这个资产属不属于本集”只看 `episode_assets` 登记。写分镜、镜头编译、节点修订、工作台“本集”资产列表都只认它。
而登记只有**抽取资产**这一步会写，且只登记它这次产出里列到的资产：

| 建资产的路径 | 登记本集 |
|---|---|
| 抽取资产（`assets.extract`） | 只登记产出里列到的 |
| 用上传图建（`use_attached_image`） | 不登记 |
| 修订资产新建 / 加状态（`assets.curation`） | 不登记 |

c25e：主讲人用上传图建；抽取时 Agent 交代“不要重复创建”，模型又发现身份卡与文案的服装冲突，把主讲人放进 `unresolved`、没列进产出；
同事和三套造型由修订资产建。于是本集只登记了 3 个场景、2 个道具。bac180c0 的抽取把主讲人列进了产出，所以登记上了——
同一件事取决于模型这一次怎么写。后果：分镜 v1 零人物引用，v2 的 21 处引用靠 Agent 在指令里点名；编译查不到，人物图全丢；
警告写成“可能已改名或删除”，Agent 没读就说“均已绑定”。补救时定向修订 16 镜，每镜正文被换成一句修改说明（v3 只剩 3282 字）。

## 2. 修复

| # | 内容 | 位置 |
|---|---|---|
| 一 | Agent 工作区里建资产、加状态、绑定上传图，都登记到工作区这一集（一个工作区只有一集） | 端口 `AssetStore.linkToEpisode`；适配层 `useImage` 绑图后登记、`linkToEpisode` 按资产/状态 ref 登记；`revise_assets` 完成时按结果里的 `assetChanges.refs` 登记；`edit_asset_image` 登记目标；依赖 `episodeAssets: episodeAssetsService`（`addManualLink`） |
| 二 | 抽取：原文里出场的已有身份照抄身份卡写一项，本集记下用到它而不改它；场景状态/视角里写明在场的具名人物（`population.subjects`）也算本集使用 | `assets/extract/prompt.ts`；`extract/chain.ts` `presentSubjects` 并入 `usedRefKeys` |
| 三 | 兜底：分镜、编译、节点修订的资产清单 = 本集已登记 + 文本实际写到的引用 | `episodeScopedAssets(context, named)`；三处调用分别传请求+当前分镜、本次编译的镜头正文、请求+节点提示词 |
| 四 | 编译结果在摘要里点名“哪些镜头没带上分镜写到的引用、缺哪些” | `compile_shots` 完成时按 `source_reference_stale` 警告汇总 |
| 五 | 分镜差量修订：每块是修订后的完整正文，不用“其他保持不变”代替；某镜正文比上一版短一半以上（且少 200 字以上）时结果里写明；`write_storyboard` 可从旧版本接着改（`from` → `baseVersion`，差量合并与整份重写都以该版为底稿，结果仍写成当前版的下一版） | `storyboard/chain.ts`（`draftSource`）；`authoring.ts` `shrunkShots`；契约 `write_episode_storyboard.baseVersion`；`loadRevisionBase` |

不做：长剧工作台里修订资产的登记语义不变（仍由抽取登记）；登记写失败不影响产出资产本身。

## 3. 灰度会话 c25e 的善后

- 分镜现在是坏掉的 v3：工作台分镜审阅页“恢复此版本”回到 v2，或上线后让 Agent `write_storyboard` 带 `from: 2`。
- 人物登记：第三点上线后，编译按分镜写到的引用自动带上人物，无需改数据；若要工作台“本集”列表立刻出现人物，需另写补登记脚本（写灰度库，需用户同意）。
- 重新编译全部镜头；是否重新生成视频由用户定（花积分）。

## 4. 验证

`bun run typecheck`、`check:boundaries`、API 离线全量；新增测试：适配层登记（绑图、按 ref）、修订结果登记、编译摘要点名缺引用镜头、
分镜 `from` 与变短提示、`episodeScopedAssets` 带上文本引用、`presentSubjects`、整份重写以旧版为底稿的上下文。无数据库结构变更。
