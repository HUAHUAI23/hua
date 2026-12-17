# @hua/policy

`decideSpend(config, estimate, usage, granted)` 评估单次 spend 调用。传入经 `Config` 校验的用户设置、本次估价、当前会话的 `@hua/usage` 汇总和同类授权状态。只有 `allow` 可以执行，`require_approval` 需要用户确认。

| 设置 | 默认值 | 行为 |
| --- | --- | --- |
| `autonomy` | `ask_every_time` | 每次询问。`auto_within_budget` 在单次费用严格低于阈值时自动放行，`full_auto` 只受预算限制。 |
| `singleCallThreshold` | 1 | 单次费用等于或高于阈值时，预算内自动档仍需审批。 |
| `sessionBudget` | 10 | 会话已用尽预算，或本次估价超过剩余额度时，返回 `deny_budget` 和 `HUA_POLICY_BUDGET_EXCEEDED`。 |

单次阈值和预算使用估价币种，支持非负金额和最多六位小数。所有自主度和同类授权都遵守预算上限。合计各计量项的 `costRef`，同一组的 `byModel` 明细不重复计费。未计价的零费用行不影响预算。非零费用缺少币种或与本次估价币种不同时，无法在同一预算中比较，停止调用。估价或用量异常时抛出 `PolicyError`，调用方须停止派发。
