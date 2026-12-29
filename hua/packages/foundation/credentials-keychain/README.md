# @hua/credentials-keychain

桌面、浏览器和命令行共用的 `ctx.credentials` provider。Electron 主进程通过私有 Desktop Host IPC 加密和解密完整的 credential 文档，Host 只在 `$HUA_HOME/credentials.enc` 保存密文。

## 使用

在 Desktop Host composition 中加载 `@hua/credentials-keychain`。默认文件路径为 `$HUA_HOME/credentials.enc`，默认数据目录为 `$HOME/.hua`。测试或特殊部署可以指定 `path` 或 `huaHome`。provider 需要 Desktop Host 私有 IPC。系统钥匙串不可用时，credential 操作返回稳定的 `HuaKeychainError`，不会回退到明文存储。

`resolve`、`set`、`unset` 与记录操作实现 `ctx.credentials` 服务。`describe` 只返回掩码预览。只有操作需要读取值时，Host 才会请求主进程解密。

## 随桌面版安装的命令行

桌面版已打开时，`dsh hua-run` 将任务交给桌面 Host，密钥留在 Host，命令行不启动凭据进程，授权开关不影响任务交接。

桌面版未打开时，`dsh hua-run` 在加载插件前独占数据目录。随包 Electron 的 Node 模式选择 `runtime: desktop-cli`，只读当前 `HUA_HOME` 的桌面凭据。每次读取都需要当前目录的加密授权文件 `cli-credentials.grant`。同一命令内的读取排队执行，每次启动同一安装包的无窗口主进程，取得 Electron 单实例锁后只接受一条私有 IPC 解密请求。使用隔离的 Electron 用户数据目录时，命令行的 `DSH_DESKTOP_USER_DATA_DIR` 需指定桌面版 `--user-data-dir` 使用的同一绝对路径，未指定时沿用 Electron 默认目录。子进程确认授权、目录和密文匹配，退出后命令行再次核对授权。授权缺失、被撤回、系统拒绝解密或进程异常退出时停止，不另建主密钥。

## 浏览器与命令行

`runtime: web` 使用[浏览器版凭据存储](../../../docs/adr/0006-byok-keychain-no-fallback.md)。Linux 发现 Secret Service 后还要确认系统的 secret-tool 可执行。首次保存时创建系统主密钥。首次授权中断且没有密文时，恢复服务后可重试钥匙串，不能改用文件。登录管理页通过仅限 Host 的 `huaCredentialStorage.status()` 查看方式，确认后才可调用 `enableFile()`。文件模式的保护范围和恢复步骤见[运行手册](../../../docs/runbooks/web-access.md)。不读取旧 YAML 或同名环境变量。错误码 `HUA_KEYCHAIN_SETUP_REQUIRED` 提示用户进入管理页，`HUA_KEYCHAIN_RECOVERY_REQUIRED` 提示恢复原来源。

Linux 没有用户总线时无需安装 `busctl`。已记录的来源不随运行环境变化。浏览器版和桌面版遇到对方的凭据分别报 `HUA_KEYCHAIN_DESKTOP_DIRECTORY` 和 `HUA_KEYCHAIN_WEB_DIRECTORY`，提示分开使用数据目录。仅在浏览器版凭据无法恢复、所有者重新验证密码并确认后，登录管理页可调用 `reset()`，在写锁内留存旧文件并重新初始化。中断后请检查备份和来源记录，按运行手册重试。

无桌面环境的 CLI-1 使用 [cli-credentials.patch.yml](../../../bundle/hua-base/cli-credentials.patch.yml) 覆盖占位服务，指定同一系统用户、`HUA_HOME` 和 `DSH_HOME`。配置 `runtime: cli` 复用同一加密文档和文件锁，没有初始化入口。缺少请求的凭据时报 `HUA_KEYCHAIN_CLI_UNAVAILABLE`。桌面密文只能通过桌面主进程读取。

