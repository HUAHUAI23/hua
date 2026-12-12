# 16 — Agent 的出口流量、刷新与用量观测

> 状态：已实施（2026-11-24，分支 `perf/agent-egress-observability`）。无表结构变化，不需要升级脚本。
> 起因：盘点 Agent 这块的流量、存储与 token 消耗（灰度库只读）。结论：Agent 现在的应用出口不大，主要成本是模型 token；这一轮只做缓存时长、会话接口防增长、刷新合并，以及两项观测。

## 0. 灰度实测（2026-11-24，只读）

| 项 | 数据 |
|---|---|
| 会话接口的组成（闸门、作业、会话行） | 最大一个会话约 60 KB，多数 5–20 KB；随会话变长线性增长 |
| 对话消息与运行步骤 | 单个会话合计最大约 100 KB；按 40 条一页拉取，增量走实时连接 |
| Agent 画布快照 | 最大 183 KB，多数 50 KB 以下；只在打开镜头时读一次，之后走 Yjs 增量 |
| 存储 | 14 个会话：数据库记录约 20 MB，生成图片与视频约 160 MB（PNG，平均 1.15 MB 一张） |
| Agent 回合 token（近 3 天 276 次） | gpt-6.1-sol 平均约 4.5 万输入，claude-opus-5-5 约 3.6 万，deepseek 约 1.5 万 |
| 模型调用记录（`agent_llm_call_payloads`） | 263 MB，全站共用，Agent 约占 6%；已有自动清理（每 10 分钟，调用请求保留 30 天），运行正常 |

当初的账单（[app-egress](../../development-standards.md) 第 18 条的由来）主因是剧本概览/正文被反复整份下发；Agent 现在单次响应几十 KB、按信号刷新，不在同一量级。缩略图不做：画布同样显示原图，图片经跳转直接从对象存储下载，不是应用出口。

## 1. 私有媒体跳转缓存 30 分钟

- `lib/http/private-content-redirect.ts`：浏览器缓存跳转与图片字节 30 分钟（`PRIVATE_CONTENT_CACHE_MAX_AGE_SECONDS = 1800`），签名有效期 = 缓存 + 5 分钟余量（`PRIVATE_CONTENT_READ_URL_EXPIRES_SECONDS = 2100`），由常量推出，不会出现缓存比签名活得久。
- 共用这两个常量的都生效：媒体文件、账号存储、管理后台、创意市场封面、风格库。上传签名（`createPresignedUpload` 的 900 秒）与读无关，不变。
- 代价：删除媒体或撤销协作者后，已缓存的人最多还能看 35 分钟（原 15 分钟）。浏览器端加载失败重新取地址的兜底不变。

## 2. 会话接口只带进行中的与近期的记录

- `sessions.get`：所有开着的闸门、运行中的作业，加上最近 `AGENT_SESSION_RECENT_SETTLED`（20）条已处理的闸门与已结束的作业；新增 `records: { gates, jobs }` 总数。`openGates` / `activeJobs` / `waitingFor` 仍按全部开着与运行中的计算。
- 新路由 `GET /api/agents/sessions/:id/gates`、`/jobs`：`ids`（逗号分隔，最多 50）按 id 读；否则按创建/开始时间倒序分页，`cursor` 是上一页最后一条的 id，`limit` ≤ 50。分页条件用行比较 `(时间, id) < (游标那一行的时间, id)`，对微秒时间戳精确，不会因毫秒截断而跳过或重复。
- 仓储：`pageGates` / `pageJobs`（`settled`、`ids`、`after`）、`countRecords`；利用现有索引，无表结构变化。
- 页面（`useSessionRecordBackfill`）：对话里引用的闸门或作业不在会话数据里、且总数表明确实有更早的记录时，按 id 批量补读一次；只保留已处理/已结束的（它们不再变化），开着的与运行中的永远来自会话本身。待决定区、计划条、页头只用会话数据。

## 3. 状态信号合并刷新

`createRefreshCoalescer`（`agent-session/domain/session-refresh.ts`）：每个查询各自一个 1.5 秒窗口；第一个信号立即重读，窗口内再来的信号在窗口结束时补一次。屏幕不会比最后一个信号旧，一串状态变化不再逐个重读会话与工作区。消息仍由实时连接推送；断线兜底轮询不变。

## 4. 提示缓存命中记录

- `promptCacheDiagnostics`（`lib/ai/call-diagnostics.ts`）：服务商在用量里报告的缓存读取/写入 token（AI SDK `inputTokenDetails.cacheReadTokens` / `cacheWriteTokens`）记入 Agent 调用诊断的 `cacheReadTokens` / `cacheWriteTokens`；不报告就不记（OpenAI 兼容接口未给明细时记为 0）。
- `objectiveUsage` 汇总本任务已结算调用的缓存读取，会话 `objective.usage.cacheReadTokens`；页头用量悬停显示「输入 X（其中缓存 Y），输出 Z」。
- 只记录：计费、请求内容、缓存标记都不变。剧本工作台的调用早已记在 `script_llm_calls.cached_tokens`（灰度：deepseek-v4-1-flash 两周 4990 万输入里 459 万命中）。

## 5. 模型外发计量

- 原有的全局 `fetch` 计量（`instrumentOutboundFetch`）已按目的主机记下普通 `fetch` 发出的请求体，包括平台渠道与 SDK 默认传输的模型调用。
- 缺口是 DNS 钉定传输（`HttpsCredentialHttpTransport`，走 `node:https`）：BYOK 自定义端点、中转连接、媒体任务的连接与外部图片读取都经过它，不经过全局 `fetch`。现在它在写出请求时记 `outbound <host>`，与普通 `fetch` 同一套键，随每 10 分钟一条的「Traffic summary」日志输出。
- 只记大小，不记内容；计量出错不影响请求。键按主机归类（主机即服务商/中转），没有再分「语言模型/媒体」两类：同一中转主机两种都走，分类需要在调用处传上下文，收益不抵复杂度。

## 6. 测试

- 常量：缓存 30 分钟、签名比缓存至少长 5 分钟。
- 钉定传输：请求体按目的主机计入流量计数。
- 诊断与用量：缓存读写的记录与缺省；流式调用记下服务商报告的缓存读取；PostgreSQL 上按任务汇总（未结算的不计）。
- 会话接口：开着的与运行中的全带、已处理的只带最近 20 条、总数正确；按 id 读、游标分页走完全部不重不漏、跨账号拒绝；PostgreSQL 上同一微秒时间戳的记录分页精确；查询参数解析与上限。
- 刷新合并：单个信号立即刷新；一串信号一次立即加一次补刷；各查询独立；卸载后不补刷。
- Playwright：长会话里更早的闸门与作业按 id 补读一次后照常显示；用量悬停显示缓存。

## 7. 上线后怎么看

- 灰度日志搜「Traffic summary」，看 `outbound <模型或中转主机>` 的字节数。
- Agent 页头用量悬停，或 `agent_llm_calls.diagnostics->'cacheReadTokens'`。
- 有了这两组数据，再决定是否做 Claude 显式提示缓存、是否缩小发给模型的图片。
