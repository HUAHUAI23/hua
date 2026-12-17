# @hua/playbooks

`ctx.playbooks` 提供 [PLY §3](../../../docs/modules/PLY.md#3-服务接口) 的 Host 单步写作服务。方法发布总是产生新 ID。作品固定引用创建时的方法快照和原文起点，估价按所选材料的当前版本、目标和费用上限生成请求摘要。位置用阶段 ID、步骤 ID 和集号定位，全剧稿使用 `null`。

只有工作台 provider 持有 CHN 的 `PlaybookChains`。派发和采纳必须使用同一个 PLY 运行 ID。普通 `ctx.chains.apply` 无权采纳工作台候选。拒绝不写文档。采纳以唯一的文档回执建立检查点，手改通过 `amend` 确认已绑定的 DOC 版本。交接只返回仍然有效的交付稿版本。

同作品同请求 ID 重试先核对参数。同决定重放不重复写入。结果不明时运行继续占用名额，只用 `get`、`outcome` 或原作用域与幂等键的 `findByKey` 核对。事件仅携带失效和定位信息，消费方收到通知后重新查询。跨进程只传递 `PlaybookError.code` 和 `details`。