## 桌面存储与错误

provider 通过主进程的 `safeStorage` 异步 API（`isAsyncEncryptionAvailable`、`encryptStringAsync`、`decryptStringAsync`）加密一个带版本号的 JSON 文档。macOS 首次写入时系统可能弹出钥匙串授权对话框；异步 API 不占用主进程的 UI 线程，等待授权期间窗口照常响应，设置页提示用户在系统对话框中选择「允许」。用户拒绝或 30 秒内没有应答时返回 `HUA_KEYCHAIN_STORAGE_UNAVAILABLE`，设置页据此说明如何重新授权。密文文件权限为 `0600`，其父目录以 `0700` 创建。写入使用仓库的原子替换与跨进程文件锁，读取者只会看到完整的旧文档或新文档，并发修改会保留其他 credentials。

主进程解密失败返回 `HUA_KEYCHAIN_CIPHERTEXT_INVALID`，加密失败返回 `HUA_KEYCHAIN_OPERATION_FAILED`，IPC 不可用返回 `HUA_KEYCHAIN_STORAGE_UNAVAILABLE`。错误消息不包含 credentials、明文或 safeStorage 原生异常文本。`HuaKeychainError` 带 Typert Remote 标记，Remote 方法（如 `connections.upsert`）抛出时，Client 收到原错误码，而不是 `gateway/internal`。provider 不会把值复制到环境变量或日志。

## 桌面集成与开发机验证

Hua 配置停用基线的 `credentials` 条目并加载 `@hua/credentials-keychain`。`@hua/connections` 只持有 BYOK 的 `secretRef`，`@hua/generation-route` 在解析路由时从钥匙串读取该引用对应的密钥。旧 YAML 和同名环境变量不会自动导入或作为后备来源。若只有旧 YAML 中有密钥，需通过 `credentials.set` 按原引用重新保存，并妥善清理原文件中的明文。

桌面开发模式和 Electron E2E 使用本地 `hua-mock` 服务。`mock.patch.yml` 将启动时生成的临时 `HUA_MOCK_API_KEY` 填入请求头 `x-api-key`，无需在钥匙串中预存测试凭据。

桌面账号继续通过 `@hua/account-platform` 读写主进程的 `account-refresh-token.enc`。它与 BYOK 共用系统 `safeStorage`，刷新令牌不进入可由设置页查询的凭据引用。已有账号会话在启动时读取原密文并轮换刷新令牌，退出时删除本地令牌。

在仓库根目录执行下列命令。其他工程师将 `E3` 换成自己的角色。自动化测试用一次性内存钥匙串替代 Electron 原生加解密，经过两个私有 IPC 通道，检查生成任务、账号恢复与退出、钥匙串不可用和明文泄露。

```bash
source hua/scripts/engineer-env.sh E3 >/dev/null && pnpm exec vitest run hua/packages/foundation/credentials-keychain/tests
```

无头 Linux 上验证真实 Electron 加解密需要已构建的桌面产物、Xvfb、`dbus-run-session` 以及带 `dbus` 和 `gi` 模块的 Python 3。用以下命令在独立 D-Bus 会话内启动测试 KWallet 和桌面应用。

```bash
source hua/scripts/engineer-env.sh E3 >/dev/null && bash hua/scripts/with-dev-keyring.sh xvfb-run -a pnpm run start:desktop
```

仅使用测试凭据。脚本将测试钱包保存在角色隔离目录的 `$HUA_HOME/dev-keyring.json`，重启验证时沿用同一目录。通过 `credentials.set` 保存 BYOK 测试值后，确认 `credentials.describe` 只返回掩码预览，重启后同一引用仍显示已配置。测试钱包只供开发机使用，禁止用于生产或提交到仓库。后端为 `basic_text` 或系统钥匙串不可用时，检查隔离会话和依赖，保留生产路径的拒绝行为。
