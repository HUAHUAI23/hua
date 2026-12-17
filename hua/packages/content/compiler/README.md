# @hua/compiler

`parseShotText` 是纯函数，按分镜文本顺序返回镜号、镜头 ID、时长、视频正文、首帧提示词和前驱引用，并报告重复镜号或 ID、无效时长和接续错误。解析过程不生成计划图，也不调用服务。

镜头标题、时长和接续写法沿用 mina 分镜协议。首帧提示词优先取 `--- keyframe ---` 节正文。该节缺失或仅含空白时，才使用 `keyframe:`、`first_frame:`、`首帧:` 或 `关键帧:` 头部值。

接续目标必须出现在当前镜头之前，以文本顺序为准。空值或无法识别的 ID 返回 `invalid_predecessor` 并在 `value` 中保留输入值。能解析的 ID 保留在 `predecessor` 中，目标不存在时报告 `missing_predecessor`，引用后镜时报告 `forward_predecessor`。环内各镜只报告 `predecessor_cycle` 这一项接续错误，包括自环。

`parseShotEnvelope` 读取单镜生成稿，支持 Markdown 代码块、时长、画幅和生成模式。生成稿中的 `keyframe:` 只说明起幅意图，首帧提示词取自独立的首帧节。没有视频或首帧正文时返回 `missing_body`。指定 `requirePlan` 且无法识别模式时返回 `missing_plan`。源分镜时长与模型能力由后续阶段处理。

`resolveShotReferences` 接收解析后的生成稿、镜头 ID、同一分镜中排在当前镜之前的 ID 集合和 Host 提供的只读快照。Host 按当前作用域提供键唯一的资产、声音和上传清单，按当前段落筛选分集绑定。声音和上传必须在各自的清单中明确授权。未知键或未授权键保留在 `blockedRefs` 中，未列出的上传无法推断类别，按图片报告。缺失前驱写入错误级 `issues`。分镜整体的重复镜号、顺序和环仍由 `parseShotText` 检查。

视频与首帧分别按共享语法提取引用。显式图片直接按键绑定。角色、场景和道具依次查找本段显式变体、正文状态、本镜或通用分集绑定、默认变体，优先取主图。正文状态匹配忽略引用键和完整的 `@prev`、`@keyframe` 标记。已绑定的标记保留在渲染正文中。普通资产无图时告警，直接指定无图变体时阻塞。`sourceShotBody` 用于对照显式状态是否被替换。

`occurrences` 保留清理孤立标记后正文中每个稳定引用的 UTF-16 位置。`bindings` 先列前镜视频尾帧和本镜首帧，再按键首次出现顺序列媒体。不同键即便指向同一媒体也分别保留，供后续槽位分配和渲染使用。

`packShotSlots(references, model, settings)` 分别分配视频和首帧图片的输入。Host 在 `ShotCapabilities` 中提供当前模型与分辨率下各模式可用的正秒数列表、默认时长、有效参考图音视频上限和首帧生图的输入图上限。上限取 GEN 总输入限制与对应参考限制的较小值，不支持时传 0。模式缺省或列表为空表示不可用。确认的分镜时长优先于草稿，包括明确指定默认时长。选取最近的可用秒数，距离相同时取较短值。

未指定模式时，有素材用参考模式，无素材用文生视频。参考图不可用且支持首帧时可退至首帧，多余素材仍阻塞。仅显式首尾帧模式把第二张图用于尾帧。报告用 `before`、`after` 记录模式、时长调整和同媒体别名合并。槽位按图、视频、音频分组，各组按首次出现编号。媒体绑定保留全部清单键，前镜尾帧和本镜首帧保留来源供建边。阻塞镜头仍可预览，调用方用 `isPlanItemBlocked` 判断是否禁止插入。

`renderShotPrompts(references, model, settings, locale)` 先调用 `packShotSlots`，最后按解析时的原文位置替换引用。返回的 `video` 与可选 `keyframe` 各自包含提示词 `prompt`、按首次绑定顺序排列的槽位与编号对照 `promptMentions`、输入 `mediaSlots` 和清单绑定 `bindings`。中文用图、视频和音频，英文用 image、video 和 audio。接续或首帧未在正文标出时，提示词开头补充对应帧的用途。未分配的引用不生成编号，原因保留在 `report`，写作和修复继续使用原稿。
