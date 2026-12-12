# Token 处理和第五集续生成修复

2026-09-27。按用户要求取消剧本生成的本地累计 Token 门槛，保留服务商的上下文、额度及速率限制，并提供可操作的错误提示。本次没有连接生产库、部署或调用真实 AI。

## 本次实现

- 新轮次不再设置 `maxGenerationTokens`，生成、续生成和附加回复都不再按累计 Token 判断是否允许调用。旧 JSONB 记录中的该字段仍可读取，但不参与拦截；原有用量记录、计费去重、执行权、超时及尝试次数控制仍保留。
- 平台模型和用户自带服务均在清理供应商错误正文前分类，区分上下文过长、余额/额度不足、单位时间请求或 Token 速率受限。错误结构可以来自 SDK 的 `data`、`cause`、`responseBody` 等包装。不会把上下文超限当作可自动重复的格式降级请求。
- 内部调用前失败记为 `preflight`，保留 `SCRIPT_*` 原因；不再将未发出请求的内部错误归为 BYOK 服务商连接失败。错误界面只使用稳定错误码，不暴露私有上游正文。
- 正式 revise 事务关闭旧轮次后，仍可复用失败执行留下的完整目标。要求同租户、同阶段/步骤/批次、相同轮次输入、相同目标输入及文档身份，且旧执行仍为 `failed`、没有完整候选结果。撤回或重开后已被取代的执行、变更输入和未完成片段不能作为复用来源。历史查找沿用最近 30 轮的边界，并非无限回溯。
- 发送剧本参考前去除内容及来源信息均相同的重复项；不同集、不同版本、不同来源的参考完整保留。没有增加摘要模型调用，也没有裁掉作者选定的整批参考。

## 目前有哪些上下文处理

| 链路 | 当前处理 | 边界 |
| --- | --- | --- |
| 画布聊天 | 按配置取近期历史；支持将更早历史生成摘要，历史附件不重复附带二进制 | 摘要默认关闭；开启后达到消息数/字符数阈值且有较早消息时会额外调用模型。阈值不是精确 Token 计数。本次未开启或调用 |
| 剧本分集正文 | 用户选择步骤参考；当前目标正文按集筛选；本次增加严格重复参考去重、失败续生成复用 | 尚无自动语义摘要。timeline 所选整批参考仍保留，每集输入可能依然很大 |
| 剧本生成后的解释回复 | 原有代码使用有标记的稿件摘录，前后文本合计目标约 8000 字符，另限指令和作者要求片段 | 摘录只供附加解释，不替代原稿或正文生成参考 |

本次线上样本是 27 份不同参考，仅去重不能把每次约 8.5 万输入 Token 大幅压缩。最明确的节省来自**失败后不再重做已完成的前四集**。如果下一步改为“本集完整参考 + 全局设定 + 相邻集摘要”，应作为明确的上下文策略；它会改变跨集信息，不能宣称无损。服务商缓存是否命中及优惠计费仍取决于服务商，不能由本地去重保证。

## 隔离验证

使用 `scripts/test-offline.py`：独立网络/PID 命名空间、清空继承环境、隐藏环境文件、临时 PostgreSQL，仅允许本地 mock。测试未使用环境中的 AI Key 或线上数据库。

- 五集 mock 每集报告 85000 输入 + 5000 输出，累计 **450000 Token**，五集全部完成，旧 300000 门槛不再拦截。旧记录中的上限也不再参与判断；过期与尝试次数边界仍有效。
- 真实 PostgreSQL + 实际 StepRunner + 正式 revise 事务：第一轮前四集已完成，mock 第五集返回上下文超限；重建运行仓储后重试，调用顺序为 **1、2、3、4、5、5**，前四集均有复用来源。模拟第二次第五集成功是验证恢复流程，不表示真实服务商在输入未变时必然解除限制。
- 改变目标输入、改变轮次输入、将旧执行标为已取代、使用其他租户，均不能误复用。
- 结构化和流式两种请求、平台与 BYOK 两类来源均验证上下文超限不盲目重发。调用前失败模型 HTTP 次数为 0，诊断为 `preflight`。
- 合成重复参考从 4 项去重为 3 项，JSON 字节数从 544937 降为 408703；这只是重复样本的字节减少，**不是线上 Token 节省率或吞吐压测**。

验证记录见 [测试与源码指纹](evidence/token-recovery-verification.json)、[事故复现修复后的结果](evidence/production-episode-five-fixed.json)。原 [修复前证据](evidence/production-episode-five-repro.json) 保留。

共 **191 项不同测试通过、0 失败**：165 项回归，加 26 项结构化格式兼容测试；最后的分类优先级调整另复跑了其中 26 项网关测试，不重复计数。共享 contracts 构建、API 与 Web TypeScript 检查、`git diff --check` 均通过。

```sh
python3 scripts/test-offline.py --script scripts/performance/episode-five-repro.ts --expect-fixed
python3 scripts/test-offline.py apps/api/src/modules/screenwriting/engine/step-runner.test.ts apps/api/src/modules/screenwriting/validation-runtime.drizzle-repository.integration.test.ts
python3 scripts/test-offline.py apps/api/src/modules/screenwriting/capability/ai-sdk-model-gateway.test.ts apps/api/src/lib/ai/model-errors.test.ts apps/web/src/features/screenwriting/domain/step-retry.spec.ts
```

## 发布边界

本次 Token/恢复修复没有新增表、列、索引或迁移；发布需包含更新后的共享 contracts、API 和前端。**整条性能分支此前的任务执行权、回执、附件等迁移要求仍适用**，见 [上线操作记录](implementation-runbook.md)，不能据此省略。

未修改线上轮次或代用户重试，尚未验证真实服务商成功生成第五集。部署后刷新工作台，使用原请求重试未完成稿件；若输入、模型或文档身份改变，可能合理地失去复用资格。若服务商确实返回上下文超限，需要减少参考或选择容量足够的模型；单纯等待/重试同一请求不能保证恢复。
