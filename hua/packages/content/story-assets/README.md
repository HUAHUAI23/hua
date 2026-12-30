# @hua/story-assets

Host 通过 `ctx.storyAssets` 管理角色、场景、道具及其变体与图片。独立画布传入 `{ kind: 'canvas', id }`，同一项目内的画布共用 `{ kind: 'project', id }`。引用键只在所属作用域内解析。名称互为前缀时，编辑器用「」标出短名称的范围。例如，已有的旧港引用显示为 @「旧港」口岸，直接输入 @旧港口 则引用旧港口。

列表的 `variantRefs` 包含各造型的名称与引用键。提示词通过 `assetNames` 在显示名和存储键之间转换，例如 `@林岚 · 雨衣`。造型同名时按创建顺序附加序号。

接口、持久化和失败处理见 [AST 模块规格](../../../docs/modules/AST.md)。

Host 加载插件时，`ctx.huaDb` 执行 `story_assets` 迁移并注册三张备份表，`ctx.mediaStore` 注册图片和声音引用所有者。插件提供 SQLite 持久化的 `ctx.storyAssets`。新增、更新和软删除使用事务内的 `session.writeSyncable`，图片及声音引用通过同一事务的 `mediaStore.ref` / `unref` 维护。软删除保留行和已分配引用键。

`upsert` 按 ID 或作用域、类型与规范化名称创建或更新资产，并合并变体；传入 `createOnly: true` 时仅允许新建，若同作用域已存在同类型同名资产则返回 `HUA_ASSET_CONFLICT`。`delete` 软删除资产及其变体和图片。`deleteVariant` 软删除非默认变体及图片，仍被其他变体继承时返回冲突。`addImage` 添加绑定。Host 直接上传图片时传入第四个参数 `upload`，同一图片已绑定时在事务中将引用角色从 `original` 更新为 `upload`。`updateImage` 更新说明或主图，`removeImage` 软删除绑定。`get` 返回包含有效变体与图片的快照。`resolveRef(scope, assetRef, options)` 按文本中的显式 `@var_` 引用、文本状态匹配、分集变体 ID、默认变体的顺序，返回首个有图片的状态的主图或第一张图片。

`copy(id, scope, { name }, origin)` 把资产连同状态、图片、声音和预览视频复制到另一作用域，副本有自己的 ID 和媒体引用。重名时返回 `HUA_ASSET_CONFLICT`，不合并。

角色的 `changeVoice(id, mediaId, action)` 支持 `bind`、`primary`、`remove`。`get(id).voices` 返回主声音在前的音频 ID，旧字段 `voiceMediaId` 仍返回主声音。其他声音随资产行备份。

角色、场景和道具可用 `changeVideo(id, { mediaId, action })` 绑定（`bind`）或移除（`remove`）预览视频。`get(id).videos` 提供时长、MIME、实际字节数和封面类型。视频随资产备份，软删除同时释放媒体引用，不加入生成清单。

资产图首项登记后，`acceptedBatch` 按会话和调用 ID 识别整批重放。新调用通过 `priorImage` 核对该造型尚未关联的任务，避免重复生成。

## 契约测试

契约测试使用 `createFakeStoryAssets()` 注入独立内存实例。fake 接受已分配的媒体 ID，不读取媒体文件。共享契约由 fake 与 SQLite 服务共同运行。

```ts
const scope = { kind: 'canvas', id: newCanvasId() } as const
const asset = ctx.storyAssets.upsert(scope, { type: 'character', name: 'Li' }, { author: 'person' })
const image = ctx.storyAssets.addImage(asset.defaultVariantId, newMediaObjectId())
const target = ctx.storyAssets.resolveRef(scope, image.refKey)
```

`manifest(scope, { type, includeImages, maxTokens })` 按创建顺序列出资产、状态和图片，格式说明由 `ASSET_MANIFEST_FORMAT` 提供。按 UTF-8 字节数保守估算 token，默认预算 4096，计入换行和缩进。放不下的说明省略，放不下完整引用行的键和后续条目不进入正文和索引。`resolveRef` 仍可查找作用域内未列出的有效键。

`pendingImages` 按造型查询尚未绑定的任务，供参考图核对和生图去重共用。排队、生成中、提交结果未知、待绑定和只需重试下载的任务都保留任务 ID。已取消或普通失败的任务不阻止补图。

## 资产变更事件

Host 提交写事务后发布 `hua/story-assets/changed`。订阅方根据 `StoryAssetsChange` 的 `kind` 和 `scope` 处理变更。`upsert` 表示按 `assetId` 重读资产（含变体和图片编辑），`delete` 表示按 `assetId` 移除资产。画面风格改变时，含生成图的同作用域资产也会收到刷新通知。回滚与重复绑定同一图片且主图不变时不通知。

## Desktop Remote

`@hua/story-assets/remote` 提供 `storyAssets` 命名空间，`StoryAssetsController` 使用与 Host 相同的服务。列表、详情、变体删除、图片编辑与删除沿用 Host 参数。`reservedRefs(scope)` 返回作用域内所有已保留引用键（含软删除墓碑），供客户端无冲突预览 `@ref`；`watch(signal)` 流式转发 Host 的 `hua/story-assets/changed` 通知，供客户端自动失效缓存。`upsert(scope, input)` 由 Host 指定 `{ author: 'person' }`，`addImage(variantId, input)` 的 `input` 包含 `mediaId` 和可选的 `caption`、`isPrimary`。为便于 JSON 传输，`manifest` 用裸键对象表示索引，`resolveRef` 未命中时返回 `null`。

`storyAssets.get` 的远程结果根据媒体编辑记录为标注图片返回 `annotated: true`，删除来源节点后仍可识别。

提示词和素材列表以 `@名称` 显示资产，跨类型重名时附加类型，如 `@旧港口（场景）`。用 `assetNames` 在编辑时转换，持久化保留稳定键。

`AssetActions` 供资产面板和助手共用。保存造型时读取最新资产信息。准备参考图节点时优先匹配目标造型 ID，再查找已绑定节点。按图片匹配时只认领没有指定造型且没有绑定的节点。提示词和输入槽中的引用只算使用。没有匹配时由画布按已有节点的实际尺寸在右侧留出间隔。调用方提供写入来源，复用时不写画布。

生成图与任务回执通过 `applyImageResults` 在同一事务中提交。候选与原图相同时可单独放弃，采用时保留原图引用。详情的 `candidates` 独立于可供自动选图的 `images`。通过 `updateImage` 设为主图即采用，通过 `removeImage` 放弃。主图保护、可能过期的判定与任务恢复见 [AST 模块规格](../../../docs/modules/AST.md)。
