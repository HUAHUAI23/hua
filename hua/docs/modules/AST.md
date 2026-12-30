# 模块规格：AST 故事资产

- 负责人 E7-slot，评审人 E1-codex-6.2-sol
- M2 · B7a · AST-1a（#183，评审中）
- 依据 [B7 §5.1、§6](../engineering/B7-domain-chains.md)、[数据归属 §5.1](../09-data-placement.md)、[ADR-0012](../adr/0012-cloud-space-backup.md)

## 1. 职责与边界

故事资产保存角色、场景和道具的稳定身份。每个资产有默认状态和可选的分集状态，每张图片属于一个状态。画布的工作区决定资产作用域，媒体库保存原件，编译器负责根据剧本选择图片。

## 2. 包与角色

`@hua/story-assets` 声明 Host 服务 `ctx.storyAssets`，提供迁移插件、SQLite 服务与内存 fake。插件注册迁移、备份规则和图片、声音与视频的媒体引用所有者，并向 Host 提供持久化服务。测试可注入 `createFakeStoryAssets()`，也可用内存 SQLite 数据库测试真实服务。同一工作区内的画布共用故事资产。

## 3. 服务接口

`AssetScope` 是 `{ kind: 'canvas', id: CanvasId }` 或 `{ kind: 'project', id: ProjectId }`。即使 UUID 相同，两种作用域也相互独立。服务方法均为同步本地调用，无计费。读取返回快照。

| 方法 | 行为 |
|---|---|
| `list(scope, filter?)` | 返回该作用域的资产摘要，可按类型筛选。空作用域返回空数组。 |
| `get(id)` | 以全局资产 ID 取详情，包含变体与图片。 |
| `upsert(scope, input, origin)` | 显式 ID 只更新当前作用域内的同类型资产。省略 ID 时按类型和规范化名称匹配，未命中就新建并分配默认变体。记录最近一次写入的发起人。返回摘要。 |
| `delete(id)` | 软删除资产、变体和图片，并在同一事务移除图片、声音与视频媒体引用。 |
| `deleteVariant(id)` | 软删除非默认变体及图片。仍被其他有效变体继承时返回冲突。 |
| `addImage(variantId, mediaId, opts?)` | 首图自动成为该变体主图。显式设主图时替换原主图。同一变体重复绑定返回原图片，可提升为主图。同一资产下的其他变体不能占用这张图。 |
| `applyImageResults(variantId, taskId, request, outputs)` | 按提交时的用途和选择版本，在同一事务内关联去重后的输出。替换只提升首张，保留原图。附加图不占主图位。候选图只放在详情的 `candidates`，不进清单、封面、自动分镜选图或跨工作区副本。 |
| `setImageNode(variantId, nodeId, resultPolicy)` | 节点首次绑定后只能更新用途，不能改绑到其他造型。已提交任务不受影响。 |
| `updateImage(id, input)` | 更新图片说明或主图选择。主图变更会备份所有受影响行。 |
| `removeImage(id)` | 软删除图片绑定，并在同一事务解除媒体引用。 |
| `manifest(scope, opts?)` | 返回紧凑文本与按裸引用键索引的 `refs`，可按类型过滤或省略图片。按 UTF-8 字节保守估算 token，默认 4096，可通过 `maxTokens` 调整。 |
| `resolveRef(scope, ref)` | 接受裸键或带一个 `@` 的键，也接受当前名称。跨类型重名须加类型，如 `@旧港口（场景）`。编辑框按当前名称显示，存储仍用稳定键。返回资产、变体或图片的定位信息，未命中返回 `undefined`。传入图像选择参数时，按文本中的显式 `@var_` 引用、文本状态匹配、分集变体 ID、默认变体依次选择第一个有图的状态，并返回主图或第一张图片。 |

名称按 NFKC 规范化并去除首尾空白，匹配时忽略大小写。改名保留原有 ID 与引用键。描述和角色声音引用可用 `null` 清空。变体按资产内的 `stateKey` 合入，保留未列出的状态。默认状态为 `base`，新状态可继承该资产已有的变体，创建后继承关系固定。资产、变体和图片分别使用 `char_` / `scene_` / `prop_`、`var_`、`img_` 前缀，作用域内重名时分配新键。

