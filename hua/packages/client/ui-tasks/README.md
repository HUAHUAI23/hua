# @hua/ui-tasks

底部任务条与任务队列抽屉插件（Host Remote 服务 + Client `shell.bottom` 插件）。

- **Host（`src/index.ts`）**：`TaskQueueRemote`（namespace `taskQueue`）桥接 `ctx.genTasks` 与 `ctx.mediaStore`，提供 `list`、`cancel`、`retry` 以及实时流 `watch`（订阅 `hua/task/updated` 与 `hua/task/settled`），仅投影安全摘要，不暴露密钥、连接 ID 或提交回执令牌。
- **Client（`src/client/index.ts`）**：注册到 `shell.bottom` 槽位，汇总运行中与排队中任务数，支持展开任务队列抽屉查看模型、状态、创建时间、进度、错误摘要与结果媒体，执行取消、重试（`unknown` 状态需用户显式确认）、定位到画布节点（`hua/canvas/navigate`）以及完成通知提示。队列、完成提示和系统通知使用模型注册的展示名。模型已卸载或只有内部编号时显示「生成模型」。底栏和运行中标签使用主题中性色，完成通知的定位和忽略操作使用共享按钮。

厂商插件停用后，队列按提交阶段显示[暂停说明](../ui-kit/README.md)。已受理任务的「停止跟踪」只结束本地轮询，操作前后都提醒厂商仍可能计费。

云端任务使用 Host 返回的阶段和暂停原因，不展示原始错误详情。取回失败只允许重试下载，结果过期时引导用户检查本地媒体库。
