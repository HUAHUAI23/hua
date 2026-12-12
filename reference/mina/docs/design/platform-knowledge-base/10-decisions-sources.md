# 10 — 决策记录、配置前提与技术资料

[返回总览](./README.md)

## 1. 当前工程决策

| 编号 | 决策 | 原因与扩展条件 |
| --- | --- | --- |
| ADR-01 | 平台单一知识域，管理员管理 | 对齐当前产品范围；以后做租户知识时需独立设计权限和检索隔离 |
| ADR-02 | PostgreSQL 节点/边 + pgvector | 现有数据栈可提供事务与版本一致性；无需先运营图数据库 |
| ADR-03 | 自定义创作知识类型，不直接套通用实体 GraphRAG | 关键是方法的适用、依赖与冲突；不是从长文本发现人名地点网络 |
| ADR-04 | 原文、规范条目、阶段投影分层 | 保留证据、避免整篇注入、使同一方法可跨阶段复用 |
| ADR-05 | AI 候选 + 人工审核 + 发布校验 | 降低误提取和错误强关系直接影响生成的风险 |
| ADR-06 | 全平台发布清单及原子指针 | 跨库依赖必须同版本；按库单独激活暂不支持 |
| ADR-07 | 每运行固定版本，每目标固定上下文 | 自动修复和并发镜头不因管理员编辑而漂移 |
| ADR-08 | exact search 起步，测量后再启用 HNSW | 小中规模更易检查过滤/召回；性能不足再增加近似索引 |
| ADR-09 | 图编辑用 ReactFlow，自动布局用 ELK | 已有依赖和组件经验；管理语义仍由新模块承担 |
| ADR-10 | 列表与局部图并行，表单为主 | 避免大图无法操作；键盘和窄屏也能完整管理 |
| ADR-11 | 知识增强可以降级，底层事实和协议不可降级 | 优化失败不应使平台核心生成不可用 |
| ADR-12 | 私有知识 trace 独立 visibility | promptSource 不能表达混合来源；必须保护历史、实时和错误路径 |
| ADR-13 | 知识离线调用独立平台成本 | 不伪造用户身份、不走用户积分扣费 |
| ADR-14 | 首发只启用 system prompt + system LLM | 保留个人包语义及 BYOK 路由，避免隐式外发平台知识 |
| ADR-15 | 真实媒体质量单独验证 | 检索准确、格式合规、生成视频表现是不同评价层级 |

## 2. 暂缓事项与重新评估触发点

| 暂缓 | 何时重新评估 |
| --- | --- |
| Neo4j 等独立图数据库 | 已测量跨多跳大图查询成为瓶颈，关系事务与版本仍能可靠对齐 |
| 独立向量数据库 | 数据规模/延迟超过当前 Postgres 可承受范围，且愿意承担跨存储一致性 |
| HNSW、半精度和分区优化 | 基准精确检索超时，已建立召回对照与模型空间管理 |
| Sigma/WebGL 全局图 | 管理员确实需要大范围只读探索，局部图不足；保持编辑仍用表单 |
| 在线模型精排 | 基准证明传统排序不足，额外延迟及成本收益明确 |
| 全量 GraphRAG 社区摘要 | 出现跨大量材料的研究问答需求；不替代当前镜头方法检索 |
| Yjs 多人实时图编辑 | 存在明确高频同时编辑需求；先用 revision/CAS 解决丢写 |
| 自动爬取/OCR | 确认来源、费用和解析需求后单独增加可控任务 |
| 管理员以外的知识空间 | 产品范围扩大后重新设计数据隔离、计费、分享与发布 |
| 全自动知识自进化 | 已有可靠反馈数据、离线评测和审核防线；不因一次生成失败自动改全局规则 |

## 3. 实施前需核实的环境信息

这些是开发 M0 的检查项，不阻止按本方案设计接口：

- 部署数据库主版本、pgvector 扩展版本、可用维度/索引限制及迁移权限。
- 选定 embedding provider/model、真实维度、中文召回、输入长度、限流、计价和数据出站政策。
- extraction/planning 的平台模型配置、加密密钥版本及预算上限。
- 原始知识材料的完整性、允许的平台用途、来源及缺失文件。
- 平台对象存储 namespace、引用登记和现有 orphan sweep 的适配方式。
- 每阶段增量延迟预算、测试机器配置、初始语料量和管理员审核人。

首发默认行为已在 README 固定。具体供应商/embedding 模型未在对话中确定，不能写死成已经配置成功。模型型号选择通过连接测试与基准完成，再固定 profile version；不需要为此重做领域结构。

## 4. 当前仓库版本与升级策略

仓库 package 配置包括 React `^19.2.4`、`@xyflow/react ^12.10.0`、TanStack Table `9.2.4`、TanStack Query `^5.95.2`，以及现有 Bun/Hono/Drizzle 技术栈。以上是当前项目声明，不是“互联网上的最新版本”声明。

本方案查阅了当前官方文档及 Context7，选择兼容现有应用的能力。实施时读取 lockfile 确认实际安装版本；新增 elkjs 固定经测试版本。React/ReactFlow 的后续升级独立提交，先跑已有工作流画布回归，不能把升级整个前端当知识库开发的隐式前提。

## 5. 官方技术资料与用途

以下是设计参考，不表示这些库会自动提供业务上的版本、审核或知识冲突判断。

- [React 官方文档](https://react.dev/learn)：React 组件和状态职责。
- [React `useDeferredValue`](https://react.dev/reference/react/useDeferredValue)：延后昂贵结果渲染；请求防抖/取消另行实现。
- [ReactFlow 连接验证](https://reactflow.dev/examples/interaction/validation)：拖线即时检查；服务端保持最终语义校验。
- [ReactFlow 可访问性](https://reactflow.dev/learn/advanced-use/accessibility)：焦点、键盘和辅助标签。
- [ReactFlow 性能](https://reactflow.dev/learn/advanced-use/performance)：减少不必要订阅、折叠和样式开销。
- [ReactFlow ELK 示例](https://reactflow.dev/examples/layout/elkjs)：布局输入输出映射参考。
- [ELK.js 官方仓库](https://github.com/kieler/elkjs)：布局算法及 Web Worker 支持。
- [TanStack Table 官方文档](https://tanstack.com/table/latest/docs/introduction)：表格能力；实际开发以仓库已安装 v9 API 为准。
- [pgvector 官方 README](https://github.com/pgvector/pgvector)：精确/近似向量搜索、维度与过滤限制。
- [PostgreSQL SELECT](https://www.postgresql.org/docs/current/sql-select.html)：行锁、SKIP LOCKED 与查询语义。
- [Microsoft GraphRAG 索引方法](https://microsoft.github.io/graphrag/index/methods/)：比较通用实体抽取流水线与本项目的受控方法关系。
- [Microsoft GraphRAG 输出](https://microsoft.github.io/graphrag/index/outputs/)：来源关联的参考；本项目仍采用自己的版本及证据模型。

文档查阅日期为 2026-09-28。动态文档可能随版本变化，具体 API 编写/升级时按项目版本再次通过 Context7 核对。资料中的示例不是可直接替代 Mina 授权、任务恢复、账单和发布实现的完整方案。
