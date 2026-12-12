# ADR-0010：云端服务放在 fork 仓库的 `cloud/` 目录

- 状态：已接受（2026-12-12）
- 日期：2026-12-12

## 背景

桌面端使用 Node + pnpm；云端从 mina 后端裁剪而来，使用 Bun + Hono + PostgreSQL。两边要共享 `contracts`、`ids` 和厂商 caller。经过检查，需要移植的 mina 模块中很少使用 Bun 专有 API（tasks、ai-routing、media 等模块为 0 处）。

## 决定

- 云端代码放在 fork 仓库的 `cloud/` 目录中（`api/`、`gateway/`、`admin/`、`openapi/`），由 pnpm 管理依赖，运行时仍然是 Bun，独立构建和部署。
- 共享包（`@hua/contracts`、`@hua/ids`、`@hua/provider-callers`）通过 workspace 直接引用，并且**禁止使用 Node 或 Bun 专有 API**；网络与文件能力通过参数注入。由 `hua/scripts/verify-deps.ts` 检查。
- 云端的测试可以继续使用 `bun test`；共享包的测试使用 vitest。

## 代价

仓库更大；CI 需要区分桌面端与云端的流水线（按路径触发）。

## 推翻条件

云端团队独立、发布节奏与桌面端完全不同时，可以拆成独立仓库，并把共享包发布到私有 npm 源。
