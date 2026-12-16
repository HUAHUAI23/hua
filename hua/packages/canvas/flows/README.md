# @hua/flows

Host 通过 `ctx.flows` 发起或取消画布流程，并查询运行、成员和有效输出。`hua/canvas/run-state` 在状态提交后发送完整的运行快照。运行态仅保存在本机。

接口与存储约定见 [FLW 模块规格](../../../docs/modules/FLW.md)。

Host 加载 `@hua/flows` 插件时，`ctx.huaDb` 执行 `flows` 模块的待应用迁移。该入口只注册本地表和索引，卸载后保留数据。真实调度服务由后续 provider 挂载。
