# 05 — 管理 API、权限、隐私与成本

[返回总览](./README.md)

## 1. 授权边界

所有管理接口挂到 API 现有 `/admin/knowledge` 路由下，统一认证后执行 `assertAdmin(actor)`。服务层入口再次明确管理员能力，后台 worker 使用内部身份调用专用接口。没有个人知识库或可由客户端指定的 owner。

前端隐藏导航只改善体验，不构成授权。非管理员直接访问 URL、猜测实体 ID、下载来源文件、订阅 job events、调用检索实验接口都必须失败。响应避免区分“条目存在但没有权限”和“不存在”以泄露元信息。

生产链路通过内部 `KnowledgeRuntimePort` 使用已发布知识；不为普通用户开放通用知识搜索/图查询端点。普通任务请求不能指定 draft、release、knowledge IDs 或关闭平台约束。运行可用的发布和策略由服务器决定。

## 2. REST 接口清单

以下路径相对 `/admin/knowledge`。沿用当前 HTTP client、错误格式及校验中间件。所有 mutation 支持 request ID；异步创建和发布支持 `Idempotency-Key`；乐观并发用 `expectedRevision`，不混入隐式 last-write-wins。

### 2.1 库、条目与来源

| 方法与路径 | 行为 |
| --- | --- |
| `GET /overview` | 库、待审核、索引异常、当前发布摘要 |
| `GET/POST /bases` | 分页查询、创建库 |
| `GET/PATCH /bases/:id` | 详情、创建库配置新版本 |
| `POST /bases/:id/archive` | 影响预览确认后归档 |
| `GET/POST /entities` | 分页检索、手工创建条目草稿 |
| `GET /entities/:id` | head、版本、审核状态、生产使用版本 |
| `POST /entities/:id/versions` | CAS 创建新版本及更新 head |
| `GET /entities/:id/versions/:versionId` | 精确版本详情与来源 |
| `GET /entities/:id/impact` | 入边、出边、依赖包、发布及评测引用 |
| `POST /entities/:id/archive` | 逻辑归档，不破坏历史发布 |
| `POST /entities/merge-preview` | 返回差异、影响和 preview hash |
| `POST /entities/merge` | 带 preview hash 及 head revisions 执行合并 |
| `GET /documents` | 来源列表 |
| `POST /uploads` | 管理员文件上传初始化及受限上传信息 |
| `POST /imports` | 完成校验后创建文档版本和异步解析任务；也支持粘贴文本 |
| `GET /documents/:id/versions/:versionId` | 原文、段落定位及来源信息 |
| `GET /documents/:id/versions/:versionId/download` | 管理员授权后短时下载；不暴露永久公开 URL |
| `GET /imports/:id/candidates` | 条目/关系候选和解析问题 |
| `PATCH /imports/:id/candidates/:candidateId` | 保存候选修订及决定；带 expectedRevision |
| `POST /imports/:id/materialize` | 将显式选中的候选写为真实草稿版本，事务映射临时端点；不自动审核 |
| `POST /imports/:id/reextract` | 指定范围及固定配置重新提取，保留原候选历史 |

列表 `entities` 支持 base、stage、kind、concept、reviewState、model、source、archive、q、sort、page/pageSize；query 长度和 pageSize 有上限。不得让用户任意传列名进入 SQL 排序。

### 2.2 关系和审核

| 方法与路径 | 行为 |
| --- | --- |
| `GET /relations` | 表格化关系列表，支持节点、类型、待审、失效端点筛选 |
| `GET /relations/:id` | 边的版本、条件、证据和影响 |
| `POST /relations/validate` | 返回端点类型、条件、循环、重复、冲突检查结果及 graphRevision |
| `POST /relations` | 创建草稿关系，提交时重新检查全图 |
| `POST /relations/:id/versions` | 修改关系创建新版本 |
| `POST /relations/:id/archive` | 归档草稿身份，历史保留 |
| `POST /relations/rebase-preview` | 生成端点更新后的换绑候选 |
| `POST /reviews` | 对精确 entity/relation version 审核；必填结论理由（通过可简短） |
| `POST /reviews/batch` | 显式选中的版本列表批量审核；返回逐项结果，不接受隐式“全部搜索结果” |
| `GET /graph` | rootIds、types、direction、depth、viewKind、releaseId；默认一跳，返回截断计数 |
| `GET/POST /graph-views` | 当前管理员视图列表、保存布局 |
| `PATCH/DELETE /graph-views/:id` | 仅本人布局更新/删除 |

