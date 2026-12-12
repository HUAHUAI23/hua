# ADR-0006：BYOK 密钥存入系统钥匙串，来源之间不静默回退

- 状态：提议
- 日期：2026-12-12

## 决定

1. BYOK 密钥与云端刷新 token 存入系统钥匙串（基于 Electron `safeStorage` 或系统钥匙串实现一个 `ctx.credentials` provider），替换 harness 的 `credentials-local`（同一 OS 用户可读的 YAML 文件）；
2. 每种能力（llm、image、video、audio）都由用户明确选择来源：BYOK 或 cloud；**选定的来源失败时直接报错，不偷偷切换到另一种来源**；
3. 任务创建时记录所用连接，轮询与取消都使用同一个连接；
4. 平台密钥只存在于云端网关中，永远不下发到客户端。

## 理由

沿用 mina BYOK 的不变量：用户必须清楚每一笔钱是谁付的。
