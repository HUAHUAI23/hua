# @hua/story-assets

Host 通过 `ctx.storyAssets` 管理角色、场景、道具及其变体与图片。独立画布传入 `{ kind: 'canvas', id }`，同一项目内的画布共用 `{ kind: 'project', id }`。引用键只在所属作用域内解析。

接口、持久化和失败处理见 [AST 模块规格](../../../docs/modules/AST.md)。

Host 加载插件时，`ctx.huaDb` 执行 `story_assets` 迁移并注册三张备份表。写入和软删除均通过事务内的 `session.writeSyncable` 完成。卸载只释放注册，保留持久化数据。此入口尚未挂载生产服务。

## 契约测试

测试通过 `ctx.provide('storyAssets', createFakeStoryAssets())` 注入独立内存实例。fake 接受已分配的媒体 ID，不读取媒体文件。后续真实服务可复用 `tests/contract.ts`，夹具提供有效的作用域和媒体。

```ts
const scope = { kind: 'canvas', id: newCanvasId() } as const
const asset = ctx.storyAssets.upsert(scope, { type: 'character', name: 'Li' }, { author: 'person' })
const image = ctx.storyAssets.addImage(asset.defaultVariantId, newMediaObjectId())
const target = ctx.storyAssets.resolveRef(scope, image.refKey)
```
