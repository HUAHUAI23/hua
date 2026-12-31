# @hua/skills

在 `hua-general` 中注册四份制片指南、一份插件制作指南和一份模型接入指南。普通问答不加载正文。目录提供名称和适用条件，模型按阶段调用 `skill({ name })` 时才加载对应正文。指南不接受用户斜杠命令，不能通过消息正文绕过工具限制。

[剧本指南](director-brief/SKILL.md)、[风格与资产指南](director-look/SKILL.md)、[分镜与计划指南](director-board/SKILL.md)和[生成、审阅与成片指南](director-finish/SKILL.md)的正文直接从包内 Markdown 读取。[插件指南](hua-plugin/SKILL.md)列出插件可调用的 Hua 工具和花费规则，加载时附上 [`hua-plugin/example`](hua-plugin/example/index.js) 的全部文件。[模型接入指南](model-plugin/SKILL.md)优先复用官方协议，说明如何按接口文档编写独立插件、运行模拟测试、征得同意后安装并请用户回到生成服务表单填写密钥，加载时附上[模板](model-plugin/template/index.js)的全部文件。模板含一个同步图片模型、一个轮询视频模型和可独立安装的[素材备案适配器](model-plugin/template/review.js)，不依赖其他包。端到端用例从同一目录取示例和模板。修改时保持文件头与 `src/index.ts` 目录一致，递增 `markdownGuide` 的版本号。

版本同时保存在指南元数据和工具返回的正文中。历史请求从 Session 已记录的 `skill-catalog` 和 `tool/result` 重建，不重新加载当前指南。卸载插件会释放注册，已记录的结果仍可回放。

`model-plugin` 指南覆盖新模型、已有模型的新渠道、认证、双语配置声明和素材备案。
