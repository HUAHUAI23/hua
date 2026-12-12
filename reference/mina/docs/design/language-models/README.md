# 语言模型目录

平台自己维护一份大语言模型目录，按**官方名称**记录。设置、计费、日志、分流里，一个模型只有一个名字；
请求发往某个连接时，才换成那个连接的渠道认识的名字。

## 数据

表 `language_models`（`apps/api/src/db/schema.ts`），主键是官方模型 ID：

| 字段 | 说明 |
| --- | --- |
| `id` | 官方名称，如 `deepseek-flash`、`claude-sonnet-5-5`；保存后不能改 |
| `display_name`、`vendor` | 显示名、厂商 |
| `pick` | 推荐理由：`value` 最省钱 / `allround` 万金油 / `strongest` 能力最强 |
| `vision` | 能否看图；`null` 为不确定。`false` 的模型不出现在画布与制片工作台的选择里 |
| `price` | 官方参考价 `{ currency: CNY \| USD, input, output, note? }`，只在后台给管理员定价时对照，用户看不到，不参与计费 |
| `note` | 一句话说明（管理员填什么语言就显示什么） |
| `relay_names` | 中转对它的叫法，如 `{ mogu: "deepseek-v4.1-flash" }`；`null` = 该中转不提供；没写 = 用官方名 |
| `default_for` | 历史兼容字段；新建连接与账户偏好均不再读取它 |
| `enabled`、`position` | 是否出现在选择框里、排序 |
| `platform` | 用平台 AI 的用户可选：可在对话框里切换到它，按「模型价格」计费 |
| `origin` | `builtin` 内置（只能停用，不能删除）/ `custom` 管理员添加 |

内置模型（`modules/language-models/language-model-seeds.ts`）在 API 第一次读目录时写入，`ON CONFLICT DO NOTHING`：
可重复执行，不会覆盖管理员的修改；以后新增内置模型也走同一条路。全新部署只需 `db:push`。

## 名字怎么换

`upstreamModelName(models, upstream, model)`（`@mina/contracts/modules/language-models`）：

1. 官方连接、其他兼容中转（没有 upstream 或不在 `relay_names` 里）→ 官方名原样发送；
2. 有 `relay_names[upstream]` → 发中转的名字；
3. `relay_names[upstream] === null` → 该连接不提供这个模型，分流时跳过它；
4. 目录外的自定义 ID 原样发送，仍受连接允许模型列表约束；账户自带连接模式允许手填，工作区和对话选择只展示汇总的可用模型。

用在：

- **平台渠道**（`platformLlmPool`）：蘑菇云等已知上游统一使用目录映射，历史连接覆盖值不再生效；自定义接入仍可指定私有部署名；
- **用户自己的连接**（`accountLlmPool`）：连接里存官方名，发送时按连接的 upstream 换名；日志里的模型名始终是官方名；
- **连接检测**、**平台渠道测试**：按真实调用会发的名字去问；
- **支持范围**：连接的 `allowedModels` 保存官方 ID；空列表表示不额外限制，仍受目录的上游支持标记约束。连接不保存新的默认模型。

分流示例：`deepseek-flash` 分给 DeepSeek 官方 60%、蘑菇云 40%。业务层只知道 `deepseek-flash`；选中官方发
`deepseek-flash`，选中蘑菇云发 `deepseek-v4.1-flash`；官方失败切到蘑菇云时重新换名；返回结果、计费、统计都记 `deepseek-flash`。

路由读的是带 30 秒缓存的目录（`LanguageModelsService.catalog()`），管理员修改后本进程立即生效，其他副本在缓存过期后生效。
目录读不出来（库还没升级、短暂故障）时不影响调用：所有模型按自己的名字发送，并记一条警告。

## 默认偏好与随时换模型

连接只配置接入方式、密钥、支持范围和别名，不负责账户默认模型。创建或编辑连接、切换 AI 来源都不写默认偏好。
历史连接的 `mainModel` / `chatModel` / `fastModel` / `judgeModel` 可继续读取以兼容旧客户端，但生产运行时以独立偏好为准；
升级不从多个连接中任意挑一个迁移，以免意外更换模型。

