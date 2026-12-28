# @hua/ui-assets

画布列表通过 `@hua/ui-layout` 挂载的 `remote.canvas` 查询，插件卸载时只释放自身挂载的服务。

Hua 的客户端故事资产板插件，注册为 `main` 面板（`hua-assets`）与侧栏面板入口，可通过 `ctx.layout.selectPanel('hua-assets')` 切换；同时提供 Host 侧 `AssetActionsRemote` 处理本地图片上传导入绑定与画布关联生图节点定位/创建。

画布标题栏的「角色与场景」通过 `hua.canvas.actions` 打开面板内的抽屉。独立画布只显示本画布的资产，项目画布显示项目共享资产。封面优先取默认状态主图，缺图时取其他状态的图片。列表与详情复用资产板的查询、变更流和编辑操作。

「引用到对话」向同一画布旁的输入框插入 `storyMedia` 引用。空状态的提取请求追加在现有草稿末尾，等待用户发送。收到 `hua/assets/navigate` 后优先使用当前画布，否则打开作用域匹配的画布并显示资产详情。

## 能力

- **资产列表、分类筛选与搜索**：没有画布时可直接新建第一张画布并留在资产页。按当前画布或项目展示角色（`character`）、场景（`scene`）、道具（`prop`）资产卡片，支持按分类筛选与按名称 / `@ref` / 描述实时搜索。
- **TanStack Query + Host 变更流失效**：通过 `@tanstack/react-query` 查询与变更 `@hua/story-assets/remote`，订阅 Host `storyAssets.watch` 变更流与 `connection/reset` 自动失效对应作用域缓存（含 `reservedRefs` 与资产详情）。
- **创建、编辑与软删除**：创建时按类型与规范化名称（大小写与 NFKC 等价）拦截同名冲突并引导编辑已有资产，实时预览 `@名称`，跨类型重名时附上类型；编辑时锁定类型，引用随改名更新；删除前二次确认软删除。
- **变体管理与继承预览**：在资产详情面板中管理默认态（`base`）与分集/状态变体的新增、编辑、删除与继承链预览，支持实时预览并一键复制稳定 `@var_*` 引用键；变体保存和建立图片节点由共享的 `AssetActions` 以用户身份写入。变体提交通过 Host `assetActions.saveVariant` 读取并保留最新资产名称，避免覆盖并发改名。
- **图片画廊与 `@hua/ui-media` 联动**：自有与继承图片画廊使用 `@tanstack/react-virtual` 虚拟滚动，缩略图通过 `/hua/media/:id?v=thumb&rev=1` 按需加载；本地图片上传通过客户端前置 20 MiB 校验与受认证二进制流式路由 `POST /api/hua.assets.upload` 直接导入 `@hua/media-store` 并绑定到当前变体，支持设为主图、移除图片、子变体继承图预览，点击缩略图打开 `@hua/ui-media` 媒体查看器。
- **画布生图节点一键定位 / 发起**：从资产详情一键定位当前画布中关联该资产/变体的 `image_generation` 节点（选中非默认态变体时严格按该变体匹配，不回退到默认态节点；未命中时新建预填 `@ref` / `@var_*` 提示词的生图节点），并通过 `hua/canvas/navigate` 跳转居中。
- **主题与多语言**：样式使用包级隔离的 CSS Modules 并完全映射到 `--dsw-alias-*` 语义 token（ADR-0008），无颜色字面量；所有文案走 `en` / `zh` 字典（英文 sentence case）。

角色详情可试听全部声音、设置主声音和解除绑定。移除主声音后，下一条成为主声音。

角色、场景与道具的详情可预览或移除视频，展示封面、时长与格式。