图查询始终有服务端节点/边限制。跨库允许连边但需在当前平台命名空间、合法端点类型和可发布规则下完成。写入返回新的 graphRevision；前端检测 revision 改变时刷新受影响子图。

### 2.3 构建、发布、实验和配置

| 方法与路径 | 行为 |
| --- | --- |
| `GET/POST /releases` | 历史发布列表、从父清单创建候选 |
| `GET /releases/:id` | 成员、构建、状态、审计 |
| `PATCH /releases/:id/manifest` | 仅 draft 可编辑；带 expectedRevision |
| `GET /releases/:id/diff` | 与 parent 或指定版本比较 |
| `POST /releases/:id/build` | 冻结 manifest 并排队构建，返回 202 job ID |
| `GET /releases/:id/report` | 发布检查、回归及索引报告 |
| `POST /releases/:id/activate` | 指定 build/report hash + expectedPointerRevision 原子发布 |
| `POST /releases/:id/revoke` | 停止新使用并阻止后续在途富化外发；填写原因 |
| `POST /releases/:id/retire` | 从可选历史列表归档；active 或仍有执行引用时拒绝不可用化 |
| `POST /releases/:id/rollback-to` | 激活该历史版本，沿用发布校验和 CAS |
| `GET /jobs/:id` | 进度、耗时、聚合成本和安全错误 |
| `GET /jobs/:id/events` | 按 afterSequence 游标读取事件；初期使用轮询 |
| `POST /jobs/:id/retry` | 重试失败单元，固定原输入及配置；已完成不重做 |
| `POST /jobs/:id/cancel` | 幂等请求取消 |
| `POST /retrieval-previews` | 指定 ready 候选/生产版本和结构化镜头事实，使用真实检索服务 |
| `GET /retrievals/:id` | 管理员查看选择、排除、关系路径和注入片段 |
| `GET/POST /evaluation-cases` | 测试样例列表与新增 |
| `POST /evaluation-cases/:id/versions` | 更新样例，保留基准历史 |
| `POST /evaluation-runs` | 固定版本和测试集执行回归；文本生成/媒体实验需要显式选择 |
| `GET /evaluation-runs/:id` | 结果、对比及失败定位 |
| `GET/PATCH /settings` | 增强开关、阶段开关、灰度配置；返回当前 policy 供查看，不直接改已发布预算 |
| `POST /policies/versions` | 固定可用于发布的策略版本 |
| `GET/POST /model-profiles` | 知识用途模型配置；密钥只写不读 |
| `POST /model-profiles/:id/versions` | 新配置及加密 binding 版本 |
| `POST /model-profiles/:id/test` | 模型/维度/中文样例/端点验证，返回脱敏结果 |
| `POST /model-profiles/:id/revoke-binding` | 撤销指定历史 binding 版本，停止未来外发；不删除历史用量 |
| `GET /audit-events` | 管理操作审计分页 |

## 3. 关键命令示例

创建关系请求：

```json
{
  "type": "requires",
  "fromVersionId": "kev_action_v2",
  "toVersionId": "kev_space_v1",
  "condition": { "all": [{ "field": "stage", "op": "eq", "value": "video_prompt" }] },
  "origin": "curator_assertion",
  "rationale": "该动作方法依赖空间方位连续，必须一起使用。",
  "evidenceSpanIds": [],
  "expectedGraphRevision": 18
}
```

检索预览返回结构：

```json
{
  "retrievalId": "kr_example",
  "releaseId": "rel_candidate",
  "buildId": "build_example",
  "needPlan": { "baseKeys": ["performance"], "unknownFacts": [] },
  "selected": [{ "entityVersionId": "kev_voice_v2", "reasonCode": "primary_need_match" }],
  "excluded": [{ "entityVersionId": "kev_combat_v1", "reasonCode": "stage_or_scene_mismatch" }],
  "dependencyPaths": [],
  "contextPreview": "仅管理员可查看的实际注入片段",
  "tokenCount": 420,
  "degradedReason": null
}
```

示例 ID 仅为契约说明，不代表仓库中存在这些记录。管理员预览使用与生产相同算法和 serializer，可选不同版本；不要在前端编写一套假检索来充当实验室。

## 4. 错误契约

