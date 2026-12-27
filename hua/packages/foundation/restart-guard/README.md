# @hua/restart-guard

hua-base 提供 `ctx.restartGuard`。业务插件通过 `ctx.effect(() => ctx.restartGuard.register(kind, probe))` 注册同步检查，只读本机状态。空数组表示可重启。每次检查都重新收集全部原因，单个检查抛错会产生一条 `unknown`，阻止安装。测试用 `createFakeRestartGuard()` 创建隔离实例。

详见 [PLT-PKG §3.4](../../../docs/modules/PLT-PKG.md#34-何时允许重启)。

导出方在开始写入时调用 `await using handle = beginTransfer(ctx)`，离开作用域自动注销本次写入的检查。
