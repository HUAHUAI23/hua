# @hua/story-assets

Host 通过 `ctx.storyAssets` 管理角色、场景、道具及其变体与图片。独立画布传入 `{ kind: 'canvas', id }`，同一项目内的画布共用 `{ kind: 'project', id }`。引用键只在所属作用域内解析。

接口、持久化和失败处理见 [AST 模块规格](../../../docs/modules/AST.md)。

Host 加载插件时，`ctx.huaDb` 执行 `story_assets` 迁移并注册三张备份表，`ctx.mediaStore` 注册图片和声音引用所有者。插件提供 SQLite 持久化的 `ctx.storyAssets`。新增、更新和软删除使用事务内的 `session.writeSyncable`，图片及声音引用通过同一事务的 `mediaStore.ref` / `unref` 维护。软删除保留行和已分配引用键。

`upsert` 按 ID 或作用域、类型与规范化名称创建或更新资产，并合并变体；传入 `createOnly: true` 时仅允许新建，若同作用域已存在同类型同名资产则返回 `HUA_ASSET_CONFLICT`。`delete` 软删除资产及其变体和图片。`deleteVariant` 软删除非默认变体及图片，仍被其他变体继承时返回冲突。`addImage` 添加绑定，`updateImage` 更新说明或主图，`removeImage` 软删除绑定。`get` 返回包含有效变体与图片的快照。`resolveRef(scope, assetRef, options)` 按文本中的显式 `@var_` 引用、文本状态匹配、分集变体 ID、默认变体的顺序，返回首个有图片的状态的主图或第一张图片。

## 契约测试

契约测试使用 `createFakeStoryAssets()` 注入独立内存实例。fake 接受已分配的媒体 ID，不读取媒体文件。共享契约由 fake 与 SQLite 服务共同运行。

```ts
const scope = { kind: 'canvas', id: newCanvasId() } as const
const asset = ctx.storyAssets.upsert(scope, { type: 'character', name: 'Li' }, { author: 'person' })
const image = ctx.storyAssets.addImage(asset.defaultVariantId, newMediaObjectId())
const target = ctx.storyAssets.resolveRef(scope, image.refKey)
```

`manifest(scope, { type, includeImages, maxTokens })` 按创建顺序列出资产、状态和图片，格式说明由 `ASSET_MANIFEST_FORMAT` 提供。按 UTF-8 字节数保守估算 token，默认预算 4096，计入换行和缩进。放不下的说明省略，放不下完整引用行的键和后续条目不进入正文和索引。`resolveRef` 仍可查找作用域内未列出的有效键。

## 资产变更事件

Host 提交写事务后发布 `hua/story-assets/changed`。订阅方根据 `StoryAssetsChange` 的 `kind` 和 `scope` 处理变更。`upsert` 表示按 `assetId` 重读资产（含变体和图片编辑），`delete` 表示按 `assetId` 移除资产，`scope` 表示画布 `canvasId` 的作用域发生变化，需刷新该作用域的资产列表。回滚与重复绑定同一图片且主图不变时不通知。

`hua/project/canvas-moved` 的监听器接收 `CanvasScopeMove`，其中 `canvasId` 标识画布，`from` 和 `to` 分别是移动前后的资产作用域。仅当作用域不同时，监听器才对新旧作用域各发一次 `scope` 刷新通知。当前不搬迁数据行。

## Desktop Remote

`@hua/story-assets/remote` 提供 `storyAssets` 命名空间，`StoryAssetsController` 使用与 Host 相同的服务。列表、详情、变体删除、图片编辑与删除沿用 Host 参数。`reservedRefs(scope)` 返回作用域内所有已保留引用键（含软删除墓碑），供客户端无冲突预览 `@ref`；`watch(signal)` 流式转发 Host 的 `hua/story-assets/changed` 通知，供客户端自动失效缓存。`upsert(scope, input)` 由 Host 指定 `{ author: 'person' }`，`addImage(variantId, input)` 的 `input` 包含 `mediaId` 和可选的 `caption`、`isPrimary`。为便于 JSON 传输，`manifest` 用裸键对象表示索引，`resolveRef` 未命中时返回 `null`。
