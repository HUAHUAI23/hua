# @hua/story-assets

Host 通过 `ctx.storyAssets` 管理角色、场景、道具及其变体与图片。独立画布传入 `{ kind: 'canvas', id }`，同一项目内的画布共用 `{ kind: 'project', id }`。引用键只在所属作用域内解析。

接口、持久化和失败处理见 [AST 模块规格](../../../docs/modules/AST.md)。
