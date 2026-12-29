# WEB-6 浏览器版云端账号

在仓库根目录运行[浏览器用例](../tests/web.browser.ts)。本机需有浏览器版构建产物、Playwright Chromium、受管 FFmpeg、Bun 和 cloud/api 的依赖。

```sh
source hua/scripts/engineer-env.sh E3 >/dev/null && HUA_FFMPEG_ROOT="$HOME/.cache/hua-e2e-ffmpeg" HUA_WEB_CLOUD_E2E=1 pnpm --filter @hua/e2e test --config playwright.web.config.ts -g '短码'
```

用例启动独立的 hua-web 实例和[回环地址上的认证服务](../../../cloud/api/test/web-device-server.ts)。浏览器设置实例密码，在账号页复制短码，核对剪贴板后打开云端验证页。确认页逐行核对账号、设备和申请时间，浏览器时区设为上海。授权后切换到云端助手模型，再用同一数据目录重启 Host。重新输入实例密码即可恢复云端账号，发送消息并检查流式回复，最后退出云端账号。

认证、令牌轮换与会话校验使用 cloud/api 的实现。测试账号和会话只存在于本机测试服务，会员、额度、签名目录和模型回复由本地服务提供。测试不发送短信，不产生真实费用。截图里的短码仅对本次测试实例有效。

| 1440 × 900 完整应用窗口 | 亮色 | 暗色 |
| --- | --- | --- |
| 等待授权 | [打开截图](device-login-light.png) | [打开截图](device-login-dark.png) |
| 云端输入短码 | [打开截图](cloud-code-light.png) | [打开截图](cloud-code-dark.png) |
| 登录云端账号 | [打开截图](cloud-login-light.png) | [打开截图](cloud-login-dark.png) |
| 确认设备和申请时间 | [打开截图](cloud-confirm-light.png) | [打开截图](cloud-confirm-dark.png) |
| 云端授权结果 | [打开截图](cloud-result-light.png) | [打开截图](cloud-result-dark.png) |
| 会员与额度 | [打开截图](cloud-account-light.png) | [打开截图](cloud-account-dark.png) |
