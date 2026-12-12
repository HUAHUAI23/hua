# Harness 核心模型

[English](harness-model.md) | 中文

本文把 DeepSeek Harness 可扩展性的几个核心概念连接起来：能力、服务、插件、工具、Agent、Agent Loop 和 Session。它是一张面向开发者的概念地图；包级参考和生命周期细节仍以链接页面为准。

## 核心模型

**能力**是系统能够完成的事情，例如读取文件、调用模型或查询知识库。能力通过 **Service** 表达给程序代码，并以 `ctx` 属性挂载在 Cordis 上下文中。**插件**提供、扩展或使用服务，并注册连接这些部分所需的资源。**工具**是面向模型的操作形式：名称、描述、参数 schema、结果展示方式和执行函数。

```text
Capability: what the system can do
        ↓ expressed as
Service: the programmatic API, for example ctx.fs or ctx.llm
        ↓ provided, extended, or consumed by
Plugin: the loadable unit that composes code, configuration, and lifecycle
        ↓ optionally exposed to the model as
Tool: a model-callable operation, for example read or bash
```

这几个概念关注的是不同层面。能力不一定要成为工具。`ctx.llm`、Session 持久化、审批策略和 Agent 创建都是运行时或插件使用的能力，通常不会成为模型工具。相反，工具通常会使用一个或多个服务完成工作。

## 服务与能力 seam

当一项能力需要支持替换或独立复用时，Harness 将它组织成包含三种角色的 seam：

```text
Service Definition  →  declares the ctx service and request/result types
Service Provider    →  implements the service
Consumer            →  uses the service, often through a model-facing tool
```

以知识库为例，定义包可以提供 `ctx.knowledge.search()` 和 `ctx.knowledge.read()`。一个 Provider 可以调用企业 API，另一个 Provider 可以调用本地索引。工具 Consumer 注册 `knowledge_search` 和 `knowledge_read`，定时摘要插件则可以直接调用 `ctx.knowledge`。

功能简单时，三个角色可以放在一个包中。只有当 Provider、Consumer 或接口需要独立演进时才拆包。Service Definition 是共享依赖；Provider 和 Consumer 不依赖对方的实现。

内置 LLM seam 也是同一种模式：

```text
ctx.llm service definition
        ↑
LLM adapter plugin registers a provider adapter
        ↑
Agent requests a provider/model through ctx.llm
```

适配器插件包含协议转换逻辑：请求映射、认证、流式响应转换、工具调用转换和错误映射。它向 `ctx.llm` 注册适配器，通常不会注册模型工具。

## 插件提供什么

Cordis 将插件作为生命周期单元加载。插件的 `apply(ctx)` 会收到一个已经准备好注入服务的上下文。通过 `ctx` 完成的注册都是由插件拥有的副作用，因此插件卸载时会移除它的工具、适配器、监听器和其他资源。

```text
profile / bundle configuration
        ↓
Cordis loads plugin and waits for inject dependencies
        ↓
plugin.apply(ctx)
        ├── provide or extend a service
        ├── register tools or LLM adapters
        ├── listen to events and policies
        └── acquire resources with cleanup
        ↓
plugin is composed into the running application
```

因此，插件的范围大于工具实现。简单的模型能力可以由一个插件同时包含工具定义和实现。可替换能力通常拆成 Provider 插件和 Consumer 工具插件。其他插件可以使用 Provider 提供的服务，不必经过模型，也不必经过 `ctx.tools`。

`ctx` 不是可以随意写入字段的无类型对象。`ctx.fs`、`ctx.llm`、`ctx.tools` 和 `ctx.agents` 是已声明的服务或注册表；`ctx.on`、`ctx.effect` 和 `ctx.plugin` 是 Cordis 生命周期 API。新增 `ctx.<name>` 需要 Service Definition 和挂载它的 Provider；向 `ctx.llm` 注册适配器这类扩展，则使用已有服务定义的扩展点。

## 工具如何到达模型

插件通过 `ctx.tools` 注册工具。项目不会把所有已注册工具发送给每个模型。Agent 准备一个模型 Step 时，循环会根据该 Agent 的作用域查询工具定义，并将结果捕获为 `ToolStep`。

