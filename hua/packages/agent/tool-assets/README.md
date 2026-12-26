# @hua/tool-assets

Host 工具通过 `@hua/agent-kit` 注册 `asset_list`、`asset_read`、`asset_upsert` 和 `asset_attach_image`，并直接调用 `ctx.storyAssets`。工具从 Agent Session 解析绑定画布，将项目画布映射到项目资产作用域，独立画布使用画布作用域。

读取工具是 `read` / `instant`，写入工具是 `draft` / `instant`。写入来源由 Host 根据 Session 与工具调用生成。参数、资产引用和图片引用错误返回稳定错误码及可执行的修正建议。写操作返回 `hua.asset.changed.v1` 元数据，结果正文只包含引用和简短摘要。

## Model Experience

调用 `asset_list` 查找当前画布或项目中的引用，再用 `asset_read` 查看描述、状态引用、图片引用、媒体 ID、主图标记和图片说明。传入状态引用只列该状态的图片，传入图片引用只列该图片及所属状态。创建或更新角色、场景、道具时只使用用户提供或确认的信息。`asset_upsert` 只接受资产引用，省略引用时按类型和名称匹配。显式空串不会触发按名称写入。挂图只接受资产或状态引用，资产引用指向默认状态。添加图片前先通过 `media_view` 检查已经导入的图片，再用 `asset_attach_image` 将媒体 ID 绑定到资产或状态。

挂图前工具通过 `ctx.mediaStore.get` 检查媒体可用性和图片类型。媒体缺失、不可用或类型不符时返回 `HUA_ASSET_MEDIA_INVALID`，保留原有绑定和主图。请重新选择或导入图片。

工具不生成图片、不访问文件路径，也不删除资产。未绑定画布、引用过期或服务错误时，按工具给出的错误码刷新信息或请用户打开正确的画布，不要猜测引用或重复未知结果的写操作。

助手在清单、详情和回执正文中使用 `@名称`。写操作的卡片元数据保留原键，便于改名后定位。
