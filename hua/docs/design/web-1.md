# WEB-1 个人部署的浏览器版

[#1079](https://github.com/HUAHUAI23/hua/issues/1079) · B0 已确认。[启动、登录与远程访问](../runbooks/web-access.md)由 WEB-1 实现，密钥保存归 [#1098](https://github.com/HUAHUAI23/hua/issues/1098)，安装包、自启与升级卸载归 [#1099](https://github.com/HUAHUAI23/hua/issues/1099)。每个实例只有一位所有者。登录后可读写服务器文件、执行命令，建议用专用普通用户运行。

## 安装与启动

选独立压缩包。容器易隔离依赖，但要装运行时、挂载项目、接通宿主机钥匙串。独立包直接使用本机文件和钥匙串，发布端负责构建和验证 Linux、macOS 各自的 x64、arm64 包。

下载发行页脚本后运行 `sh install-hua-web.sh`，自动选包、校验 SHA-256、安装至 `~/.local/opt/hua-web/<版本>`。内含 Node、dsh 生产依赖、前端产物、FFmpeg、ffprobe 和 [#1092](https://github.com/HUAHUAI23/hua/pull/1092) 的可选依赖 pnpm。无需源码或开发工具。

用 `~/.local/bin/hua-web start` 启动。管理脚本设置路径后执行随包的 `dsh --profile hua-web`。[Web](../../../packages/bundle/web-app/cordis.patch.yml) 与 [hua-base](../../bundle/hua-base/cordis.patch.yml) 组合为正式配置，选用页内目录选择器、密码认证和下述凭据服务，关闭 Electron 专用项、令牌和配对登录。移除对预览和测试补丁的依赖。开机自启可选 systemd 用户服务（启用 linger）或指定普通用户的 launchd 服务。

[发布工作流](../../../.github/workflows/hua-web-release.yml)在 `hua-web-v<版本>` 标签上发布，手动运行只生成验收产物。桌面版的签名和公证针对应用安装器，仓库没有给独立压缩包签名的机制，当前发布每包校验和与总表。工作流逐个平台运行[安装与恢复测试](../../scripts/web-release/smoke.test.mjs)。没有 Linux arm64 或 Intel Mac 托管执行机时，将仓库变量 `HUA_WEB_LINUX_ARM64_RUNNER` 或 `HUA_WEB_MAC_X64_RUNNER` 指向对应架构的专用原生执行机标签，在干净环境执行同样的构建与验证。缺少任一目标的成功产物就不发布。

## 登录与远程访问

默认监听 `127.0.0.1:3080`。首次仅本机回环页面能设密，服务器用户先通过 SSH 转发打开，设好后再开代理。并发设密只允许一次成功。未设密码时，在绑定前拒绝非回环监听、外部可信主机和外部公告地址。已有实例认证记录缺失或损坏时停止启动。

认证插件接入 `ctx.connection.authentication`，仅登录页、初始化和登录允许匿名访问。写请求校验同源及 CSRF 令牌。密码用 [Argon2id](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) 加独立随机盐保存摘要。按实例和来源[限制连续失败](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html#login-throttling)，逐次延长重试间隔。密码和令牌不进 URL、命令参数或日志。

每次登录分配独立 Peer 和内存会话，重启失效。随机会话标识放入 [HttpOnly、SameSite=Strict Cookie](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html#samesite-attribute)。选择退出其他设备或验证旧密码后改密，立即撤销其他会话并断开长连接。忘记密码时在服务器停服，运行 `dsh --profile hua-web --reset-password`，隐藏输入新密码后重启。

推荐同机 HTTPS 代理，保留 Host 和 Origin，转发 WebSocket，后端只听回环。显式设置 `--public-url https://hua.example.org/` 和 `--trusted-host hua.example.org`。直连 TLS 或配置 HTTPS 公告地址时设置 Secure，忽略客户端自报的转发头。HTTP 和升级请求沿用底座 Host、Origin 检查。远程明文 HTTP 在启动和输入密码前均警告密码与会话可能被窃取。

## 密钥与数据

由 #1098 补充 [ADR-0006](../adr/0006-byok-keychain-no-fallback.md)。优先用 macOS 钥匙串或 Linux Secret Service 保管随机主密钥，凭据经认证加密写入 `credentials.enc`。仅在首次确认系统无此服务且用户同意后，才将主密钥单存于 `~/.config/hua-web/master.key`（目录 0700、文件 0600）。界面和文档标明实际方式，说明文件模式只保护单独泄露的密文，无法抵御同一系统用户、管理员或两份文件同时泄露。钥匙串锁定、拒绝访问、密钥丢失或权限异常时停止凭据读写并提示恢复，禁止自动换源或写明文。

默认 `HUA_HOME=~/.hua-web`（0700），保存 `hua.db`、`media/`、认证记录、密文和 `backups/`，`DSH_HOME=$HUA_HOME/dsh` 保存会话和插件。与桌面及预览隔离。完整备份须停服复制数据目录，另行安全备份文件密钥。跨机无法解锁钥匙串时重新录入凭据。

## 升级与验收

校验 SHA-256 并在空目录试启动后停服加锁，每次升级均先生成并校验[数据库快照](../../packages/foundation/db/src/index.ts)，同步备份 dsh 数据，失败即中止。复用[迁移与恢复流程](../../bundle/hua-base/src/migrations.ts)，新版本就绪后才切换当前版本。失败时保留旧包和备份。恢复前必须向用户显示备份时间，明确说明恢复会丢失升级后新增或修改的内容。经用户确认后停服恢复配套数据与旧版本。卸载仅移除程序和自启配置。

随实现提供安装、自启、HTTPS 代理、升级、备份与恢复说明。四种干净环境验证无系统 pnpm 时可安装插件，并实测随包 FFmpeg。另测首次设密竞争、限速、双设备撤销、重置、日志脱敏、远程拒绝、钥匙串不可用、升级失败恢复和卸载重装。
