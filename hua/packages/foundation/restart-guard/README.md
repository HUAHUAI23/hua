# @hua/restart-guard

`registerRestartProbe(ctx, kind, read)` 随业务插件和检查服务的生命周期注册与注销。每次检查调用 `read`，只上报数量大于零的任务及已知的最晚截止时间。读取失败由检查服务报告为 `unknown`。

hua-base 提供 `ctx.restartGuard`。业务插件通过 `ctx.effect(() => ctx.restartGuard.register(kind, probe))` 注册同步检查，只读本机状态。空数组表示可重启。每次检查都重新收集全部原因，单个检查抛错会产生一条 `unknown`，阻止安装。测试用 `createFakeRestartGuard()` 创建隔离实例。

详见 [PLT-PKG §3.4](../../../docs/modules/PLT-PKG.md#34-何时允许重启)。

导出方在开始写入时调用 `await using handle = beginTransfer(ctx)`，离开作用域自动注销本次写入的检查。
