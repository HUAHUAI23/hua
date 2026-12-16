# Hua 桌面端端到端测试

在仓库根目录安装锁定的工作区依赖并完成桌面构建。以下示例使用 E7 槽位，其他工程师替换为自己的角色。

```sh
source hua/scripts/engineer-env.sh E7 >/dev/null && pnpm run build:artifacts
source hua/scripts/engineer-env.sh E7 >/dev/null && xvfb-run -a pnpm --filter @hua/e2e test
```

Linux 使用工作区的 Electron 二进制和已构建的主进程、Host、Web 产物。首次安装 Electron 时需要预先缓存对应版本的发行包。测试运行时不下载浏览器或创作运行时，也不使用真实模型密钥。截图写入 `hua/e2e/.results/`。

新用例使用 `*.electron.ts` 文件。用 `withApp(async ({ openCanvas, chat, waitForNode }) => { ... })` 启动独立应用。`openCanvas()` 从侧栏进入并新建画布，`chat(text)` 发送画布首条消息，`waitForNode(text)` 返回包含指定文字的可见节点。回调还可读取 `page`、临时目录 `home` 和图片请求数组 `requests`。退出时关闭应用与服务器并清理目录。

`configureByok(home)` 在启动前写入仅本次生效的 mock profile，使用随机测试密钥、临时工作区和两个回环监听端口。对话复用桌面开发服务器的 Anthropic Messages 流。图片夹具使用 B3 的 OpenAI Images 录制响应和已编译的 caller，向路由解析器注入测试凭据与本地传输。画布、任务表、媒体库和图片 HTTP 路由都使用应用实现。录制的成功响应是一张单像素 PNG，测试核对图片能解码、任务归属和媒体 ID。
