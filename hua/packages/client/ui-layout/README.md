# @hua/ui-layout

画布首页通过 Hua profile 的 main 面板打开。画布列表、创建和首次消息会话绑定使用 canvas Remote。打开未绑定画布时只保留本地草稿，发送时由 Host 确认唯一绑定，Client 持有对应的会话引用，通过会话作用域内的 Conversation 发送消息。退出画布后释放引用。

画布内容区域由 UI-CANVAS-1 接入。当前面板支持收起对话、拖动分隔条、用左右方向键调宽和全屏对话，按 Escape 返回并排布局。
