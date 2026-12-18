# @hua/ui-layout

Hua 侧栏的画布入口打开首页。打开未绑定画布时，草稿只保存在当前面板，发送时 Host 先绑定候选会话 ID，再打开或创建最终绑定的会话。Client 用该会话的 `session.prompt` 排队提交文本，失败保留草稿。面板通过局部 SessionProvider 复用公开的 Conversation，离开时释放引用，切回对话恢复原有全局会话。

启动时若没有已选中的主面板，Client 默认打开画布首页；已有面板选择保持不变。

拖动分隔条或用左右方向键调宽。对话可收起、浮动或全屏，画布也可全屏，按 Escape 返回并排布局。宽度和显示模式按画布写入 hua.db 的 `canvas_view_state`，不改变画布更新时间和撤销历史。画布内容区域由 UI-CANVAS-1 接入。

布局收到 `hua/canvas/navigate` 后打开画布面板，向 `hua.canvas.surface` 传递已验证的画布与节点 ID。面板未挂载时保留最近一次请求。

布局通过 `hua/canvas/locate-conversation`（bail 事件）响应画布角标的来源定位请求：必要时展开对话区、分页加载历史消息并逐层展开折叠容器，将来源消息滚动到可视区并短暂高亮。

布局通过 `hua/canvas/reference-nodes`（bail 事件）响应画布节点的「@ 给 Agent」引用插入请求：侧栏收起时自动展开；未绑定主会话的画布先在首条草稿输入框中保留原文并追加节点引用、聚焦输入框，待首次发送时再创建主会话；已绑定主会话的画布通过 `conversation.input.for(binding.ctx).addReferences(...)` 插入引用并聚焦。
