# CLI-1 hua 命令行

[#1078](https://github.com/HUAHUAI23/hua/issues/1078) · B0 已于 2026-12-28 确认。桌面版已保存密钥的读取归 [#1119](https://github.com/HUAHUAI23/hua/issues/1119)，同时运行、进度、中断后继续和导出归 [#1101](https://github.com/HUAHUAI23/hua/issues/1101)，无桌面版机器的密钥保存归 [#1098](https://github.com/HUAHUAI23/hua/issues/1098)。使用方法见[使用说明](../runbooks/hua-run.md)，结论见文末。

## 命令

`dsh hua-run "把 剧本.md 按集拆成画布，做第 1 集的分镜"`。`hua-run` 是新的内置 profile，与 `hua-web` 同样登记在 [official-bundles](../../../packages/util/official-bundles/src/bundles.ts)。`dsh hua` 已用于浏览器界面，另做 `hua` 可执行文件则违反[启动规则](../../../docs/architecture.md#application-launch)。macOS 和 Windows 用户从桌面版菜单安装 `dsh` 命令，运行时版本随桌面版。

| 参数 | 作用 |
|---|---|
| `--workspace <目录>` | 工作区，默认当前目录。会话目录、文件工具和沙箱使用同一个值 |
| `--allow-spend` | 本次运行直接生成，不逐次确认，会话预算仍然生效 |
| `--json` | 标准输出改为逐行 JSON，结尾含会话、画布、文件路径和结果 |
| `--permission-mode`、`--approval-policy` | 沿用 [headless](../../../packages/bundle/headless/README.md) |

默认在标准输出写答复、画布名和文件路径，诊断写标准错误。退出码：0 完成，1 失败，2 需要确认生成但无法确认，3 数据目录正被占用。任务可从标准输入读取。

## 组合

依次叠加 `dsh-base`、`dsh-web-app`、`dsh-headless`、`hua-base` 和 [`hua/bundle/hua-run`](../../bundle/hua-run/cordis.patch.yml)。`hua-run` 只有配置，关闭网页服务、界面插件和依赖它们的 Host 插件，`connection` 只在进程内使用。插件代码在 [`@hua/cli-run`](../../packages/agent/cli-run/src/index.ts)，因为 profile 不能加载组合包自身的代码。`api-remotes` 也必须关闭，它会把确认和提问转给界面并一直等待。定稿前用空数据目录、不连模型，以 `--patch` 叠加的方式实测两种组合：

- 不含 `web-app`：11 个插件不能启用。助手预设缺少 `preset-standard` 模板，`hua-base` 另有 24 项改动找不到目标。
- 含 `web-app` 并关闭界面，临时改用底座的文件凭据、关闭云端账号：插件全部启用，改动都能找到目标，运行到「未配置模型」为止。

headless 增加了可选的 `agentPreset` 配置，`hua-run` 设为 `hua-general`，否则会缺少全部 hua 工具。它还在提交任务前、空闲时和结束时各发出一个[运行事件](../../../packages/bundle/headless/README.zh.md)，`hua-run` 借此登记工作区、等待生成和输出结果。两者不使用时 headless 行为不变。

桌面版的模型、连接和「询问 / 直接生成」设置保存在它自己的 profile 中。命令行启动前取其中的插件配置和关闭状态，写成 `HUA_HOME/cli/desktop-settings.yml` 叠加上来，不带入用户在桌面版自行安装的插件。

端到端用例比对模型实际收到的工具，命令行只缺 6 个云端账号类工具。另一条用例比对两份 profile 启用的插件，逐项列出没有启用的 Host 插件和原因，并断言没有启用界面插件和网页服务。

`hua-run` 等本会话及子会话发起的生成、下载重试、合成、流程、写作和参考分析结束，助手处理完结果后才退出。独立命令行关闭全局任务与流程的启动恢复，可按会话显式恢复生成，见下节。安装版的 `dsh` 为它设置真实模型模式和随包 FFmpeg，与桌面版相同。

## 并发

命令行与桌面版共用 `HUA_HOME`（macOS、Linux 为 `~/.hua`，Windows 为 `%APPDATA%\Hua`）和其中的 `dsh`。Host 包在 Windows 上的默认值与桌面版不同，因此由 `apps/cli/src/bin.ts` 为 `hua-run` 先设好这两个目录。

两个 Host 目前不能安全地共用一个数据目录：

- [任务服务](../../packages/generation/gen-tasks/src/index.ts)启动时接管所有未结束的任务，另一进程正在提交的任务若查不到回执会被改成「未知」，进行中的任务会被重复轮询和下载。
- [画布](../../packages/canvas/canvas-yjs/src/index.ts)把 Y.Doc 和序号留在内存。另一进程写入后，本进程看不到新内容，此后的写入因序号重复而失败。
- 会话已有逐个会话的系统锁，不同会话互不影响。

Host 打开 `hua.db` 前取得数据目录的系统锁，进程退出或崩溃时由系统释放。锁是对 `hua.db.lock` 的 [SQLite 独占事务](../../packages/foundation/db/src/data-lock.ts)。独立命令行持锁时，桌面版提示正在执行任务，可稍后重试。数据库升级也在持锁后进行。已有数据库需要升级时独立命令行停止，提示先打开桌面版完成备份和升级。

### CLI-2 复用桌面 Host

桌面版持锁时，[启动准备](../../packages/agent/cli-run/src/prepare.ts)只向锁持有者转交命令，不再启动另一个 Host。[桌面插件](../../packages/agent/cli-run/src/desktop.ts)使用随机命名的本机管道，Unix 上仅本用户可读写，Windows 上使用命名管道。端点文件用 0600 权限原子替换，记录协议版本、持锁进程号、地址和随机令牌，卸载时撤销。浏览器版不提供此服务。端点不可用、版本或进程号不符时退出，已发出的请求即使断线也不自动重发。

桌面版用会话服务创建或恢复独立会话，不切换进程目录。所有数据库事务、画布操作与生成调度都在持锁的 Host 中执行，同一画布只有一个 Y.Doc。一次只接受一条新命令，其他会话的审批继续交给窗口。临时授权随终端断开或同会话收到其他用户消息失效。已提交的任务仍由桌面版轮询。禁止客户端传入插件补丁或改变桌面版的权限预设。

### 会话和生成的恢复

按工作区的真实路径记录最近的命令行会话。`--continue` 发送新消息，`--resume` 不提交助手请求，按原会话及子会话读取任务和结果。后者可以在其他命令执行时查询。独立运行时按任务的启动版本接管原尝试，复用 [gen-tasks 的恢复规则](../../packages/generation/gen-tasks/README.md)，提交结果未知时不重发。桌面版已在启动时恢复，后续只读任务快照并监听进度。导出只复制任务的输出媒体，排他创建目标文件，重名时保留两份。

## 确认生成

设置为「询问」且标准输入和标准错误都是终端时，在标准错误显示模型、数量、规格和参考费用，输入 `y` 才提交，默认拒绝。其余权限请求用同一方式回答。设置为「直接生成」时不询问。

无法确认时不提交生成，立即结束任务并以 2 退出，说明可加 `--allow-spend`，避免助手反复重试。`--allow-spend` 只回答本次运行的生成确认，不写会话的「直接生成」记录，之后在桌面版打开该会话仍会询问。它不放宽文件、命令等其他权限。

## 凭据（由 #1119 实现）

`credentials.enc` 由 Electron `safeStorage` 加密，[凭据服务](../../packages/foundation/credentials-keychain/src/index.ts)只能经桌面主进程解密，普通 Node 进程无法读取。可选做法：

| 做法 | 结论 |
|---|---|
| A. 随桌面版安装的 `dsh` 启动同一应用的无窗口凭据进程，经私有 IPC 使用现有加解密协议 | 推荐。密文格式和 ADR-0006 不变，桌面版不必打开 |
| B. 桌面版也改用 #1098 的主密钥 | 需迁移已有密钥并修改 ADR，影响面大 |
| C. 命令行自行读取系统钥匙串并实现 Chromium 解密 | 不采用。依赖未公开的格式，macOS 会另行弹出授权 |
| D. 从环境变量读取密钥 | 不采用。与已配置的连接脱节 |

A 的代价：同一系统用户的其他程序也能启动凭据进程来解密，macOS 钥匙串按应用授权的保护因此减弱。所以默认关闭，用户在桌面版设置中打开「允许命令行使用已保存的密钥」后才可用，设置处写明这一点。实现前先在 macOS 和 Windows 安装包上验证：凭据进程能与已打开的桌面版并存，并读到同一把密钥。

没有桌面版、开关未打开、钥匙串锁定或拒绝时报错并说明处理办法，不改用其他来源，不创建文件密钥。#1098 完成后，`hua-run` 在没有桌面版的机器上使用其凭据服务。密钥不进入参数、环境变量、日志或 JSON。云端账号同样依赖桌面主进程，独立命令行只支持自备密钥的连接，选用云端连接时报错说明。

## 改动与验收

新增 `hua/bundle/hua-run`、端到端用例和使用说明。Issue 范围以外还需改动 `packages/bundle/headless`（可选预设、结果输出）、`packages/util/official-bundles`（登记 profile）、`hua/packages/foundation`（目录锁）和 `apps/desktop`（占用提示）。凭据进程和桌面版开关在 #1119 中改动。不改核心层和会话格式。

用模拟模型的端到端用例覆盖：拆分文本、生成图片并返回文件路径、命令行与桌面版先后打开同一工作区互见画布、角色和会话、终端确认与拒绝、非交互停止、占用提示、密钥不出现在输出和日志。

## B0 结论

2026-12-28 在 [#1078](https://github.com/HUAHUAI23/hua/issues/1078) 确认：

1. 命令为 `dsh hua-run`，组合时保留 `web-app` 的 Host 部分，关闭界面与网页服务。
2. 命令行独占数据目录，被占用时提示并以 3 退出。#1101 由已打开的桌面版 Host 执行命令行交来的任务，始终只有一个 Host。
3. 凭据采用做法 A，默认关闭，由 [#1119](https://github.com/HUAHUAI23/hua/issues/1119) 实现，包括凭据进程和桌面版开关。在它合入之前，命令行遇到需要真实密钥的连接时报错说明。
4. 同意上述范围外的改动。先提交目录锁与 headless 的可选预设，再提交 `hua-run`。
