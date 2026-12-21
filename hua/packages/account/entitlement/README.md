# @hua/entitlement

Host 通过 `ctx.entitlements` 读取权益、订阅变化、请求刷新和判断本地订阅功能。界面可从 `@hua/entitlement/types` 导入只读的 `EntitlementView`。快照使用 Unix 毫秒和十进制整数字符串，余额缺失与余额为零含义不同。余额只供展示。基础能力始终可用，云端请求由服务端鉴权。

测试用 `new FakeEntitlements({ localFeatures, now, refresh })` 注入白名单、时钟和已脱敏的刷新结果。默认空快照、空白名单，无网络与持久化。用 `publish` 模拟状态变化，`clear` 模拟退出。订阅先发当前值，后续合并连续更新，取消时结束。每次读取重新判断到期与宽限截止时间，模拟定时器唤醒时可调用 `publish` 通知订阅者。

付费来源由 `ctx.connections` 按能力分别保存。权益变化不改变用户选择。

在 Host 加载插件时，`ctx.huaDb` 注册 `entitlement` v1 迁移。严格表 `cloud_cache` 按环境、用户、账号和类型唯一。权益和余额必须绑定用户与账号，公共目录两项均为空。缓存不写入云空间 outbox。

Host 只按当前环境的公钥表选择 Ed25519 公钥，验签后核对声明和账号。JWT 使用 UTC 秒，视图使用毫秒。有效期最长 24 小时，之后最多宽限 7 天，截止时刻立即切换状态。权益声明、签名和缓存读取错误均不包含在界面数据中，界面只接收脱敏快照和错误码。