`changeVoice(id, mediaId, action)` 仅对角色有效。`bind` 绑定可用的音频，首条自动成为主声音，重复绑定不写入。`primary` 将已有声音移到首位。`remove` 解除绑定，移除主声音后由下一条接替。`get` 的 `voices` 按主声音在前返回，摘要的 `voiceMediaId` 与首项一致。旧 `upsert` 字段替换主声音，传 `null` 清空全部。迁移版本 3 将其他声音存到 `other_voices_json`，旧行默认空数组。所有声音按角色 ID 和媒体 ID 分别计数，软删除时全部解除。

`changeVideo(id, { mediaId, action })` 适用于角色、场景和道具。`bind` 只接受就绪的 MP4 或 WebM 原件，同一资产重复绑定不写入。`remove` 解除绑定。新资产可用 `createOnly` 和 `videoMediaId` 在一次事务中绑定首段视频。摘要返回 `videoCount`，详情的 `videos` 按绑定顺序提供媒体 ID、时长（毫秒）、MIME、字节数和 `poster` 封面类型。视频用于预览与会话引用，编译清单和生成槽位不读取这些片段。

版本 4 为 `story_assets` 增加 `videos_json`，已有资产默认为空数组。`story_asset_video` 按资产 ID 持有原件，软删除时释放引用。备份沿用媒体库按哈希去重的原件和实际 `media_objects.bytes`。封面按原件派生，不另传副本。云端剩余容量和拒收通知由 CLD-SPACE 提供，当前只写本地备份队列。

## 4. 数据

底座 Workspace 用规范目录登记，注册 ID 在移除后会失效。Host 以该目录查本地 `canvas_workspaces`，初次分配 UUIDv7 `projectId`，后续沿用。工作区改显示名只更新标题。移除登记或目录暂时不存在时保留映射和全部内容。用户重新添加同一目录后恢复原归属。工作区目录内不写创作库文件。

首次解析工作区时按旧画布主会话的登记归属迁移，没有登记则用默认工作区。保留资产、变体、图片和文档 ID。有效同类重名加数字后缀，键冲突时仅重分配冲突键，同事务替换该画布文本和提示词、文档版本内的对应引用及待绑定图片的状态键。画布更新采用 Yjs 增量，保留连线。以画布非空 `project_id` 标记已完成，失败整体回滚。提取、编译、引用和助手操作均使用当前工作区的 project 作用域。`list_canvases` 传 `all: true` 可查全部画布的摘要，操作其他工作区的画布须切换会话。

跨工作区使用须明确复制。`copy(id, scope, { name }, origin)` 在一个事务内新建资产，复制全部有效状态及继承关系、图片说明与主图、声音和预览视频，并为副本登记自己的媒体引用。两边没有关联，修改或删除其中一份不影响另一份。目标工作区已有同类型同名资产时返回 `HUA_ASSET_CONFLICT`，不合并，可传新名称。生成记录不复制。

`hua.db` 模块 `story_assets` 的第 1 版迁移创建三张 STRICT 表，第 2 版增加资产、变体和图片引用键格式触发器。每表共用 UUIDv7 文本主键 `id`、`scope_kind`、`scope_id`、`ref_key`，在作用域内唯一索引引用键。变体与图片通过复合外键约束所属资产及作用域。表内保留墓碑，旧引用键不再分配。

| 表 | 业务数据与约束 | 备份实体 |
|---|---|---|
| `story_assets` | 类型、名称、规范化名称、描述、主声音媒体 ID、其他声音 ID 数组、视频片段 JSON、发起人 JSON。有效资产按作用域、类型和规范化名称唯一。 | `story_asset` |
| `story_asset_variants` | 资产 ID、状态键、标题、继承来源、主图选择版本。有效状态键在资产内唯一，默认状态由 `base` 标识。 | `story_asset_variant` |
| `story_asset_images` | 资产 ID、变体 ID、媒体 ID、图片说明、主图标记、候选原因、生成任务 ID、描述和画面风格摘要。同一媒体只保留一个正式绑定，可另有一个候选，放弃候选不会删除原图。每个变体最多一张有效主图。 | `story_asset_image` |

