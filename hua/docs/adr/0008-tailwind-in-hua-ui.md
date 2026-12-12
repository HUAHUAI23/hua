# ADR-0008：Hua 的 UI 包内使用 Tailwind 4

- 状态：已接受（2026-12-12）
- 日期：2026-12-12

## 背景

harness 的样式规范（`docs/web-styling.md`）要求 CSS Modules + clsx + `--dsw-*` 主题 token，明确禁止 Tailwind 和组件库。mina 中需要移植的 UI 约 7.8 万行，全部基于 Tailwind 4 + radix / base-ui + cva。改写为 CSS Modules，预计会让 M2 和 M3 各多出 2–4 周。

## 决定

- 只有 `hua/packages/client/*` 可以使用 Tailwind 4；harness 外壳保持不变。
- Tailwind 的主题变量映射到 harness 的 `--dsw-alias-*` 语义 token（颜色、圆角、阴影、字体），明暗主题自动跟随；Hua 代码中禁止写颜色字面量。
- 开启 harness `ui-renderer` 的包级样式隔离，防止 Tailwind 的 preflight 影响外壳。
- 组件优先复用 harness `ui-primitives`，其中没有的才使用 base-ui；不引入 radix。图标可以使用 lucide-react。

## 代价

同一个应用中有两套样式体系。缓解：token 映射、包级样式隔离、设计评审时检查明暗两种主题。

## 推翻条件

如果 token 映射无法保证视觉一致，或者包级样式隔离无法阻止样式冲突，就改为在 Hua 中逐步迁移到 CSS Modules。
