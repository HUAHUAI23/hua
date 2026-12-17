# Hua 桌面端端到端测试

在仓库根目录安装锁定的工作区依赖并完成桌面构建。以下示例使用 E2 槽位，其他工程师替换为自己的角色。

```sh
source hua/scripts/engineer-env.sh E2 >/dev/null && pnpm run build:artifacts
source hua/scripts/engineer-env.sh E2 >/dev/null && xvfb-run -a pnpm --filter @hua/e2e test
```

只运行「画一只猫」M1 演示脚本：

```sh
source hua/scripts/engineer-env.sh E2 >/dev/null && xvfb-run -a pnpm --filter @hua/e2e test draw-a-cat.electron.ts
```

CI 接入：全部 `@hua/e2e` 端到端用例（含「画一只猫」M1 演示脚本）已接入 `.github/workflows/hua-full-checks.yml`（随 `main` 推送及每日夜间定时任务执行，不阻塞 PR 快速 `hua-pr-checks` 流水线）；失败时会自动上传 `hua/e2e/.results` 截图与日志产物。

Linux 使用工作区的 Electron 二进制和已构建的主进程、Host、Web 产物。首次安装 Electron 时需要预先缓存对应版本的发行包。测试运行时不下载浏览器或创作运行时，也不使用真实模型密钥。截图写入 `hua/e2e/.results/`。

新用例使用 `*.electron.ts` 文件。用 `withApp(async ({ openCanvas, reopenCanvas, chat, waitForNode, restart }) => { ... })` 启动独立应用。`openCanvas()` 从侧栏进入并新建画布，`reopenCanvas()` 重启后从画布列表重新打开已有画布，`chat(text)` 发送画布首条消息，`waitForNode(text)` 返回包含指定文字的可见节点，`restart()` 关闭当前 Electron 实例并用同一 `home` 与本地回环 mock 服务重新启动应用。回调还可读取 `page`、临时目录 `home` 和图片请求数组 `requests`。退出时关闭应用与服务器并清理目录。

`configureByok(home)` 在启动前写入仅本次生效的 mock profile，使用随机测试密钥、单次运行固定的测试连接 ID、临时工作区和两个回环监听端口。对话复用桌面开发服务器的 Anthropic Messages 流。图片夹具使用 B3 的 OpenAI Images 录制响应和已编译的 caller，向路由解析器注入测试凭据与本地传输，并通过 `x-hua-submission-token` 与回执查询端点支持重启对账。画布、任务表、媒体库和图片 HTTP 路由都使用应用实现。录制的成功响应是一张单像素 PNG，测试核对图片能解码、任务归属、投递状态和媒体 ID。
