# @hua/ui-canvas

画布面板通过 canvas.snapshot 获取 Host Yjs 差量，通过 canvas.follow 接收按序更新并确认。序号不连续时重新请求差量。切换画布时取消订阅并销毁镜像。客户端通过 canvas.edit 新建文本或批量移动节点，身份由 Host 连接提供。

超过 100 个节点且缩放低于 45% 时显示全图概览，放大后可选择和拖动文本卡片。性能测量见 [浏览器基准](../../../benchmarks/canvas-render/README.md)。
