# S3 · SQLite 查询层与运行时验证

- 执行人 E2-codex，2026-12-12。
- 结论供 B0、E1 评审，F7b 依此实现。

## 结论

采用 Node 内置的 `node:sqlite` 与 Kysely 0.29.9。稳定版 Drizzle 0.45.4 未导出 `drizzle-orm/node-sqlite`，实际导入返回 `ERR_PACKAGE_PATH_NOT_EXPORTED`。其 `sqlite-proxy` 可以通过回调连接 DatabaseSync，查询和事务返回 Promise。按 C1 的后备方案选择 Kysely，保留 B2 的同步读与事务接口。

Kysely 内置 SqliteDialect 的 database 参数使用 better-sqlite3 的语句接口，直接传入 DatabaseSync 无法完成查询。适配后执行查询通过。F7b 推荐仅使用 Kysely 查询构造器的 `compile()`，将生成的 `sql` 与 `parameters` 交给 `DatabaseSync.prepare(sql)`，并展开参数调用 `run(...parameters)` 或 `all(...parameters)`。执行与事务所有权集中在 @hua/db，模块只使用受限的读写入口。Kysely 的 Promise 执行接口不进入同步事务回调。

## 实测

Linux x64，两个运行时均使用 SQLite 3.54.1。独立 Node 24.22.3 来自 nodejs.org，归档 SHA256 与该版本 SHASUMS256.txt 一致。Electron 44.11.5 使用本机下载缓存，设置 `ELECTRON_RUN_AS_NODE=1`。代码和依赖位于 `/tmp/hua-e2-s3/`，为可丢弃验证材料。

| 项目 | Node 24.22.3 | Electron 44.11.5 RunAsNode |
|---|---|---|
| 加载 DatabaseSync、开启 WAL、NORMAL、foreign_keys | 通过 | 通过 |
| Kysely 编译 SQL，DatabaseSync 同步执行 | 通过 | 通过 |
| 条件更新第二次影响零行 | 通过 | 通过 |
| outbox 唯一约束失败后，实体修改一起回滚 | 通过 | 通过 |
| 独立只读连接持有旧快照时，写连接提交成功 | 通过 | 通过 |
| 结束读事务后可见新值，只读连接拒绝 DELETE | 通过 | 通过 |
| 迁移 DDL 失败回滚，成功迁移与版本记录同事务提交 | 通过 | 通过 |
| VACUUM INTO 参数化路径含单引号，独立打开备份并 quick_check | 通过 | 通过 |
| 备份包含业务行、迁移记录与 outbox | 通过 | 通过 |
| 一个事务插入 10,000 行 | 20.35 ms | 28.72 ms |
| 只读连接按主键读取 10,000 次 | 141.10 ms | 134.42 ms |

计时为单次样本，表含整数主键与短文本。WAL 验证使用同进程的两个独立连接，尚未测跨进程负载、长事务与磁盘耗尽。验证脚本用 Node assert，逐项断言并在 finally 中关闭连接和删除临时目录。

执行命令如下。复测时先在临时目录安装固定依赖，验证脚本由本次 spike 会话保留。

```sh
npm install --prefix /tmp/hua-e2-s3 --no-audit --no-fund --ignore-scripts drizzle-orm@0.45.4 kysely@0.29.9
source hua/scripts/engineer-env.sh E2 >/dev/null && /tmp/hua-e2-s3/node-v24.22.3-linux-x64/bin/node /tmp/hua-e2-s3/spike.mjs
source hua/scripts/engineer-env.sh E2 >/dev/null && ELECTRON_RUN_AS_NODE=1 /tmp/hua-e2-s3/electron/electron /tmp/hua-e2-s3/spike.mjs
```

## F7b 实现约定

- 业务时间统一为 UTC Unix 毫秒整数，SQLite INTEGER，TypeScript number。Remote 与 JSON 使用同一单位。UUIDv7 使用 TEXT。
- Host 持有一个写连接，写事务使用 BEGIN IMMEDIATE，回调同步完成。异步网络、文件下载与 ffmpeg 在事务外执行。启动、卸载与失败时由 provider 统一关闭连接。
- 只读连接使用 readOnly 模式。每个连接启用 foreign_keys，写连接设置 WAL 与 synchronous=NORMAL，busy_timeout 由 Config 配置。所有写事务经同一写入口串行执行。
- 模块注册有序的 (module, version, up)，版本为正整数且唯一。迁移前完成备份，迁移 SQL 与版本记录原子提交。注册模块时校验已应用版本，发现库中该模块版本高于当前支持版本时停止装载并报告错误。
- 启动执行 quick_check。每日与迁移前在事务外 VACUUM INTO 到唯一备份文件，检查成功后纳入保留队列，保留最近 7 份。恢复前关闭全部连接并保留损坏原库。
- 可备份表由统一辅助函数设置 updated_at、rev、origin_device_id，删除写 deleted_at 墓碑。实体修改与 cloud_outbox 记录同事务提交，outbox 的 (entity_type, entity_id, rev) 唯一。运行态和任务表按 ADR-0012 排除云备份。

## 风险与剩余验证

Kysely 的内置驱动不会直接适配 node:sqlite，SQL 编译与同步执行间的适配代码由 @hua/db 维护。F7b 必须覆盖绑定参数、RETURNING、空结果、BigInt 策略及事务重入。Drizzle schema 不能直接作为本地表定义复用。

本机默认 Node 仍为 24.13.0，本次使用独立下载的 24.22.3。F1 仍需统一开发运行时。macOS、Windows 的 RunAsNode 与安装包验证交由 F1/F6 的平台检查，当前没有这些平台的实测结果。F7b 的调度、备份轮转、真实进程崩溃和资源释放测试尚待实现。

参考 npm 包的固定版本源码与接口声明，以及 B2 §5.1、09 §7、ADR-0012。 [B2](../engineering/B2-data-media.md) · [数据归属](../09-data-placement.md) · [ADR-0012](../adr/0012-cloud-space-backup.md) · [Drizzle](https://www.npmjs.com/package/drizzle-orm/v/0.45.4) · [Kysely](https://www.npmjs.com/package/kysely/v/0.29.9)
