# @hua/ui-assets

Hua 的客户端故事资产板插件，注册为 `main` 面板（`hua-assets`）与侧栏面板入口，可通过 `ctx.layout.selectPanel('hua-assets')` 切换。

## 能力

- **资产列表、分类筛选与搜索**：按当前作用域（画布或项目）展示角色（`character`）、场景（`scene`）、道具（`prop`）资产卡片，支持按分类筛选与按名称 / `@ref` / 描述实时搜索。
- **TanStack Query + 事件失效**：通过 `@tanstack/react-query` 查询与变更 `@hua/story-assets/remote`，订阅 `hua/story-assets/changed` 与 `connection/reset` 自动失效对应作用域缓存。
- **创建、编辑与软删除**：支持名称、类型、描述编辑，实时预览与 Host 一致的稳定 `@ref`（创建时自动避让已有键，编辑时锁定类型并展示不可变 `@ref`），删除前二次确认软删除。
- **主题与多语言**：样式使用包级隔离的 CSS Modules 并完全映射到 `--dsw-alias-*` 语义 token（ADR-0008），无颜色字面量；所有文案走 `en` / `zh` 字典（英文 sentence case）。
