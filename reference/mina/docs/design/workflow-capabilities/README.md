# 通用步骤编排：阶段能力取代阶段角色

> 日期：2026-11-04 · 状态：已实施（不兼容旧剧本，见 §6）
>
> 剧本工作台的步骤引擎此前把「分集细纲 → 分集正文」写死为必选的最后两个阶段。本次把它改成通用的编排引擎：
> 分集细纲、分集正文只是两个阶段模板，可选、可删、可调序；同一引擎可以编排文案、广告短片、小说、分镜脚本等。

## 1. 原则

- **引擎只读能力，不读角色。** 引擎关心三件事：阶段是否按集推进（`episodic`）、每一步读什么（`context`）、作品交付什么（最后一个阶段的成果）。
- **模板只是模板。** `preset` 记录阶段由哪个模板创建，仅用于「恢复默认」和展示；`import-boundaries.test.ts` 禁止引擎代码读取 `preset` 或细纲/正文的稿件类型名。
- **一个概念一个位置。** 批次大小在阶段定义上；集数在剧本上；游标在 stage run 上；依据（basis）在每个稿件版本上。
- **旧结构只存在于迁移脚本。** 运行时代码不保留兼容分支。

## 2. 阶段的形状

```ts
PlaybookStage = {
  stage: number                // 身份；顺序由方法的 stageOrder 决定
  title: string                // 必填
  preset?: 'episode_outline' | 'episode_script'   // 来源，引擎不读
  locale, instruction, openingMessage?
  deliverable: PlaybookSection[]                  // 阶段成果，至少一个
  steps: PlaybookStep[]                           // 每步一份独立文本，最后一步写阶段成果
  episodic?: { batchSize, resumeStep, continuity } // 存在即按集推进
}
PlaybookStep.context = { includeInitialInput, sources? }  // 省略 sources 即「全部前序结果」
```

删除：`role`、`gate`、`batching`、`outputModel`、`contentFormat`、步骤的 `reads`/`readBindings`、上下文的 `mode`/`base`、剧本的 `batchSize`、文档的 `outlineSource`。
`normalizeScriptStage` 是阶段唯一的规范化：步骤 ID、输出范围（按 `episodic`）、最后一步交付与必须确认都由它推出。
方法快照 `schemaVersion: 4`，导入导出格式 `mina.script-playbook.v4`，市场结构标记 `script:v4`。

## 3. 引擎规则

| 规则 | 说明 |
|---|---|
| 集数 | 作品属性。按集阶段启动时若剧本还没有集数，进入 `awaiting_gate`；只问总集数，批次大小以阶段为准 |
| 同集过滤 | 默认时间线下，按集目标读取其他阶段的按集成果时只取目标集；整部作品的目标读取全部集 |
| 承接 | `continuity = N`：每集读取本阶段前 N 集已采用的成果（不读草稿） |
| 自动时间线 | 默认引用中尚未写出的结果直接跳过；作者显式选择的来源缺失则报错 |
| 作品交付 | 最后一个阶段的成果。阶段完成且（按集时）每集都已采用 → 剧本 `completed` |
| 导出 | 按集交付逐集导出（`kind: 'episodes'`），否则导出单份文档（`kind: 'document'`） |
| 导入制片 | 只接受按集交付（`SCRIPT_HANDOFF_REQUIRES_EPISODES`） |
| 重开 | 按集阶段重开必须指定集 |
| 拆分/合并集 | AI 改写该集在第一个按集阶段的成果；下游稿件通过「上游已更新」同步 |

生成、修订、同步共用 `ScriptStagesService.resolveStepContext` → `resolveExplicitScriptContext`，因此修订读到的上游、记录的依据与生成完全一致。人物卡不进入任何生成上下文（与独立步骤设计一致）。

## 4. 依据与「上游已更新」

- 依据（`basis_refs`）记录稿件实际读取的上游版本。按集内容只保留本集，外加本阶段承接窗口内的前几集。
- **依据按阶段边界向上追溯**：读到本阶段前面步骤的文本时，同时继承那份文本在本阶段以外的依据。无论作者怎样选择参考，上游改动都会到达阶段成果。
- 依据随版本保存（`script_document_versions.basis_refs`）：回退或恢复某个版本时，依据一并恢复；手工编辑保留当前依据。
- 文档、版本、待审稿的 `basis_refs` 都有 GIN 索引；被依据引用的旧版本不会被历史清理掉，「查看改动」始终可用。
- 采用不设上游前置条件：没有采用细纲也能采用正文，变化通过依据提示与同步处理。

## 5. 编排界面

- 任意阶段可上移、下移、删除（至少保留一个）；添加阶段时可选空白类模板，或服务端提供的分集细纲/分集正文模板（`GET /script-stage-templates`），可放在任意位置。
- 每个阶段有「按集推进」开关，开启后可设每批集数与承接集数；最后一个阶段标注「作品成果」。
- **模块是整个方法共用的库**，步骤按 key 引用。阶段的「本阶段模块」由其步骤实际使用的模块推出，不另存归属；「模块库」列出全部模块，按出处分组（当前阶段在前，出处阶段已删除的归入最后一组），没有被任何步骤使用的标为「未使用」。模块的 `stage` 只记出处，与 `preset` 同一原则。在某一步的模块设置里新建的模块直接挂到这一步；模块列表接口不再按阶段过滤。
- 工作台按 `batchSize` 判断翻页方式（大于 1 按批，等于 1 按集），不再按阶段编号或角色；阶段链接为 `?stage=stage_N`。

## 6. 升级

`bun run db:upgrade:workflow-capabilities [--purge-scripts]`（`src/db/upgrade-workflow-capabilities.ts`，可重复执行，单事务）：

1. 转换自有方法（`script_playbook_stages`）、平台默认方法（`platform_default_packs`）、创意市场方法包（`market_contents`，同时改 `structure_tag`）。旧形状只由其中的 `upgradeStageV3` 读取。
2. `--purge-scripts`：清空全部剧本及其运行记录（不可恢复）；方法、模块与制片数据不受影响。新代码不读旧运行数据，**上线前必须执行**。
3. 删除 `role/gate/batching/content_format`、`scripts.batch_size`、三张表的 `outline_source`；补 `script_document_versions.basis_refs` 与三个 GIN 索引；重建 `script_round_version_refs` 及其索引。

上线顺序：停写 → 演练（一次性库）→ 执行（带 `--purge-scripts`，需确认）→ 部署 → 再执行一次（应无改动）。
