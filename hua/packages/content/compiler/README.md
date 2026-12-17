# @hua/compiler

`parseShotText` 是纯函数，按分镜文本顺序返回镜号、镜头 ID、时长、视频正文、首帧提示词和前驱引用，并报告重复镜号或 ID、无效时长和接续错误。解析过程不生成计划图，也不调用服务。

镜头标题、时长和接续写法沿用 mina 分镜协议。首帧提示词优先取 `--- keyframe ---` 节正文。该节缺失或仅含空白时，才使用 `keyframe:`、`first_frame:`、`首帧:` 或 `关键帧:` 头部值。

接续目标必须出现在当前镜头之前，以文本顺序为准。空值或无法识别的 ID 返回 `invalid_predecessor` 并在 `value` 中保留输入值。能解析的 ID 保留在 `predecessor` 中，目标不存在时报告 `missing_predecessor`，引用后镜时报告 `forward_predecessor`。环内各镜只报告 `predecessor_cycle` 这一项接续错误，包括自环。

`parseShotEnvelope` 读取单镜生成稿，支持 Markdown 代码块、时长、画幅和生成模式。生成稿中的 `keyframe:` 只说明起幅意图，首帧提示词取自独立的首帧节。没有视频或首帧正文时返回 `missing_body`。指定 `requirePlan` 且无法识别模式时返回 `missing_plan`。源分镜时长与模型能力由后续阶段处理。