账户「AI 助理设置」管理四个独立角色：

| 角色 | 使用范围 |
| --- | --- |
| `assistant` | 画布与制片工作台的 AI 助理，共用账户默认；排除已知仅文本的模型 |
| `script` | 剧本写作主档 |
| `fast` | 剧本轻量辅助处理 |
| `review` | 剧本 judge 与 Agent 文本质检，不受当前对话模型影响 |

表 `language_model_preferences` 按 `account_id + scope_type + scope_id` 唯一保存，可空字段表示继承。
默认模型按「对话手选 → 画布 → 项目 → 账户 → 管理员账户默认 → 平台缺省」解析；项目与画布只覆盖助理模型。
管理员在「AI 服务 → 语言 → 账户语言模型默认值」设置四种用途，保存在 `ai.llm` 的 `accountModelDefaults`；每个用途留空时沿用平台对应档位。用户侧统一称为「平台默认」。
创建弹窗显示将继承的模型，改选时与新项目或画布元数据同事务保存；未改选则持续继承。
工作区设置修改默认不改账户；`chat_threads.model` 只覆盖当前对话，清空后恢复继承。
剧本的 `scripts.llm_model` 只覆盖该剧本写作主档，不影响快速和评审模型。

选择器使用 `GET /api/language-models/preferences` 汇总当前 AI 来源可用的模型：

- 自带连接：汇总当前可参与调用的 LLM 连接，按官方 ID 去重，应用 `allowedModels` 与 `relay_names[upstream] === null`；列出支持连接名称。
- 平台 AI：只提供有服务渠道且有积分价格的模型；展示输入／输出积分价。
- 推荐模型在前，其余按目录顺序，支持按名称和官方 ID 搜索。账户页的自带连接模式可搜索并使用自定义 ID；不会写入全局目录，也不会自动导入上游发现结果。
- 自定义 ID 仍受连接的 `allowedModels` 限制；目录已停用、上游明确不支持和已知中转别名不能借手填绕过。未知 ID 没有实时支持保证，建议在连接中限定允许模型。
- 管理员的账户默认模型在平台模式下也须有渠道承接且有计费价格；四个新 GPT 模型以 `relay_names.mogu = null` 明确排除蘑菇云。
- 账户页可主动「使用推荐配置」，不会自动替换。无连接时引导管理连接。

已保存的模型失效时保留原值，显示不可用状态；保存其他角色不会被此失效值阻塞。
实际调用报 `LANGUAGE_MODEL_UNAVAILABLE`（422），按账户、工作区、对话范围引导修复，不静默换模型、连接来源或计费来源。
评审配置不可用返回 advisory `model_unavailable`，保留主生成结果并提供账户配置入口。

图片和视频仍使用现有账户 `generation_profiles`，没有账户配置时取 `getDefaultGenerationProfile()`。
切换媒体模型使用该模型的默认生成参数；失效选择不再自动降级到上一级。账户接口允许只提交一种媒体配置，
数据库冲突更新只写该种配置，避免另一标签页的新设置被旧值覆盖。

## 计费：输入 / 输出分开

语言模型的价格档位是 `input`、`output`（`LLM_TOKEN_TIERS`，`modules/pricing/token-charge.ts`）。
`estimateTokenCharge` 对输入、输出各估一次价：

- 只有一条不带档位的规则 → 输入输出同价（以前的行为）；
- 加了 `input` / `output` 档位的规则 → 该侧用它（同优先级时带档位的规则优先）；
- 模型自己没价 → 用该服务商 `default` 模型的价。

用量只报总数时全部算输出（贵的一侧），总数多于输入 + 输出的部分（推理 token）也算输出。
账单流水的 metadata 记 `inputCost`、`outputCost`、`inputUnitPrice`、`outputUnitPrice`。

后台「模型价格」：档位从列表选（大语言模型：输入输出同价 / 输入 Token / 输出 Token；图片视频：该模型自己的档位），不再手填标识。

## 账单

