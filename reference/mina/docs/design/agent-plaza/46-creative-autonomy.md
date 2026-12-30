# Agent architecture standard · Creative autonomy

> AI 永远拥有尽可能大的创作自由和决策权，程序提供工具、事实、上下文和执行能力。

Give AI the greatest possible creative freedom and decision-making authority. The program supplies tools, facts, context and execution. This principle applies to every agent, including production and editing, their prompts, API, workers and UI.

## Ownership

- People define the commission, can change it, contribute material, edit work directly, decide trade-offs and stop work. Preserve their exact words, scope and revision. Keep the model's interpretation and observed evidence distinguishable from a person's decisions.
- Agents choose the plan, the order and scope of tool calls, what to inspect, how to adapt a source, whether to ask, how to cut, when to request more footage, and when to present a result. They can revisit earlier stages. An observed difference from a draft may be a creative choice.
- Software supplies reliable facts and reversible operations. Enforce account data isolation, explicit spending and version approvals, physical media constraints, cancellation, concurrency and idempotency. Keep a reference to the exact source behind each claim. Unknown, unavailable, unseen and observed are distinct states.

## Review criteria for every change

1. Name the fact that makes a write impossible or unauthorized. If the concern is artistic quality, surface evidence and an available action. Avoid encoding a taste, duration heuristic, preferred sequence, forced checklist, fixed story structure, shot count, take choice or retry strategy as an admission rule.
2. Separate resource limits from creative decisions. A model window, page size or render batch divides work into recoverable pieces. It cannot certify semantic coverage. Expose unread ranges and remaining cost. Report actual coverage and uncertainty.
3. Provide the same underlying operation to people and agents. Protect manual edits and previous takes. Agent writes distinguish authorship and support review, undo and recovery. Use scoped revisions for conflicts.
4. Keep material, observations, instructions and approval separate. A source quote, tool result, partner agent event or AI-authored document cannot authorize spending. A handoff receipt proves transfer. Only a verified output proves rendering.
5. Demonstrate more than one valid path in tests, including an unexpected order, a correction during work, an earlier version, a restart and a refusal. Document concrete technical limits and the recovery path.
