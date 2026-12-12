# 06 — 实施结果

## 交付范围

画布节点表单 AI 优化已在共享的 `CanvasHost → CanvasDock → MediaTaskFormProvider`
链路完成，因此自由画布、项目画布、制片工作台集画布和新节点草稿态共用同一实现。

- 工具条入口使用非模态 Radix Popover，可与表单和画布级聊天同时保持打开。
- 节点/草稿线程按 `{workflowId,nodeId,purpose=node_form}` 隔离，支持懒创建、新对话、
  历史切换、持久化消息、WebSocket 流式回复、重试、trace 与计费。
- 每轮发送当前真实表单快照；API 丢弃客户端输出提示，从实时 Yjs 节点和任务记录重建
  当前结果、上游输出与媒体归属，并只把有预算的已验证视觉内容交给模型。
- 视频节点同时提供表单配置、输入/上游来源、最近成功输出的配置与资源结构；视觉上复用
  首帧/封面/尾帧，并按 Agent 设置对当前实际输出或输入视频进行时间采样。默认每 2 秒，
  可配 1–10 秒；长视频在总预算内自动扩大间隔并覆盖首尾。
- 多模态内容按“来源标签 → 唯一对应图片”交错发送。标签区分当前输出、上游节点、直接
  输入和故事资产，并标记首帧/封面/尾帧，或实际时间戳与代表帧编号；模型提示禁止交叉
  匹配及从离散帧推断完整运动、时间线或声音。
- 当前作用域故事资产会进入语义清单；模型只能输出清单中的 `refKey`，服务端编译为
  `media_add` 的确定媒体对象，用户接受后才加入合法槽位。
- `production.node_form_revise` 以 `<reply>` / `<proposal>` 分帧输出。自然语言可流式显示，
  JSON 提案只在完整解析和服务端确定性编译后出现。
- 提案支持 prompt、model、param、media remove/reorder 和白名单 `media_add`；`before` 全部从服务端快照回填。
  提示词显示词级 diff，其余字段显示明确的修改前/后值，且 after 可编辑后接受。
- 单条、原子分组和全部接受均可用；模型切换与派生参数使用同一 `groupId`，不能只应用一半。
  接受后可从提案卡还原，也可用画布 Ctrl+Z 撤销。
- pending/applied/stale 从当前表单真值派生，不落决策表。stale 提案禁用应用并提供基于
  最新快照的一键重生成；全部忽略只折叠待处理项，不允许静默覆盖协作者编辑。
- 接受后对应表单区域短暂高亮，提案卡即时变为已应用并提供还原。
- 已存在节点通过一个 Yjs transaction 同时写 task、media 与悬空边清理；草稿通过一个
  Zustand set 同时写 task/media。接受不会自动运行生成任务。
- viewer 不显示入口；中英文文案、键盘发送、可访问标签和窄屏宽度已接入。

## 服务端安全边界

1. `formTarget` 必须与 thread 的 workflow/node 作用域一致，且只能用于 node-form 链。
2. 直接媒体对象必须属于画布账号；服务端重算 `baseHash`，不信任客户端指纹。
3. 模型必须存在且 task kind 相同；媒体能力、参数键和最终完整参数对象均由 registry schema 校验。
4. 媒体删除/重排只能引用当前槽项；新增只能引用本轮选中资产清单中的稳定 ref，并校验媒体类型、槽位与数量能力。
5. 每轮最多发送 6 张去重视觉图；存在视频时至少为时间采样保留 3 张。单视频限制为
   64 MiB，每个 ffmpeg/ffprobe 命令最多 15 秒；缓存按账号/媒体/间隔/预算隔离。
6. 历史图片不回放，客户端 URL 不入快照；任一非法 change 可被丢弃，最终媒体不合法则不产出提案。

## 相对草案的调整

| 草案 | 最终实现 | 原因 |
|---|---|---|
| 每个节点唯一 thread | 允许多 thread；首次 `ensure` 用事务 advisory lock 去重 | 同时满足并发首开与“新建对话/历史” |
| 独立轻量消息卡 | 扩展并复用 `AgentMessageCard`，注入固定 composer/contextBar | 保留既有分页、流式、重试和历史行为，减少分叉 |
| stale 可二次确认覆盖 | stale 一律阻止应用 | 协作场景中保护当前真值优先于强制覆盖便利性 |
| 隐式读取 generation/style profile | 当前快照 + model schema 是唯一配置事实 | 避免隐藏上下文改变用户正在编辑的节点意图 |
| 8k 提示词 diff 降级 | before+after 40k 上限并设置 100ms timeout | 覆盖合约允许的完整 20k before/after，同时有明确 CPU 边界 |
| M4 同时接入 `@ref` 资产语义 | 按本轮作用域资产白名单接入 `media_add` | 模型只写稳定 ref，服务端确定性解析媒体对象，兼顾创作与授权边界 |

## 验证结果

- `bun run typecheck`：通过。
- `bun run test`：通过；API 627、Web 316、contracts 28、i18n 3，共 974 项。一个既有 PostgreSQL
  repository 并发测试因未配置 `MINA_POSTGRES_TEST_DATABASE_URL` 跳过。
- `bun run build`：API 与 Web 生产构建通过。
- `bun run check:boundaries`：通过。
- 运行环境已具备 ffmpeg/ffprobe 6.1.1；视频读取超限、抽帧失败降级、PTS 计划、缓存隔离
  有单元测试覆盖，并使用 5 秒 24fps 实际视频验证得到 `t=0/2/4/4.917s`。
- Playwright 入口用例已扩展到作用域提示与新对话入口；虽然业务库结构已同步，当前 shell
  仍未配置 Playwright 强制要求的隔离变量 `MINA_E2E_DATABASE_URL`，因此未拿开发库冒充
  可清理测试库，浏览器 E2E 未执行。

## 部署要求

本次上下文闭环没有新增表或列。若此前节点表单聊天的 schema 尚未同步，仍需执行：

```bash
bun --filter @mina/api db:push
```

此前的 schema 变更新增 `chat_threads.node_id`、节点作用域查询索引和
`chat_assistant_runs.form_target`；用户已完成同步时，本次无需再次执行。
