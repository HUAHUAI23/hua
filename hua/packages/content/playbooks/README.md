# @hua/playbooks

`ctx.playbooks` 提供 [PLY §3](../../../docs/modules/PLY.md#3-服务接口) 的 Host 单步写作服务。方法发布总是产生新 ID。作品固定引用创建时的方法快照和原文起点，估价按所选材料的当前版本、目标和费用上限生成请求摘要。位置用阶段 ID、步骤 ID 和集号定位，全剧稿使用 `null`。

只有工作台 provider 持有 CHN 的 `PlaybookChains`。派发和采纳必须使用同一个 PLY 运行 ID。普通 `ctx.chains.apply` 无权采纳工作台候选。拒绝不写文档。采纳以唯一的文档回执建立检查点，手改通过 `amend` 确认已绑定的 DOC 版本。交接只返回仍然有效的交付稿版本。

同作品同请求 ID 重试先核对参数。同决定重放不重复写入。结果不明时运行继续占用名额，只用 `get`、`outcome` 或原作用域与幂等键的 `findByKey` 核对。事件仅携带失效和定位信息，消费方收到通知后重新查询。跨进程只传递 `PlaybookError.code` 和 `details`。

`createFakePlaybooks` 接收同一个 DOC 服务、`createFakeChains` 的 `chains` 和 `playbooks`（传给 `playbookChains`），以及 Host 绑定的 `canAccess`、`approved` 和 `origin`。每个实例独立保存记录。测试可通过 `onChanged`、`onRun`、`onCheckpoint` 接收通知，使用 `reconcile` 模拟 Host 收到链终态后的回查。内存服务不建表、不启动真实 job，也不持久化记录。

fake 在追加检查点时增加作品修订。请求重放与决定重放先核对已有记录。采纳中或结果不明的运行仍占用活动名额。工作台位置沿用 PLY-0 样本的稳定步骤 ID，分集准备步骤只展开一次。语言使用 CHN 的 `zh-Hans` 或 `en`。材料只传所选原文和上游版本，检查点另存对应位置和父检查点。

`tests/contract.ts` 导出 `playbooksContract(create)`，每例向工厂提供独立的离线 CHN、DOC、访问与审批条件，以及同步事件监听器。持久 provider 可按 `tests/fake.spec.ts` 的方式绑定，覆盖跨域、旧修订、重复派发与决定、响应丢失后的核对、拒绝和手改交接。
