# ADR-0002：Hua 代码放在顶层目录 `hua/`

- 状态：已接受（2026-12-13 定稿：F2 于 PR #18 验证 `hua/` 工作区接入构建、tsconfig、lint 与 Host/Client 插件装配）
- 日期：2026-12-12

## 背景

harness 的检查（每个文件 100% 覆盖率、README 契约、字数预算、i18n 配对等）作用于 `packages/*/*`。它的构建（`tsdown.config.ts`）、lint（`.oxlintrc.json`）、路径映射（`tsconfig.base.json`）也只扫描 `packages/*/*` 和 `vendor/*`。

## 决定

Hua 的全部代码放在 `hua/`（`hua/packages/<group>/<pkg>`，包名 `@hua/*`），并修改 4 处构建配置把它接入构建、类型检查与 lint；harness 的检查不作用于 `hua/`，Hua 使用自己的检查（06 §4）。

## 理由

- 所有权边界一眼可见，与基线代码（来自 harness）的边界一眼可见；
- Hua 的质量标准可以独立设定。

## 后备方案

如果接入成本过高（例如 typert 代码生成或 client bundle 的 preset 假设了 `packages/` 路径），改为 `packages/hua-<group>/<pkg>`，同时在各个 harness 检查中排除 `packages/hua-*`。
