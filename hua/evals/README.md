# PRE-1 录制回归

在仓库根目录运行以下聚焦测试，工程师按自己的槽位加载隔离环境。

```sh
source hua/scripts/engineer-env.sh E1 >/dev/null && HUA_MODEL_MODE=mock node_modules/.bin/vitest run --maxWorkers=1 hua/packages/agent/presets/tests/evals.spec.ts
```

`recordings.ts` 保存问答、画布读写和参数修正、批准与拒绝「画一只猫」、超预算、查看已导入图片的响应序列与预期。每个场景有单独的 Session 和已绑定的画布，含生图节点和文本便签。回放使用真实 Agent Loop、SQLite 画布、媒体存储、附件、工具和单次审批审计。模型响应、用户应答和排队任务由测试提供，不访问厂商，不产生实际费用。回放将每个会话的美元上限设为 0.167。正方形图片估价恰好达到上限，横图估价 0.25 美元，策略在请求审批前拒绝横图。另有测试覆盖会话恢复和审批期间其他调用占用额度。成功率衡量录制动作是否仍能执行，不能推断真实模型的工具选择能力。

`run.ts` 读取实际请求和 Session 事件，按 Harness Token Meter 估算首步输入、累计输入、工具结果和各步新增 facts。前缀键为首条系统消息内容的 SHA-256。快照对照同一问题在 standard 和 hua-general 下的首步开销，两个组合均只加载 todo 作为通用工具。工具变更、Persona 或 facts 调整后，先检查差异，再用聚焦命令附加 `-u` 更新快照，并在 PR 中给出对比。

## MNA-2 提示词对比

[精简提示词评测](prompts/README.md) 比较七条链的双语协议和输入长度，并用六份剧本核对资产提取与分镜创作。