```text
plugin registers tools
        ↓
tool registry resolves the Agent's scope
        ↓
current Step captures one definition per visible name
        ↓
request assembly includes tool schemas
        ↓
ctx.llm sends the request to the selected model
```

可见集合取决于 profile 组合、注册表根、Agent 作用域、preset 组合和注册表模式。因此，同一进程中的两个 Agent 也可能拥有不同工具。模型收到的是工具名称、描述、参数 schema 和其他声明元数据；它看不到插件对象，也看不到 `execute` 回调。

`ToolStep` 快照保证请求和执行使用同一组定义。模型响应期间新增或替换的工具，要到下一个 Step 才生效。模型返回调用后，运行时会根据调用 Agent 和该 Step 的声明解析工具名称，再经过校验、策略、取消和结果处理执行解析出的 `ToolDefinition`。

```text
model returns { name: "knowledge_search", arguments: ... }
        ↓
ctx.tools.execute({ agent, toolStep, calls })
        ↓
resolve one definition by name + Agent scope + Step snapshot
        ↓
run the definition's execute function
        ↓
the function may call ctx.knowledge or another service
        ↓
record tool/result and continue the Agent
```

同一决定作用域中存在两个不同定义的同名工具时，会产生组合错误；运行时不会随机选择，也不会简单使用最后加载的插件。按照作用域规则，较近作用域的定义可以有意覆盖祖先作用域的定义。

## Agent、Agent Loop 与执行循环

这些名称对应不同层次：

| 层次 | 职责 |
| --- | --- |
| `ctx.agents` / `AgentRegistry` | 对外提供创建、恢复、查找和工厂入口 |
| `ctx.agentLoop` / `AgentLoop` | 默认工厂和生命周期所有者，创建并销毁 Agent |
| `ReactLoopAgent` | 一个活跃 Agent 实例，拥有 Session、作用域、收件箱、模型选择和 driver |
| Agentic loop | 反复执行模型请求、工具调用、工具结果和下一次请求，直到工作结束 |

创建 Agent 本身不等于已经开始模型请求。应用先创建或恢复 Session，再通过已注册的工厂调用 `ctx.agents` 创建 Agent，组装它的作用域插件，最后向返回的 Agent 发送输入。

```text
create or resume Session
        ↓
ctx.agents.create(...)
        ↓ delegates to
AgentLoop factory
        ↓
create Agent scope and run setup
        ↓
construct ReactLoopAgent and publish it
        ↓
followup(user message) wakes its driver
```

一个 Agent 只有一个协调的 driver。它的生命周期可以执行多个 Turn；一个 Turn 又可以包含多个 Step：

```text
Turn
  ├── Step 1: model request → tool calls → tool results
  ├── Step 2: model request → more tool calls
  └── Step 3: final model response
```

driver 是异步的，可以和其他 Agent 同时运行。`AgentLoop` 可以创建很多 Agent，但它不是一个永远运行、轮询所有 Agent 的中央循环。每个 Agent 在自己的收件箱唤醒时推进自己的工作。

## 从输入到回答的一条消息流程

普通聊天消息的端到端路径如下：

```mermaid
sequenceDiagram
    participant U as User
    participant A as Agent
    participant L as Agent Loop
    participant M as Model
    participant T as Tool runtime
    participant S as Session

    U->>A: followup(message)
    A->>S: append inbox insertion
    A->>L: wake driver
    L->>S: turn/start, claim input
    L->>S: step/start, user/message, request/header
    L->>M: request + visible tool schemas
    M-->>L: assistant response and tool calls
    L->>S: assistant/message, tool/call
    L->>T: execute calls
    T-->>L: tool results
    L->>S: tool/result, step/end
    L->>M: next Step with derived history and results
    M-->>L: final response
    L->>S: assistant/message, turn/end
    L-->>U: live events and rendered answer
```

当模型不再请求工具，且没有扩展逻辑要求保持 Turn 开启时，循环结束该 Turn。工具结果可能要求下一次模型请求，因此一条用户消息不局限于一次模型调用。

如果当前 Turn 正在运行时用户又发送普通消息，`followup()` 会把它放入 Agent 的 `next-turn` 收件箱，并唤醒已有 driver。它不会启动第二个重叠 driver，也不会改写已经发给模型的请求。当前 Turn 完成后，下一个 Turn 才领取这条消息。`steer()` 面向当前 Turn 的下一个 Step；`inject()` 也面向下一个 Step，但不会唤醒空闲 Agent。需要停止当前工作时，应显式取消 Agent。