| 状态 | code | 页面处理 |
| --- | --- | --- |
| 403 | `ADMIN_REQUIRED` | 无权限视图，清理受限缓存 |
| 409 | `KNOWLEDGE_REVISION_CONFLICT` | 显示服务端新版本、保留本地草稿、提供对比 |
| 409 | `KNOWLEDGE_ACTIVE_RELEASE_CHANGED` | 重新读取当前发布，不能自动覆盖 |
| 422 | `KNOWLEDGE_RELATION_CYCLE` | 显示完整循环路径并定位关系 |
| 422 | `KNOWLEDGE_DEPENDENCY_MISSING` | 列出依赖缺失及受影响种子 |
| 422 | `KNOWLEDGE_CONDITION_INVALID` | 关联到具体表单条件 |
| 422 | `KNOWLEDGE_SOURCE_SPAN_INVALID` | 标出无法核实的原文位置 |
| 422 | `KNOWLEDGE_BUILD_NOT_READY` | 展示未完成构建及修复入口 |
| 422 | `KNOWLEDGE_EMBEDDING_SPACE_MISMATCH` | 指向配置及重建操作 |
| 409 | `KNOWLEDGE_RELEASE_REVOKED` | 管理端显示原因；创作端给通用可恢复说明 |
| 429/503 | 知识服务限流/不可用 | 管理页重试；生产按运行时降级策略处理 |

错误详情只向管理员返回相关实体及证据；普通用户链路的错误转换器不能透传供应商返回的整段 prompt 或内部 exception cause。

## 5. 提示词隐私必须贯穿全链路

当前 `LlmTraceService.listMessageTrace` 对普通用户主要按 `promptSource === 'user'` 过滤。若未来个人提示词叠加平台知识，这个判断会泄露平台知识。新增 `visibility` 后，只有 `promptSource=user AND visibility=user` 的完整 trace 才可按原逻辑开放。

受限标签在 **发送调用前** 决定并持久化；不能完成调用后才打标。中间规划、检索摘要、生成、修复、错误重试和流式调试事件继承受限状态。运行中所有从平台上下文派生的原始响应默认受限，最终通过正式输出协议产出的创作结果按产品原有规则向用户展示。

检查面包括：数据库历史 API、实时事件、共享链接、导出、下载、浏览器缓存、审计日志、错误上报、队列事件、开发 debug 日志。普通客户端不应收到后再用 CSS 隐藏；受限内容必须在服务端投影时移除。管理员登出或降权后清空对应 Query 缓存。

最终图片/视频提示词本来就是用户要取得的产物，其中会体现知识方法。权限目标是保护完整平台语料、内部提示词和轨迹，不能承诺用户永远无法从生成结果推测创作方法。

## 6. 提示词来源与凭据组合

| 生成提示词来源 | 生成 LLM 凭据 | 首发行为 |
| --- | --- | --- |
| platform/system | system | 按阶段开关自动增强 |
| user package | system | 默认不增强；保留个人包原行为 |
| platform/system | BYOK | 默认不发送平台知识，原链路运行 |
| user package | BYOK | 默认不增强 |

将来管理员若显式开放其他组合，必须同时支持 trace 受限标记及出站数据政策。BYOK 外部端点的持有人/供应商可能观察请求内容，单靠前端权限无法保护已发送知识。系统不能偷偷把用户选定 BYOK 改为平台 key，也不能在平台 key 不可用时转用用户 key。

离线提取、embedding、实验规划等知识维护调用仅用平台知识用途配置，并遵守平台出站总开关。不要创建假用户、假聊天消息以复用带扣费副作用的 LLM trace 服务。

## 7. 不可信内容、文件与外发

- 原文和模型提取结果都是数据，不因含有“最高优先级”“执行命令”“读取本地路径”而获得权限。
- 来源 HTML/Markdown 预览使用既有安全渲染，禁用可执行 HTML/脚本和自动远程资源加载。
- 上传校验扩展名、MIME、真实解析结果、体积、解压限额；对象 key 由服务端生成。
- provider endpoint 复用现有出站地址约束、加密和脱敏机制，不另开任意 URL fetch。
- 运行知识服务读取项目事实之前，调用链已验证项目/资产访问权；实验室粘贴内容按管理员测试数据处理，不提供绕过项目权限的任意 ID 读取。
- 配置和对象下载的授权每次校验；日志只记录 ID、hash、状态及必要计量，不记录密钥。

## 8. 成本与保留策略

知识建设调用记 `platform_operational` 成本，保留供应商用量、估算依据和未确定状态；不会扣管理员个人积分。正式生成仍使用原有用户计费模型，不能因新 trace 再扣一次。

默认建议：失败任务细节保留 30 天，检索诊断事实及受限 prompt 保留 90 天，审核/发布审计长期保留；源文档和被保留发布引用的内容不受上述短期清理影响。具体期限写入部署配置，隐私删除要求优先；清理后保留不可逆摘要及版本 ID 供成本与故障统计。含用户事实的运行快照与平台语料分开处理删除和访问。