`GET /api/billing/trend` 多返回 `models`：所选时间段内每个模型的消耗（退款已抵扣）、使用次数、输入 / 输出 token，按消耗排序
（`listSpendByModel`）。账单页：

- 「按模型消耗」：每个模型的积分、占比、次数、token；点一行，下面的明细只看它；
- 筛选：服务商、模型从有消耗的列表里选（模型也可输入）；
- 明细显示模型名而不是 ID，AI 用量行显示「输入 x · 输出 y Token」，详情里有输入 / 输出费用和单价。

## 接口

- `GET /api/language-models`：启用的模型，所有登录用户可读，选择框用它；
- `GET /api/language-models/preferences?projectId=&workflowId=`：当前偏好、继承值、有效值、可用性和支持模型；工作区归属校验。
- `PUT /api/language-models/preferences { scope?, values }`：只更新提交的角色，`null` 恢复继承；工作区仅允许 `assistant`。
- `GET /api/language-models/platform`：平台 AI 可选的模型及其积分价（`{ defaults: { canvas, script }, items }`）；
- `GET|POST /api/admin/language-models`、`PUT|DELETE /api/admin/language-models/:modelId`、`PUT /api/admin/language-models/order`：
  管理员维护。`PUT` 是整条替换（表单总是提交完整内容）。

## 界面

- 账户 AI 助理设置采用现有设置行，四个语言角色与图片／视频生成默认放在同一页面；失效选择旁展示提示。
- 画布设置、制片项目模型设置可修改本工作区助理默认；创建弹窗预填继承值。
- 对话和剧本底部的模型按钮复用同一目录，不再依赖连接上的默认字段。
- 连接弹窗只展示支持模型范围，提示到 AI 助理设置配置默认；模型目录不再展示「新连接默认」开关。
- 后台模型目录维护官方名、显示名、推荐理由、看图能力、参考价、上游名称和平台开放状态；
  蘑菇云连接不再维护另一份语言模型映射；创建、编辑和实际调用使用目录中的上游名称。旧客户端传入的连接映射会被忽略，保存连接时清理历史覆盖值。
- 个人语言连接和后台语言渠道的「测试连接」只验证接口与认证：向准确的 `chat/completions` 地址发送空 JSON，
  再用同一请求去掉 Key 做对照。带 Key 返回可识别的缺参等业务错误、无 Key 返回 401 时通过；
  空请求的参数错误格式不兼容或对照无法确认认证时，回退到同一 Base URL 的 `/models`，要求带 Key 返回有效列表、无 Key 返回 401 才通过。
  `/models` 不存在或公开可读不能作为认证通过的依据，也不能把 Key 判为失效；聊天接口已证明认证通过时不再请求列表。
  仍无法确认时显示「已连通，认证未确认」。认证失败、错误地址、限流和服务异常不回退，保留原始诊断。
  测试不传模型或消息，不生成内容；模型发现接口仍独立保留，模型、权限、额度与生成能力由实际调用检查。

## 升级

canary 用 `temp/language-models-upgrade/upgrade.ts`（只新建一张表，先 dry run，`--apply` 单事务、可重复）；
`rehearse.ts` 在临时库演练过：建表 → 再次执行无变化 → `db:push` 对这张表无差异。

随时换模型这一轮加了三列：`language_models.platform`、`chat_threads.model`、`scripts.llm_model`，
用 `temp/model-choice-upgrade/upgrade.ts`（只加列，不重写表；dry run / `--apply` / `--restore`，未被使用时才能还原），
`rehearse.ts` 在临时库演练过：加列 → 再次执行无变化 → `db:push` 对这三列无差异 → 还原 → 再加。

### 账户默认模型偏好

先执行 `cd apps/api && bun run db:upgrade:model-preferences`，再部署本轮 API。
该脚本只增加 `language_model_preferences` 表和唯一索引，单事务、可重复，不改写任何连接或账户的历史选择。
新部署可照常使用 `db:push`。本轮已在本机临时 PostgreSQL 库验证重复升级、角色并发保存、创建回滚及媒体部分更新；
未对 canary 数据库执行变更。

图片和视频的账户默认值独立配置，见 [账户生成默认值](../account-generation-defaults.md)。
