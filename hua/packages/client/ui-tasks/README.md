# @hua/ui-tasks

生成任务的侧栏入口、任务列表和完成提示（Host Remote 服务 + Client 插件）。界面规则见[界面升级](../../../docs/design/ui-refresh.md)。

- **Host（`src/index.ts`）**：`TaskQueueRemote`（namespace `taskQueue`）桥接 `ctx.genTasks`、`ctx.canvas` 与 `ctx.mediaStore`，提供 `list`、`cancel`、`retry` 和实时流 `watch`。只投影安全摘要，不含密钥、连接 ID 或提交回执令牌。名称取节点当前标题，画布或节点已删除时 `canvasTitle` 为空。费用区分厂商回执的实际金额和提交前的估算，失败或取消的任务不显示估算。`list` 按 `next` 逐页读取历史，第一页总是带上全部未结束和待确认的任务。
- **Client（`src/client`）**：`TaskStore` 在插件存续期间保持一份任务状态，断线重连后重新订阅，并补报断线期间结束的任务。入口注册到 `sidebar.footer.status` 和 `sidebar.leading.status`，后者用于侧栏收起时。提示和重试确认注册到 `shell.overlay`。

入口在有进行中、已暂停、待确认、取回失败或未查看的失败任务时显示。打开列表、关闭或点击失败提示都算已查看，记录在本机 `localStorage`。待确认和取回失败的任务处理完之前一直保留。

窗口可见时，插件通过 `hua/workspace/is-viewing` 询问用户是否正看着该节点或发起任务的对话，看得到就不提示。窗口隐藏时发系统通知，提示等用户回来后再计时。

助手的生成任务同时登记为 `hua-generation` 类后台任务，供助手等待结果。本插件在 `jobs/kind-hidden` 隐藏这一类，对话的「后台任务」不重复计数。

厂商插件停用后，列表按提交阶段显示[暂停说明](../ui-kit/README.md)。已受理任务的「停止跟踪」只结束本地轮询，操作前后都提醒厂商仍可能计费。`unknown` 任务须用户确认后才重试。

云端任务使用 Host 返回的阶段和暂停原因，不展示原始错误详情。取回失败只允许重试下载，结果过期时引导用户检查本地媒体库。
