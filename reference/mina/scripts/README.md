# 仓库脚本

这些脚本与业务代码一起维护；存入 Git 不等于全部放进生产镜像或在上线时自动执行。

| 范围 | 用途 | 执行边界 |
| --- | --- | --- |
| `build/binary.ts` | Bun 单文件编译、资源检查和静态预压缩 | 仅在构建环境运行 |
| `docker/main.ts`、`docker/start.ts` | 统一二进制命令、Web/API 生产启动入口 | 编译进二进制，运行镜像不复制源码 |
| `docker/migrate.ts` | 既有数据库升级 CLI 的统一分派 | 发布时显式执行，不随服务启动 |
| `docker/smoke.ts` | 二进制/容器资源、HTTP、WebSocket 和退出验证 | 本地或 CI 使用合成配置运行 |
| `check-*.ts`、构建及 vendor 工具 | 仓库检查、构建和依赖资源维护 | 开发或 CI 按需执行 |
| `test-offline.py` | 隔离网络、环境文件和数据库的测试入口 | 性能回归使用此入口，不调用真实 AI |
| `performance/mock-load.ts` 及 `mock-load/` | 使用实际服务与本地假模型做聊天/任务负载测试 | 只能从离线入口启动 |
| `performance/*-browser.ts` | 使用实际前端组件/hooks 的本地浏览器验证 | 需要现有 Chromium；当前脚本使用 `/home/ubuntu/.cache/ms-playwright`，其他机器需调整缓存路径 |
| `performance/episode-five-repro.ts`、隔离诊断和微基准 | 故障复现及局部性能验证 | 使用合成数据和临时数据库 |
| `performance/table-usage.py` | 统计表在源码中的引用 | 没有引用不构成删表依据 |
| `performance/read-only-audit.ts` | 数据库元数据、计数与执行计划审计 | 手动工具，会使用 `MINA_AUDIT_DATABASE_URL` 或 `MINA_DATABASE_URL`；不属于离线 mock，不自动执行 |

数据库升级 CLI 位于 `apps/api/scripts/db/`，实现位于 `apps/api/src/db/`，也需要版本化。它们会修改目标数据库，应按 [上线操作记录](../docs/performance/implementation-runbook.md) 执行。支持的命令通过 `mina-server migrate --help` 查看；构建、首次建库及测试步骤见 [二进制部署说明](../docs/deployment/binary.md)。

常用无付费验证：

```sh
python3 scripts/test-offline.py apps/api/src/modules/tasks
python3 scripts/test-offline.py --script scripts/performance/mock-load.ts --smoke
python3 scripts/test-offline.py --script scripts/performance/episode-five-repro.ts --expect-fixed
```

`.env`、密钥、数据库连接串、临时日志及真实库采样不入库。合成测试指标、测试清单和必要源码指纹保留在 `docs/performance/evidence/`；每次测试应注明环境、场景和局限，不能将 mock 结果当作真实服务商容量。针对具体线上记录的诊断文档、SQL 与采样保留在本地，由 `.gitignore` 排除。
