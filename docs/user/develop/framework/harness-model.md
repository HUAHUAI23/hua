# Harness core model

English | [中文](harness-model.zh.md)

This page connects the concepts that make a DeepSeek Harness application extensible: capability, service, plugin, tool, Agent, Agent Loop, and Session. It is a conceptual map for developers; package references and lifecycle details remain in the linked pages.

## The central model

A **capability** is something the system can do, such as read files, call a model, or search a knowledge base. A capability is expressed to program code through a **Service**, mounted on the Cordis context as a `ctx` property. A **plugin** provides, extends, or consumes services and registers the resources that connect them. A **tool** is the model-facing form of an operation: its name, description, parameter schema, result presentation, and execution function.

```text
Capability: what the system can do
        ↓ expressed as
Service: the programmatic API, for example ctx.fs or ctx.llm
        ↓ provided, extended, or consumed by
Plugin: the loadable unit that composes code, configuration, and lifecycle
        ↓ optionally exposed to the model as
Tool: a model-callable operation, for example read or bash
```

These are different dimensions. A capability does not have to become a tool. `ctx.llm`, session persistence, approval policy, and Agent creation are capabilities used by the runtime and plugins; they are not normally model-callable tools. Conversely, a tool usually uses one or more services to do its work.

## Services and capability seams

When a capability must support replacement or independent reuse, Harness gives it a three-role seam:

```text
Service Definition  →  declares the ctx service and request/result types
Service Provider    →  implements the service
Consumer            →  uses the service, often through a model-facing tool
```

For a knowledge-base feature, the definition might expose `ctx.knowledge.search()` and `ctx.knowledge.read()`. One provider can call an enterprise API; another can call a local index. A tool consumer can register `knowledge_search` and `knowledge_read`, while a scheduled-summary plugin can call `ctx.knowledge` directly.

The roles may live in one package when the feature is small. Split them when providers, consumers, or the interface need to evolve independently. The Service Definition is the shared dependency; a provider and a consumer do not depend on each other's implementation.

The same pattern explains the built-in LLM seam:

```text
ctx.llm service definition
        ↑
LLM adapter plugin registers a provider adapter
        ↑
Agent requests a provider/model through ctx.llm
```

An adapter plugin contains the protocol conversion logic for requests, endpoints, streaming responses, tool calls, and errors.

## What a plugin contributes

Cordis loads a plugin as a lifecycle unit. Its `apply(ctx)` function receives a context whose injected services are ready. Registrations made through `ctx` are effects owned by that plugin, so unloading the plugin removes its tools, adapters, listeners, and other resources.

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

The plugin is therefore broader than a tool implementation. A simple model capability can be one plugin containing the tool definition and its implementation. A replaceable capability commonly has a provider plugin and a consumer tool plugin. Other plugins can use the provider's service without going through the model or through `ctx.tools`.

`ctx` is not an untyped bag of arbitrary fields. `ctx.fs`, `ctx.llm`, `ctx.tools`, and `ctx.agents` are declared services or registries. `ctx.on`, `ctx.effect`, and `ctx.plugin` are Cordis lifecycle APIs. Adding a new `ctx.<name>` requires a Service Definition and a provider that mounts it; extending an existing service, such as registering an adapter on `ctx.llm`, uses that service's documented extension point.

## How tools reach the model

Plugins register tools with `ctx.tools`. The project does not send every registered tool to every model. When an Agent prepares a model Step, the loop asks the tool registry for the definitions visible to that Agent's scope and captures them in a `ToolStep`.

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

The visible set depends on the profile composition, registry root, Agent scope, preset composition, and registry mode. Two Agents can therefore have different tools even when they run in the same process. The model receives tool names, descriptions, parameter schemas, and other declared metadata; it does not receive the plugin object or the `execute` callback.

The `ToolStep` snapshot keeps the request and execution consistent. Tools added or replaced while a model is responding take effect at the next Step. When the model returns a call, the runtime resolves the name against the calling Agent and that Step's declarations, then runs the resolved `ToolDefinition` through validation, policy, cancellation, and result handling.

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

Two different definitions with the same name in the same deciding scope are a composition error. The runtime does not choose randomly or use the last loaded plugin. A nearer scoped definition can deliberately shadow an ancestor according to the scope rules.

## Agent, Agent Loop, and the execution loop

The terms describe different layers:

| Layer | Responsibility |
| --- | --- |
| `ctx.agents` / `AgentRegistry` | Public create, resume, find, and factory entry point |
| `ctx.agentLoop` / `AgentLoop` | Default factory and lifecycle owner; creates and disposes Agents |
| `ReactLoopAgent` | One live Agent instance with its Session, scope, inbox, model selection, and driver |
| Agentic loop | The repeated execution pattern: model request, tool calls, tool results, and another request until the work ends |

