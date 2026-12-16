# @hua/flows

Host 通过 `ctx.flows` 发起或取消画布流程，并查询运行、成员和有效输出。`hua/canvas/run-state` 在状态提交后发送完整的运行快照。运行态仅保存在本机。

接口与存储约定见 [FLW 模块规格](../../../docs/modules/FLW.md)。

Host 加载 `@hua/flows` 插件时，`ctx.huaDb` 执行 `flows` 模块的待应用迁移。该入口只注册本地表和索引，卸载后保留数据。真实调度服务由后续 provider 挂载。

## 供 B5 和 B6 测试

`createFakeFlows()` 支持直接运行单个节点。分组测试通过 `groupNodes` 提供非空且不重复的成员。通过 `mediaView` 返回节点当前的成功版本和选择，`settleNode` 只改变运行态，画布内容由测试夹具管理。测试可通过 `emit` 转发与实际服务相同的事件。

```ts
const fake = createFakeFlows({
  groupNodes: (canvas, group) => canvas === canvasId && group === groupId ? [nodeId] : undefined,
  mediaView: (canvas, node) => canvas === canvasId && node === nodeId ? view : undefined,
  emit: snapshot => { ctx.emit('hua/canvas/run-state', snapshot) },
})
ctx.provide('flows', fake)
const run = ctx.flows.run(canvasId, { groupId }, { author: 'person', clientId: 'test' })
fake.settleNode(run.id, nodeId, { status: 'succeeded', genTaskId: taskId })
```
