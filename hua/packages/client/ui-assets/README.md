# @hua/ui-assets

Hua 的客户端故事资产板插件，注册为 `main` 面板（`hua-assets`）与侧栏面板入口，可通过 `ctx.layout.selectPanel('hua-assets')` 切换。

## 能力

- **资产列表、分类筛选与搜索**：按当前作用域（画布或项目）展示角色（`character`）、场景（`scene`）、道具（`prop`）资产卡片，支持按分类筛选与按名称 / `@ref` / 描述实时搜索。
- **TanStack Query + Host 变更流失效**：通过 `@tanstack/react-query` 查询与变更 `@hua/story-assets/remote`，订阅 Host `storyAssets.watch` 变更流与 `connection/reset` 自动失效对应作用域缓存（含 `reservedRefs`）。
- **创建、编辑与软删除**：创建时按类型与规范化名称（大小写与 NFKC 等价）拦截同名冲突并引导编辑已有资产，结合 Host 含软删除墓碑的 `reservedRefs` 实时预览与保存一致的稳定 `@ref`；编辑时锁定类型并展示不可变 `@ref`；删除前二次确认软删除。
- **主题与多语言**：样式使用包级隔离的 CSS Modules 并完全映射到 `--dsw-alias-*` 语义 token（ADR-0008），无颜色字面量；所有文案走 `en` / `zh` 字典（英文 sentence case）。