Creating an Agent does not itself mean that a model request has started. An application creates or resumes a Session, asks `ctx.agents` to create an Agent through the registered factory, composes its scoped plugins, and then sends input to the resulting Agent.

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

One Agent has one coordinated driver. Its driver can run many Turns over its lifetime; a Turn can contain many Steps:

```text
Turn
  ├── Step 1: model request → tool calls → tool results
  ├── Step 2: model request → more tool calls
  └── Step 3: final model response
```

The driver is asynchronous and can coexist with other Agents. `AgentLoop` can create many Agents, but it is not a central forever-loop that round-robins every Agent. Each Agent advances when its own inbox wakes its driver.

## A message from input to answer

For a normal chat message, the end-to-end path is:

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

The loop stops the Turn when the model no longer requests tools and no extension keeps the Turn open. A tool result can require another Step, so one user message is not limited to one model request.

If the user sends another ordinary message while the current Turn is running, `followup()` puts it in the Agent's `next-turn` inbox and wakes the existing driver. It does not start a second overlapping driver or alter a request already sent to the model. The current Turn finishes, then the next Turn claims the queued message. `steer()` targets the next Step of the current Turn; `inject()` targets the next Step without waking an idle Agent. Explicit cancellation is the mechanism for stopping current work.

## Session: the durable source of truth

A Session is the event record for one conversation identity; a persistence backend makes that record survive the process. The live Agent is only the runtime that currently drives it; after disposal, a new Agent can resume the same Session from its log.

```text
Session A  ← driven now by →  Agent A
Session A  ← resumed later by → Agent B
```

The Session is an append-only event log. It stores facts needed to reconstruct model-visible history and runtime projections, rather than serializing the Agent object or plugin functions. Typical events include:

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

The persistence path is layered:

```text
Agent driver
    ↓ appends
Session (in-memory event log)
    ↓ owns data and flushes
SessionData / persisted data service
    ↓ delegates storage
JSONL, SQLite, or another SessionPersistence backend
```

The rule **model-visible means logged** keeps requests replayable: the message history, request header, tool declarations, tool calls, and tool results can be derived from durable events. On resume, the system opens and validates the stored data, rebuilds the Session and its projections, composes a fresh Agent scope, and continues from the durable inbox and history. The previous Agent object, network connections, and in-flight promises are not restored.

## Multiple Agents and child Agents

Multiple Sessions can run concurrently:

```text
Session A → Agent A
Session B → Agent B
Session C → Agent C
```

An Agent can also delegate work through the subagent capability. The model-facing `subagent` tool is a consumer; it calls `ctx.subagents`, which selects a provider and starts a child activation. A local provider can create another Harness Agent with its own Session and driver; an external provider can return a handle for work performed by another product.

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

The parent and children have separate runtime state and usually separate Sessions, while the subagent service owns identity, depth, concurrency, messaging, and completion delivery.

## Where new behavior belongs

Use the narrowest documented extension point:

| Need | Extension point |
| --- | --- |
| Add a model provider | Register its adapter on `ctx.llm` |
| Add a model-facing operation | Register a tool on `ctx.tools` |
| Add a reusable internal capability | Define and provide a `ctx.<name>` service |
| Change one Agent's tools or prompt | Compose its Agent scope or preset |
| Apply approval, limits, retry, or observation | Use the relevant `agent/*` or `tools/*` event |
| Add durable, replayable state | Add a `SessionEventMap` event and projection |
| Create or delegate child work | Use `ctx.subagents` and a provider |

Changing the Agent Loop itself is reserved for behavior that cannot attach to these extension points; such a change updates the architecture map and its loop contracts.

## Further exploration

- [Architecture map](../../../architecture.md) — package ownership, profiles, and extension points.
- [Services and dependencies](./service.md) — define and consume `ctx` services.
- [Three-role capability design](../practice/index.md) — build a replaceable Service Definition, Provider, and Consumer.
- [Build a tool](../basic/tool.md) — register a model-facing tool.
- [LLM adapters](../practice/llm-adapter.md) — implement a provider adapter.
- [Agent lifecycle](../../../agent-lifecycle.md) — detailed creation, driving, and teardown sequence.
- [Sessions subsystem](../../../subsystems/session.md) — event vocabulary and projections.
- [Tool execution pipeline](../../../tool-execution-pipeline.md) — policy and execution stages behind `ctx.tools.execute()`.