三表只能在 `huaDb.transaction` 内调用 `session.writeSyncable` 写入。数据库管理 `created_at`、`updated_at`、`deleted_at`（Unix 毫秒）、`rev` 和 `origin_device_id`，同事务写入 `cloud_outbox`。删除传 `{ id, deleted: true }`。实体只存媒体 ID。图片、声音和视频原件的持久引用通过 `mediaStore.ref` / `unref` 在同一事务内维护。

本机的 `story_asset_image_nodes` 按节点记录造型和用途。打开节点先找明确指定造型的节点，再找已绑定节点。只在节点未指定造型且没有其他绑定时，才可按已有输出建立绑定。主图变更、移除或重新选回都会推进造型的选择版本。提交后版本有变，替换结果全部转为候选并注明主图已变。本机的 `story_asset_image_results` 按任务 ID 记录首张结果绑定 ID，和任务请求的关联标记、全部图片变更一起提交。即使所有输出都命中已有媒体，移除后重放也不会恢复。采用与原图相同的候选时保留原图引用。

## 5. 事件、工具与界面

写事务提交后发布 `hua/story-assets/changed`，变体与图片编辑按所属资产通知。Desktop 通过 `StoryAssetsController` 调用同一 Host 服务，写入来源由 Host 指定为用户。清单供后续工具和编译器消费，清单正文只呈现短引用和用户填写的内容。

`generate_asset_images` 的 `operation` 指定首次生成、修改或重做。`resultPolicy` 为 `primary`（默认）、`additional` 或 `candidate`。修改和重做默认替换，普通批量补图显式传入 `primary` 也跳过已有图。修改以当前造型主图为必填参考图，报价、审批预览和节点派发共用该图。缺图或模型无法使用参考图时停止，批准前换图需要重新确认。资产面板和 `prepare_asset_node` 可指定画布节点的用途。助手在批准后派发前记录快照，画布运行在任务首次排队时记录。资产 Host 监听任务结算并在重启时按本机 `asset_image_requests` 的任务 ID 或原始调用核对，恢复过程不重新派发。用 `asset_read` 查看候选及原因，`adopt_asset_image` 采用为主图，`remove_asset_image` 放弃。

读取生成图时分别比较资产描述与造型标题、画面风格正负提示词，按差异返回 `outdatedReasons`。可能过期的图仍可引用，提示不改变主图，用户上传的图片不参与比较。Host 保存画面风格后通知同作用域有生成图的资产刷新详情，恢复原风格时清除相应提示。

## 6. 失败与恢复

| 错误码 | 调用方处理 |
|---|---|
| `HUA_ASSET_NOT_FOUND`、`HUA_ASSET_VARIANT_NOT_FOUND` | 刷新当前作用域的资产或变体，检查写入目标。 |
| `HUA_ASSET_INVALID_INPUT` | 修正空名称、无效状态、继承关系或非角色的声音引用。 |
| `HUA_ASSET_CONFLICT` | 检查改名冲突、类型变更或已在其他变体使用的媒体。 |
| `HUA_ASSET_MEDIA_INVALID`、`HUA_ASSET_STORAGE_FAILED` | 真实服务校验媒体或持久化失败时，重新选取媒体或检查本地存储。 |

写入失败时保持原状态，数据库回滚业务行、媒体引用和待备份记录。重启按迁移版本恢复注册。引用键在软删除后仍保留，不能分配给新的实体。fake 生命周期仅限当前实例，不访问文件和媒体库。

## 7. 性能与测试

列表只取摘要，按作用域和类型索引查找，引用解析按作用域与引用键查找。共享契约覆盖两种作用域、重复写入、引用稳定性、主图、继承、增删改查和错误。真实 SQLite 测试覆盖迁移重开、卸载、约束、版本递增、墓碑、媒体引用和事务回滚。

## 8. 交付

AST-1a（#183）交付服务定义、迁移与 fake。AST-1b（#184）接入 SQLite CRUD、媒体引用和图片选择；AST-1c（#185）提供预算受限的清单、作用域事件和 `storyAssets` Remote。
