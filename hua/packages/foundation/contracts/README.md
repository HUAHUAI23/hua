# @hua/contracts

Hua 跨模块共享的 zod schema 与推导类型（任务 F7a）。外部输入（IPC、Remote、工具参数、SQLite 中的 JSON）在边界上用这里的 schema 解析，同进程内的类型化调用直接使用推导出的类型，不重复校验。

## 内容

| 模块 | 内容 | 主要使用方 |
|---|---|---|
| `ids` | 各实体 id 的 schema：只接受小写 UUIDv7，输出 `@hua/ids` 的品牌类型 | 全部 |
| `canvas` | 图像、视频、文本、上传、分组与文档引用节点、位置与父组、媒体槽位、输出版本、`NodeInit`、`NodePatch`、`media`、`continuation` 和 `reference` 边 | CNV、TOOL-CNV、UI-CANVAS、UI-CARDS |
| `tasks` | 生成任务状态、settled 状态集合、任务来源 `TaskOrigin` | TSK、GEN、B6、UI-CARDS |

## 约定

- 这里描述读写时的普通 JSON 值。Y.Doc 的存储方式（嵌套 `Y.Map`、`prompt`/`text` 使用 `Y.Text`、位置单独存放）由 CNV 负责。
- `NodePatch` 至少包含一个可编辑字段，每个字段整体替换，`null` 表示清除；`nodeType` 必须与目标节点一致。Agent 工具可修改的字段由 TOOL-CNV 收窄。
- `mediaView.versions` 只由 CNV 在任务成功后追加；`selected` 必须指向已有的版本与下标。每个任务只对应一个版本，未选择时使用最新成功版本。
- 节点参数 `params` 在这里只要求是 JSON 对象，具体字段由 GEN 的 `ModelSpec.paramsSchema` 校验。
- 节点、边与 id 的 schema 都拒绝未知的类型取值。新增节点类型、边类型或槽位是契约变更，需要 B0 审查，并同步更新所有使用方。
- 读取形式的 schema 拒绝未知字段。给已存数据新增字段前，必须先发布能读取新旧数据的兼容版本，或提供读取前执行的迁移，避免旧版应用无法读取较新数据。

## Known Limitations and Deferred Work

- `reference` 边只记录引用关系。资产语法 `@ref` 与 PlanGraph 留待 M3。
- `SessionId`、`ToolCallId` 只校验为非空字符串，格式由 harness 负责。
