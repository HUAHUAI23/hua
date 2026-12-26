# @hua/skills

在 `hua-general` 中注册四份制片指南。普通问答不加载正文。目录提供名称和适用条件，模型按阶段调用 `skill({ name })` 时才加载对应正文。指南不接受用户斜杠命令，不能通过消息正文绕过工具限制。

[剧本指南](director-brief/SKILL.md)、[风格与资产指南](director-look/SKILL.md)、[分镜与计划指南](director-board/SKILL.md)和[生成、审阅与成片指南](director-finish/SKILL.md)的正文直接从包内 Markdown 读取。修改时保持文件头与 `src/index.ts` 目录一致，递增 `markdownGuide` 的版本号。

版本同时保存在指南元数据和工具返回的正文中。历史请求从 Session 已记录的 `skill-catalog` 和 `tool/result` 重建，不重新加载当前指南。卸载插件会释放注册，已记录的结果仍可回放。
