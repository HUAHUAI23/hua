# @hua/ui-media

Hua 的客户端媒体查看器插件，挂载到 Harness 的 `shell.overlay` 插槽。

## 能力

- **图片查看器（`ImageViewer`）**：点击缩略图后按需通过同源路由 `/hua/media/:id` 加载原图；支持按原始像素计算缩放比例，默认适应窗口且不放大小图，支持围绕指针滚轮缩放、适应窗口、100% 原尺寸、指针拖拽平移、元信息栏（分辨率、MIME、大小、缩放比例）以及加载中与失败重试状态；画布图片传入 `onCrop` 时在底部工具栏提供「裁切」入口，点击后先关闭全屏查看器再打开单层裁切弹窗。原图无法加载时提示检查文件位置，恢复文件后可以原地重试。
- **Range 视频播放器（`VideoPlayer`）**：播放区域无外框，画面等比适应可用区域。基于原生 `<video>` 接入同源 `/hua/media/:id` Range 流；提供播放/暂停、可拖动进度条、时间显示、静音切换与音量调节、加载缓冲态与出错重试。
- **画布与卡片入口（`MediaThumbnail` / `hua/media/open` / `hua/media/close`）**：缩略图默认加载 `/hua/media/:id?v=thumb&rev=1`，点击后通过 `ctx.emit('hua/media/open', request)` 或 `ctx.huaMedia.open(request)` 打开全局查看器；需要程序化关闭查看器时，可调用 `ctx.emit('hua/media/close')` 或 `ctx.huaMedia.close()`；查看器也支持 `Esc` 关闭与 `ArrowLeft` / `ArrowRight` 切换。
- **主题与多语言**：样式使用 CSS Modules 并完全映射到 `--dsw-alias-*` 语义 token，无硬编码颜色字面量；所有文案走 `en` / `zh` 字典。

图片查看器在画布传入相应操作时显示标注按钮，原图加载完成后可用，先关闭查看器再打开编辑窗口。
