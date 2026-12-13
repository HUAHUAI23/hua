# @hua/test-support

为 Hua Host 集成测试提供隔离的数据目录、真实 SQLite 和 loopback HTTP mock 服务。

## 测试环境

`createTestEnvironment()` 创建唯一临时 `HUA_HOME`，并通过 `@hua/db` 的 `openTestDatabase()` 打开真实 SQLite。返回的 `home`、`databasePath` 与 `database` 可用于装配 Host 和迁移。测试结束时必须 `await cleanup()`，它先关闭数据库，再递归删除临时目录。fixture 不读写 `process.env`，调用方按需把 `home` 注入到应用配置。

```ts
const environment = await createTestEnvironment()
try {
  // 用 environment.home 配置 Host，用 environment.database 注册业务迁移。
} finally {
  await environment.cleanup()
}
```

## HTTP mock

`createMockHttpServer()` 绑定 `127.0.0.1` 的系统分配端口，启动完成后返回 `baseUrl`。用 `route(method, pathname, handler)` 注册动态路由，返回的 disposer 可以撤销单条路由。`jsonResponse()` 与 `bytesResponse()` 提供固定响应。`cleanup()` 可重复调用，并会等待 Node 确认监听 socket 已关闭。

```ts
const server = await createMockHttpServer()
try {
  server.route('GET', '/health', (_request, response) => jsonResponse(response, { ok: true }))
} finally {
  await server.cleanup()
}
```
