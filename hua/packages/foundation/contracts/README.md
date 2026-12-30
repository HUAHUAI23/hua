# @hua/contracts

Hua 跨模块共享的 zod schema 与推导类型（任务 F7a）。外部输入（IPC、Remote、工具参数、SQLite 中的 JSON）在边界上用这里的 schema 解析，同进程内的类型化调用直接使用推导出的类型，不重复校验。

## 内容

| 模块 | 内容 | 主要使用方 |
|---|---|---|
| `story-assets` | 角色声音与资产视频列表，主声音在前，按资产去重 | AST |
| `ids` | 各实体 id 的 schema：只接受小写 UUIDv7，输出 `@hua/ids` 的品牌类型 | 全部 |
| `cloud` | 云端会员商品、订单与内存扫码支付复核、账务流水、媒体报价、网关账务快照与错误码 schema | CLD-CLIENT、TSK、GEN、UI-ACCOUNT |
| `canvas` | 图像、视频、文本、上传、分组与文档引用节点、位置与父组、媒体槽位、上传历史与选用素材（文件上传标记 `uploaded` 可省略）、输出版本、`NodeInit`、`NodePatch`、`media`、`continuation` 和 `reference` 边 | CNV、TOOL-CNV、UI-CANVAS、UI-CARDS |
| `tasks` | 生成任务状态、settled 状态集合、任务来源 `TaskOrigin` | TSK、GEN、B6、UI-CARDS |
| `reference` | 正文引用、清单裸键与按原文位置提取的 `extractReferences` | AST、CHN |
| `plan-item` | 镜头身份、输入指纹、分组、节点草稿、素材绑定、边与编译报告 | CHN、CNV |
| `plan-graph` | 供审阅的 `PlanGraphSchema` 和整图插入前的 `InsertablePlanGraphSchema` | CHN、CNV |
| `insert-plan` | `InsertPlanResult` 逐镜插入回执和孤儿节点 | CNV、CHN |

## 约定

- `isPlanItemBlocked` 统一判断插入限制。阻塞引用、错误诊断或 `duration_clamped` 任一项存在时，整图只可预览。`availableDurationSeconds` 是当前镜头模式的可选秒数，`shotTiming` 从报告读取请求和实际时长。

- 这里描述读写时的普通 JSON 值。Y.Doc 的存储方式（嵌套 `Y.Map`、`prompt`/`text` 使用 `Y.Text`、位置单独存放）由 CNV 负责。
- `NodePatch` 至少包含一个可编辑字段，每个字段整体替换，`null` 表示清除；`nodeType` 必须与目标节点一致。Agent 工具可修改的字段由 TOOL-CNV 收窄。
- 生图节点可在创建时指定 `assetVariantId`，标识该节点产出参考图的目标造型。修改提示词或输入图片不改变这个目标。
- 画布模块 v7 支持 `node_group.data` 中的 `config.section`（`CanvasSection`）。`kind` 为 `episode_assets` 或 `episode_shots`，`episodeId`（`EpisodeId`）由 PLY 的 `scriptId` 和正整数 `episode` 组成。品牌类型 `ScriptId` 只在这里声明，`@hua/playbooks` 重新导出。旧组没有 `config`。普通建组、节点补丁和流程组都不能写分区配置。
- `mediaView.versions` 只由 CNV 在任务成功后追加；`selected` 必须指向已有的版本与下标。每个任务只对应一个版本，未选择时使用最新成功版本。
- 节点参数 `params` 在这里只要求是 JSON 对象，具体字段由 GEN 的 `ModelSpec.paramsSchema` 校验。
- 正文写 `@<前缀>_<键名>`，清单裸键去掉 `@`。前缀为 `img`、`voice`、`upload`、`char`、`scene`、`prop`、`var`。键名由小写字母和数字组成，可用单个连字符分段。仅正文提取兼容 `@char_char_lin` 等同类双前缀，保留原拼写和位置。编译器另行核对清单与媒体授权。
- `PlanItem.identity` 用文档 id 和镜号定位镜头。重编沿用身份和同一角色的节点键。正文、引用绑定、风格、模型参数和编译版本决定 `inputFingerprint`，采用 SHA-256 小写十六进制。每个生成节点在同一槽位中只为同一媒体保留一项绑定，`refKeys` 记录对应的清单裸键。
- `PlanGraph.items` 按分镜顺序排列，节点键全图唯一。边写在目标镜头，`media` 和 `continuation` 与清单绑定共用槽位，执行依赖必须无环。接续只取同文档前序镜头的视频尾帧。`reference` 只记录关系。
- `blockedRefs` 非空或 `issues` 含错误时，允许查看报告，拒绝整图插入。模型能力、作用域、上游版本和绑定仍由 Host 复核。
- 插入回执记录画布序号、逐镜身份和本次输入指纹、分组 id、计划节点键到画布节点 id 的映射。既有节点用 `staleOutput` 标记过期输出。整节点跳过时须说明 `unchanged` 或 `prompt_edited`，仅保留手改提示词而更新其余字段时返回 `updated` 和 `prompt_edited`。孤儿节点只报告 id，交给用户决定是否清理。计划带分集归属时，`sectionNodeId` 是收纳新节点的托管分区。分区已不存在且本次没有新建节点时缺省。
- 节点、边与 id 的 schema 都拒绝未知的类型取值。新增节点类型、边类型或槽位是契约变更，需要 B0 审查，并同步更新所有使用方。
- 读取形式的 schema 拒绝未知字段。给已存数据新增字段前，必须先发布能读取新旧数据的兼容版本，或提供读取前执行的迁移，避免旧版应用无法读取较新数据。

## Known Limitations and Deferred Work

- `SessionId`、`ToolCallId` 只校验为非空字符串，格式由 harness 负责。

`cloud` 的订单与商品解码器按 `cloud/openapi/` 校验响应。商品列表遇到不认识的商品类型时跳过该项；不认识的支付方式从商品中去掉，没有可用支付方式的商品整项跳过。订单中不认识的商品快照类型降级为 `{ kind: 'unknown' }`，不认识的支付方式、收款形式和状态降级为 `unknown` 或不可扫码，只影响该条订单。`tests/cloud-openapi.spec.ts` 把 `cloud.json` 和 `gateway.json` 的枚举、字段和样例响应与解码器逐项核对，服务端契约变化时先同步解码器，再改测试中的字段清单。

`annotations` 定义图片标注的相对坐标、颜色、粗细和文字限制，以及预览与输出共享的几何计算。