## Session：持久化事实来源

Session 是一段会话身份的事件记录；挂载持久化后端后，这份记录可以跨进程保留。活跃 Agent 只是当前驱动它的运行时；Agent 释放后，可以从同一日志恢复出新的 Agent。

```text
Session A  ← driven now by →  Agent A
Session A  ← resumed later by → Agent B
```

Session 是仅追加的事件日志。它保存用于重建模型可见历史和运行时投影的事实，而不是序列化 Agent 对象或插件函数。常见事件包括：

```text
Session header: id, creation metadata, cwd, parent/fork and preset metadata
turn/start, turn/end
step/start, step/end
user/message and system/message
assistant/message and settled assistant/attempt
request/header and request/context
tool/call and tool/result
inbox mutations for pending followups and recovery
plugin-defined durable events, such as compaction records
```

持久化链路分为几层：

```text
Agent driver
    ↓ appends
Session (in-memory event log)
    ↓ owns data and flushes
SessionData / persisted data service
    ↓ delegates storage
JSONL, SQLite, or another SessionPersistence backend
```

**模型可见即已记录**保证请求可回放：消息历史、请求 header、工具声明、工具调用和工具结果都能从持久事件中派生。恢复时，系统打开并校验存储数据，重建 Session 及其投影，重新组装 Agent 作用域，再从持久化的 inbox 和历史继续。上一次的 Agent 对象、网络连接和进行中的 Promise 不会被恢复。

## 多 Agent 与子 Agent

多个 Session 可以并发运行：

```text
Session A → Agent A
Session B → Agent B
Session C → Agent C
```

Agent 也可以通过 subagent 能力委派工作。面向模型的 `subagent` 工具是一个 Consumer；它调用 `ctx.subagents`，由后者选择 Provider 并启动子激活。进程内 Provider 可以创建拥有独立 Session 和 driver 的 Harness Agent；外部 Provider 也可以返回由其他产品执行的工作句柄。

```text
parent Agent
    ↓ model calls subagent tool
tool-subagent plugin
    ↓
ctx.subagents.startActivation(...)
    ↓
child provider creates or delegates child work
    ↓
child Agent / external run works independently
    ↓
result or completion notice returns to the parent
```

父子 Agent 拥有独立的运行时状态，通常也拥有独立 Session；subagent 服务负责身份、深度、并发、通信和完成结果投递。

## 新行为应该放在哪里

使用最窄的已记录扩展点：

| 需求 | 扩展点 |
| --- | --- |
| 添加模型提供方 | 在 `ctx.llm` 上注册适配器 |
| 添加模型可调用操作 | 在 `ctx.tools` 上注册工具 |
| 添加可复用的内部能力 | 定义并提供 `ctx.<name>` 服务 |
| 改变一个 Agent 的工具或提示词 | 组装它的 Agent 作用域或 preset |
| 添加审批、限制、重试或观测 | 使用相应的 `agent/*` 或 `tools/*` 事件 |
| 添加可持久化、可回放的状态 | 添加 `SessionEventMap` 事件和投影 |
| 创建或委派子工作 | 使用 `ctx.subagents` 和 Provider |

只有在这些扩展点无法承载需求时才修改 Agent Loop；这类修改需要同步更新架构地图和循环契约。

## 延伸阅读

- [架构地图](../../../architecture.zh.md)：包职责、profile 和扩展点。
- [服务与依赖](./service.zh.md)：定义和使用 `ctx` 服务。
- [能力的三种角色设计](../practice/index.zh.md)：构建可替换的 Service Definition、Provider 和 Consumer。
- [开发一个工具](../basic/tool.zh.md)：注册面向模型的工具。
- [LLM 适配器](../practice/llm-adapter.zh.md)：实现模型提供方适配器。
- [Agent 生命周期](../../../agent-lifecycle.zh.md)：创建、驱动和收尾的详细顺序。
- [Session 子系统](../../../subsystems/session.zh.md)：事件词汇和投影。
- [工具执行流水线](../../../tool-execution-pipeline.zh.md)：`ctx.tools.execute()` 背后的策略和执行阶段。
