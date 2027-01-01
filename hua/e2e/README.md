# Hua 端到端测试

[REL-4 大数据桌面基准](large-content/README.md)单独运行，覆盖启动、页面切换、拖动、滚动和一小时内存。

PR 的 `build:check` 分别检查桌面用例和 [M3 离线验收脚本](m3/README.md)。加载工程师环境并构建引用项目后，可在仓库根目录分别运行 `pnpm exec tsc-compat -p hua/e2e/tsconfig.json` 和 `pnpm exec tsc-compat -p hua/e2e/m3/tsconfig.json`，无需启动 Electron。

在仓库根目录安装锁定的工作区依赖并完成桌面构建。媒体导入用例要求设置 HUA_FFMPEG_ROOT。Linux x64 首次运行时用下列脚本准备固定版本的 LGPL shared 包，后续可复用该目录。其他平台按[资源清单](../packages/media/ffmpeg/README.md)同时设置版本和两个 SHA-256。以下示例使用 E2 槽位，其他工程师替换为自己的角色。

```sh
source hua/scripts/engineer-env.sh E2 >/dev/null && pnpm run build:artifacts
export HUA_FFMPEG_ROOT="$HOME/.cache/hua-e2e-ffmpeg"
bash hua/scripts/prepare-e2e-ffmpeg.sh "$HUA_FFMPEG_ROOT"
source hua/scripts/engineer-env.sh E2 >/dev/null && xvfb-run -a pnpm --filter @hua/e2e test
```

浏览器用例使用正式 `hua-web` 配置、临时用户目录和密码页，复用上述 FFmpeg 目录及桌面模型回放。PR 在第一个桌面分片运行 Chromium。全量检查另装 Firefox 和 WebKit，用 `--browser all` 逐个运行三个浏览器。完整窗口的亮暗截图位于 `.results/web/`。

```sh
source hua/scripts/engineer-env.sh E2 >/dev/null && pnpm --filter @hua/e2e exec playwright install chromium firefox webkit
source hua/scripts/engineer-env.sh E2 >/dev/null && pnpm --filter @hua/e2e test --config playwright.web.config.ts --browser all
```

单跑浏览器时把 `all` 换成 `chromium`、`firefox` 或 `webkit`。Safari 需另用 Mac 走查，记录 macOS 和 Safari 版本。对照[双端功能表](web-2/README.md)，从密码页进入，保存文档，上传并拖动视频，粘贴图片后用 ⌘D 复制、⌘Z 撤销，生成图片，合成两段视频并下载。远程连接时可在等待助手回复或生图期间断开并恢复网络，检查原会话、任务数和结果。

在桌面或浏览器测试命令末尾加 `-g '大视频'` 可单跑共用的资产用例。它从文件选择器上传末尾有 64 MiB 填充盒的 MP4，首次打开详情就拖到中点并继续播放。浏览器还用登录凭据请求原件末尾，核对 HTTP 206、Content-Range 和文件尾部标记。

浏览器命令加 `-g '断线'` 可单跑断线恢复用例。它们关闭浏览器与 Host 之间的 WebSocket 两端，检查原页面仍在。选段和写作用例等主视图选中默认工作区的首个会话后再进入文字创作。写作用例阻止浏览器重连，放行模型输出，分别等到 Host 保存新增段落和写好候选稿后才恢复连接，核对全文和请求次数。其他用例等新连接收到数据后放行回放服务。普通会话在模型收到消息后断开，追问时核对上一轮回复和两次请求的顺序。画布复用桌面「画一只猫」脚本，在异步厂商开始轮询后断开，核对一次提交、成功卡片、节点图片和助手回复。

创作走查沿用上面的 FFmpeg 目录。只运行两条流程时，在测试命令末尾加 `agent-video.electron.ts playbooks.electron.ts -g '普通对话连续|逐集写作改稿'`。两条用例都从界面开始，使用本地模拟厂商，在 1440×900 和 1024×700 下保存亮色与暗色截图。

- 普通对话从图片卡发起修改和重新生成，重启后从最近会话定位节点。确认助手读到刚刚手改的提示词，撤销助手修改后保留手改内容和三张结果。
- 文字创作采用改稿，重启后点「交给画布」，发送预填要求。助手在所选工作区的新会话中读取采用稿、创建分镜，通过 `split_text_to_canvases` 将定稿全文放入新画布，再用 `open_canvas` 选中并编译分镜。用户逐镜生成视频，回到画布主会话请助手按清单顺剪，下载成片并逐帧比对两段样片。

在测试命令末尾加 `creation-mainline.electron.ts` 可单独走查三集作品。删集交接、助手协作和手动创作都等作品会话输入框取得焦点后再填写总集数，提交前核对数值，写作前检查选集菜单中有三集。删集交接检查分集管理和删除确认的宽度分别为 960 和 440 像素，手动创作检查角色新建表单宽 640 像素。助手协作时在交接弹窗中添加目标工作区，在新会话发送定稿。手动创作时直接在第 2 集画布的文本节点写分镜。模拟模型按整理指令和采用稿识别人物请求，检查最后一稿已整理、同一稿件未重复整理，画布助手没有收到对话。两条主线固定使用页内目录选择器，避免导出用的 zenity 替身触发原生目录窗口。合成字幕要求 FFmpeg 目录中有经校验的 `fonts/NotoSansCJK-Regular.ttc`。上面的准备脚本会复制校验通过的系统字体，缺少时下载固定版本。两条路径都在第二镜生成中重启，核对尾帧接续和两次视频提交。导出后检查时长与音视频轨，并在每镜中点抽帧验证镜头顺序。每步在 `.results/` 保存 1440×900 完整窗口截图，关键页补暗色。

- 助手路径从文字创作交接三集定稿，逐集建画布，从第一集提取角色与场景，第二集沿用资产写分镜、生图、生成两镜视频。原会话恢复后加配乐和字幕，导出 MP4，并按任务清单导出剪辑素材，核对编号视频、配乐音量、清单、SRT 和接入提示。未接入剪映 MCP 时没有可编辑的剪映草稿。新片请求由脚本模型先读取当前工作区，再询问并按用户选择建立新工作区。
- 手动路径只用工作台按钮写稿，允许写作链完成时自动通知会话。用户自己建三张画布、建角色和场景、写分镜文档，在第二集选择第一集的角色图。回环厂商核对收到的参考图原件。用户拖线接续视频，按默认顺序勾选两个同名镜头，核对缩略图与时间线序号，编辑配乐与字幕、从草稿导出剪辑素材并核对清单、另存成片，再手动选择空工作区。
- 两条路径从画布编辑页切换分集时，先展开侧栏，再进入「画布」，核对返回列表后侧栏保持展开。助手建好新工作区后也从展开的侧栏进入。
- 删集用例只勾选第 1 集，预填后删除该集，核对原第 2 集以同一版本号前移。发送旧要求时，脚本助手按消息中的作品、文档和版本调用拆画布工具，收到定稿已变更的错误后说明原因并停止。
- 文案检查覆盖交接预填、对话、画布和成片页。交接消息保留工具名、作品编号和各份定稿的文档编号与版本，隐藏编号另见 #1186。写作方法可有分集，画布不应有管理分集的入口。生图审批截图保留已登记的目标编号（#1166）和进度行工具名（#1167），其余字段照常检查。

在测试命令末尾加 `tasks.electron.ts` 可单跑生成任务入口。用例需要上面的 FFmpeg 目录，用竖图和 30 秒视频依次走进行中、完成、失败、重试和定位，全部结束后从保留的入口查看结果，检查键盘操作，并核对 1024 与 720 像素宽的窗口里提示不遮挡输入框和画布工具栏。另用 10 条进行中和 9 条失败任务检查默认列表、历史筛选和合并提示中的已读计数。图片取自 `reference/mina` 的影像墙，亮暗整窗截图保存在用例的输出目录。

只运行「画一只猫」M1 演示脚本：

```sh
source hua/scripts/engineer-env.sh E2 >/dev/null && xvfb-run -a pnpm --filter @hua/e2e test draw-a-cat.electron.ts
```

`.github/workflows/hua-full-checks.yml` 每晚定时或按指定 ref 手动运行全部 `@hua/e2e` 用例（含「画一只猫」M1 演示脚本）。失败时上传隐藏目录 `hua/e2e/.results` 中的截图与错误上下文，产物名为 `hua-e2e-results`，保留 7 天。

PR 改动 `hua/packages/client/`、`hua/packages/canvas/`、`hua/packages/agent/`、`hua/bundle/`、`hua/e2e/` 或 `apps/desktop/src/` 时，`.github/workflows/hua-pr-checks.yml` 的 `desktop-e2e` 任务使用 `ci-build` 的构建产物，分 3 片运行全部桌面用例，第 1 片还运行 `test:snapshot` 中 `hua/packages/` 下的回放。结果计入 `ci` 检查，其他 PR 跳过。失败产物名为 `hua-e2e-results-<分片>`。分片按用例划分，因此同一文件的用例不能依赖执行顺序。本地复现某一片：在上面的 `test` 命令后加 `--fully-parallel --shard 1/3`。

隔离云端用例由全量检查单独运行，普通 Playwright 配置和 PR 分片不收集它。Ubuntu 24.04 需安装 PostgreSQL 16（含 `pg_virtualenv`）、Redis、Bun 1.4.3、Xvfb 和 xauth。完成桌面构建并按上文设置 `HUA_FFMPEG_ROOT` 后，从仓库根目录运行：

```sh
source hua/scripts/engineer-env.sh E6 >/dev/null && xvfb-run -a bash hua/e2e/cloud/run.sh
```

脚本按次创建临时 PostgreSQL 集群和 Redis 实例，在回环端口启动 API、网关、worker 和部署冒烟的模拟短信、支付及厂商，退出时清理。测试使用临时签名密钥和对象存储，无需真实密钥。桌面使用产品 profile 登录并购买会员，核对本机验签目录，在设置中选择三类云端来源。首条对话和自动标题各扣 40 额度，图片扣 7 额度，视频扣 5 额度，每步检查余额、冻结额和流水。首次重启后核对画布的云端助手模型仍为 `Local chat`。模拟厂商等桌面重启后才完成视频，测试核对提交次数、任务回执和本机媒体入库。另一次计费预留冻结剩余额度后，对话须提示额度不足，并引导用户查看额度流水或购买额度。释放预留并停掉网关后，对话须提示连接失败，并引导用户检查网络后重新发送消息。两次故障请求均从独立的普通会话发出，检查云端来源保持不变、回环 BYOK 请求数为零。停掉 API 后仍能编辑画布。恢复联网并切换到「我的连接」后退出登录，用相同的产品配置重启。重启前后核对同一画布会话选中 `Chat Latest`。首条消息须通过已保存的 OpenAI 连接调用画布工具，收到工具结果后再回复，画布上新增指定的文本节点。

每个用例的输出目录都有 `desktop.log`，记录主进程、Host 和渲染进程的输出。用例失败或即将超时时，`withApp` 另存 `failure.png`。

Linux 使用工作区的 Electron 二进制和已构建的主进程、Host、Web 产物。首次安装 Electron 时需要预先缓存对应版本的发行包。测试运行时不下载浏览器或创作运行时，也不使用真实模型密钥。截图写入 `hua/e2e/.results/`。

首次启动与重启均等应用文档开始加载后再通过 Playwright 访问主进程，并等待渲染进程完成插件激活检查。任一插件未激活时，夹具会报告控制台中的插件名和原因并关闭应用。回放模式首次启动还会等默认工作区选中首个会话，再交给用例操作，避免导航打断初始化。产品模式保留首次使用和工作区创建失败的验收路径。

从全新回放目录进入普通对话时，`openFirstSession` 等默认工作区的空白会话出现在侧栏后再点「新建会话」，并确认该行选中、输入框可编辑、回放模型和访问模式就绪。刷新模型时可以编辑草稿，发送仍可能被锁定。`sendOrdinaryMessage` 等草稿为空后点击输入框，确认焦点和折叠光标都在框内，再整段输入纯文本。核对全文并等「发送消息」可用后，只点击或按回车一次，再核对草稿已清空且当前对话的最后一条用户消息与预期全文一致。单选画布节点后，第四个参数传入带自动引用的气泡全文，输入框仍只填写正文。拆分长文本的两条用例都通过 `sendOrdinaryMessage` 提交多行原文。`sendMessage(input, text)` 以同样的光标检查填写本轮独有的文本，等按钮可用后点击一次，再核对只有一条匹配的用户消息。测试工作区选择或重启恢复时直接操作相应入口。

新画布草稿和普通对话生图用例启动时指定中文。草稿用例按系统配色截图，核对文件选择器属于当前画布，切换布局后原输入框与附件仍在。普通对话用发送按钮提交草稿，清空后再核对审批与厂商请求次数。

`default-workspace.electron.ts` 在非默认工作区创建画布后连续重启，先检查首页列表，再立即新建画布并核对两张画布的落盘目录。

`workspace-content.electron.ts` 在空白会话中核对默认工作区和切换后的「雪原」。分别新建作品和同名角色。用例检查作品列表在切换工作区后保持一致，按目录路径核对角色归属，并在两次重启后检查旧资产。

`workspace-content.electron.ts` 从全局资产卡片复制角色，验证单工作区隐藏入口、目标工作区排除来源、重名改名和复制结果。点击卡片仍可打开原画布详情。用例保存中文卡片与弹窗的浅色、深色截图，并在两次重启后核对资产归属。

`fork.electron.ts` 用回复和侧栏菜单分别创建分支。普通对话验证原对话跳转、重启和生成审批隔离。画布对话验证文档仍可列出，双方先后添加节点后看到相同的节点 ID。生成对话在厂商返回视频前创建分支，核对原图、视频状态、厂商请求次数，以及 SQLite 中的发起会话、计费和投递记录。设置上面的 `HUA_FFMPEG_ROOT` 后运行 `source hua/scripts/engineer-env.sh E6 >/dev/null && xvfb-run -a pnpm --filter @hua/e2e test fork.electron.ts`，将 E6 换成自己的槽位。

启动后立即新建画布的用例设置 `immediateStartup: true`，跳过回放夹具等待首个会话选中的步骤，进入编辑器后核对画布数量和工作区路径。

新用例使用 `*.electron.ts` 文件。用 `withApp(async ({ openCanvas, reopenCanvas, chat, waitForNode, approveSpend, rejectSpend, openAssetsBoard, editDocument, selectNodeVersion, restart }) => { ... })` 启动独立应用。`openCanvas()` 从侧栏进入并新建画布，`reopenCanvas()` 重启后从画布列表重新打开已有画布，`chat(text)` 发送画布首条消息，`waitForNode(title)` 按卡片的无障碍名称查找唯一可见的生成节点，字符串精确匹配，默认标题可用正则匹配中英文，`approveSpend()` / `rejectSpend()` 处理费用审批条，`openAssetsBoard()` 打开故事资产板，`editDocument()` 在作品或画布中已打开的编辑器里修改和保存正文，`listNodeVersions()` / `selectNodeVersion()` 切换生成节点的生效版本，`restart()` 关闭当前 Electron 实例并用同一 `home` 与本地回环 mock 服务重新启动应用。回调还可读取 `page`、临时目录 `home` 和图片请求数组 `requests`。退出时关闭应用与服务器并清理目录。

`data-version.electron.ts` 检查「重新开始」是否完整保留原数据库和媒体文件。重启后等默认工作区选中首个会话，关闭应用后再核对新库的数据版本，避免在 Host 初始化 SQLite 时读库。

`plugins.electron.ts` 安装助手指南中的示例插件（`hua/packages/agent/skills/hua-plugin/example`），分别使用示例原有 ID 和与内置插件相同的 `hua-hello`，检查安装、停用、启用和卸载后当前页面标记与新会话工具表是否立即更新，并覆盖两个创建入口、回答中的官方插件推荐不显示卡片、后台创建的撤销与恢复、坏插件的原因提示，以及插件生图时的询问与直接生成。

`relay-assistant.electron.ts` 从「其他中转站」进入对话，用模拟文档源和模型执行读文档、写插件、模拟测试、确认安装、返回表单与保存服务，检查模型输入、插件文件和桌面日志均不含密钥。

`model-plugin.electron.ts` 与 `tests/web.browser.ts` 的接入用例共用 `helpers/model-plugin.ts`。脚本化的助手收到接口文档后加载 `model-plugin` 指南，写入三个文件并安装。用例随后在设置中填密钥、测试连接，由助手生图，在画布上生视频，厂商完成前重启应用，再停用、启用和卸载。`fixtures/river-vendor.ts` 是本机模拟厂商，密钥不对返回 401，并记录每次提交，用来核对没有重复提交，助手收到的内容中没有密钥。`withApp` 与 `configureByok` 的 `vendorOrigin` 选项挂载 `vendor-route-plugin.mjs`，对话仍用回放，生成改走产品的密钥读取和路由，只放行该地址。完整应用截图见 [ext-5](ext-5/README.md)。

`model-plugin.electron.ts` 也用虚构中转站验证已有模型接入新渠道。两种入口、多密钥配置、停用后继续查询和蘑菇云备案夹具的验证记录见 [UPA-2](upa-2/README.md)。[MRV-5](mrv-5/README.md) 记录素材备案、暂停恢复及卸载后清理的验证结果。

`playbooks.electron.ts` 的「文案方法」用例从空白开始创建不分集的方法，在作品里采纳初稿和改写稿，并检查第二步模型请求包含第一步的正文，并确认交给画布时直接使用整份定稿。

单输入框用例检查紧凑侧栏下的作品会话。分集结构和故事资料两个按钮在 1440 px 窗口显示文字，在 1100 px 窗口只显示图标并保留可访问名称。创作备注在故事资料内编辑。未发送的要求随「开始写作」进入写作请求，脚本模型从会话收到的当前步骤和候选 ID 调用 `playbook_run`，在同一集替换候选并保留原稿。排队用例在输入框恢复可编辑后发送修改意见，让上一轮回复等到作者切换作品后再返回，核对修改意见仍带有原作品的位置、修订、候选 ID 和手改正文，并确认另一部作品的候选稿不变。

单跑 `playbooks.electron.ts -g '助手替换资料后'` 验证两种处理方式。手动更新依据并采用后，原文不变，待更新提示消失，模型只写一次。批量更新从仍引用旧资料的稿件开始，重启后继续确认待审稿，核对对话卡片中的版本对照和模型调用次数。批量更新用例保存 1440×900 浅色和深色整窗截图。

文字创作的服务、控制器与 Agent 工具全部来自产品 profile，夹具不挂载 `@hua/playbooks`。`playbooks.electron.ts` 先在没有文档和方法的画布上粘贴故事创建作品，逐步确认首阶段的稿件，从依据跳转后返回原步骤、页签和正文滚动位置，手改并采用后从「本阶段产出」重新打开稿件，在「修订」中核对 v2 已采用，进入下一阶段，重启后仍在原阶段（输出 1440 与 1100 的浅色和深色截图），期间让写库失败，检查稿件放大、窄窗和收起时都能看到失败提示并再试；再由助手发布方法，从界面写作并确认，放弃下一集的候选稿，核对人物入库和作品修订，重启后由助手读取同一修订并续写下一集，最后检查作品列表没有独立的文档入口。缺价用例用 `withApp` 的 `patch` 选项移除 mock 链路由价格，验证未设会话预算时可直接写作并显示 token 用量，对话也能保存风格。设置会话预算后，同一缺价模型在工作台和对话中均提示补价，填写价格并重启后可直接写作。

桌面版、浏览器版和命令行共用 `configureByok` 生成的厂商补丁。加载器会将插入的本地插件路径转成文件 URL，预留厂商的 `module` 需与这个 URL 一致。图片回放只接管 OpenAI，异步回放同时接管 OpenAI 和火山方舟。指定 `vendorOrigin` 的本地厂商测试保留内置插件的模块名。离线添加官方服务时用 `builtInGeneration: true` 保留产品的生成插件、预留厂商和路由，对话仍用回放，密钥检查不会联网。

M2 无外网回放夹具位于 `hua/e2e/fixtures/`：
- `three-shot-llm.ts` 提供「三镜头短片」脚本化回放服务（`createThreeShotLlmServer`、`createScriptedLlmServer`）。回放通过 `doc_create` 在会话工作区创建分镜文档，引用该工作区内已有的角色和场景。
- `three-shot-video-chain.ts`：通过 `CanvasService.apply` 准备三镜头 `video_generation` 节点与 `firstFrame` / `continuation` 连线的夹具（`prepareThreeShotVideoChain`）；
- `async-providers.ts`：BYOK 图片/视频异步厂商回放服务（`startAsyncProviderReplay`，对外暴露合规 HTTPS 逻辑地址并通过 `transport` 映射到本地回环，支持提交回执对账、轮询门控、取消与 MP4 Range 分段下载）；
- `sample-shot.mp4`、`sample-shot-2.mp4`（第二镜用 FFmpeg 的 negate 滤镜反色，确保抽取的尾帧不同）与 `three-shot-media.ts`：2 秒 128×72 H.264 合成短片样本与多槽位确定性 PNG 夹具，供尾帧抽帧与版本切换验证。`loadLargeShotMp4()` 在第一镜后追加 4 MiB 的 `free` 数据盒，用于检查拖动：几 KB 的样本会被一次读完，看不出响应缺少长度。`asyncProviders` 的 `largeVideo` 选项让视频回放返回它。

Playwright 辅助函数按领域拆分在 `hua/e2e/helpers/`（`approval.ts`、`assets.ts`、`documents.ts`、`versions.ts`），既可直接导入，也已挂载到 `withApp` 工作区句柄。桌面安装包验收与桌面、浏览器用例共用 `helpers/product-ui.ts` 的设置、连接向导和生图操作。助手连接用 `addAssistantConnection`，OpenAI compatible 手动添加模型，OpenAI GPT 中转使用清单模型。图片连接用 `addImageConnection`。从画布进入账号或生成模型设置时，调用 `openSettings(page)` 或 `openModelsSettings(page)`，两者都会在侧栏收起时先展开。辅助函数只使用定位器操作，支持中英文界面。

从画布列表直接新建或切换画布后，用 `waitForEditorLayout(page, title)` 确认目标标题已出现、侧栏已收起且编辑器位置和宽度已稳定。`openCanvas()` 和 `reopenCanvas()` 已包含这项检查。`layout-compare.electron.ts` 还会在打开设置前确认画布已同步，逐张核对新节点的默认参数。

`canvas.electron.ts` 在不同窗口尺寸下检查生图和生视频停靠面板、视口控件与小地图是否相互遮挡。调整窗口后，对话分栏可能继续改变画布宽度。每次比较的坐标都在同一次 `evaluate` 中读取，打开小地图后重新测量。拖线用例共用 `helpers/canvas.ts`，按当前缩放比例定位输出加号，覆盖节点自连、空白处新建下游节点和跨节点连线。

`asset-library.electron.ts` 在侧栏同时提供「资产」和「取消固定」时检查能否打开资产库。用例使用本机 FFmpeg 验证全局资产的上传去重、筛选、重启、图像与音视频预览、单项与批量另存原件、批量添加到画布及撤销重做、跨工作区关联提示、三类媒体随原草稿发送到 mock 以及全局删除后的画布保留。见 [完整应用截图](uir-26/README.md)。

`remotes.electron.ts` 验收跨插件的 Remote 调用：生成节点从故事资产中选取参考图，对话链卡片读取并采纳结果，新画布用导演助手开始对话。前两项界面读取的服务由其他插件挂载。

[首次使用和错误恢复走查](uir-11/README.md)记录完整桌面应用的操作步骤及截图。`first-use.electron.ts` 从无账号和密钥的产品配置开始，通过回环服务验证助手连接失败与恢复，并检查首次验证成功后直接发送原草稿所用的模型、消息原文和回复。手选模型失效后，回车不能提交，草稿仍可编辑。`connections.electron.ts` 检查保存图片连接后返回草稿。`asset-recovery.electron.ts` 验证第一张画布、资产写入失败和原图恢复，需设置 HUA_FFMPEG_ROOT。

`settings.electron.ts` 在 1440×900 亮暗主题下核对设置分组、对话与生成来源隔离，再在窄窗打开扩展并验证返回后草稿仍在。

`account.electron.ts` 在设置的账号页验收未登录价格、浏览器登录后的会员与额度、断网离线、重连和退出，并输出浅色与深色截图。模拟浏览器回调前，先确认验证链接已打开且「取消登录」按钮可用，确保页面已处理发起登录的响应。云端由 `fixtures/account-cloud.ts` 在回环地址提供，profile 补丁注入该地址与测试公钥；无钥匙串的开发机上只替换主进程的 `safeStorage` 与打开浏览器。

`video-input.electron.ts` 验收拖线到生视频节点。两张图依次成为首帧和尾帧，切换到参考后仍保留。选中上传节点，从对应工具条连续替换两次同名图片，切回旧版和撤销后核对再次提交的首帧，重启后核对连线与当前版本。视频之间得到接续，一起运行时按顺序提交，上一段换版本后提示过期。关键状态输出宽 1440 与 1100 的浅色和深色截图。

素材备案用例在火山格式中转连接上选择 Studio，检查中转桶默认值为 `auto`，并确认重启后仍选中 Studio。用例让同一张尾帧先遇到权限错误，再被厂商拒绝。重试被拒的备案时，权限错误记录仍在，审核期间不能同时重试。用户选择仅移除新备案的本机记录后，可重试或单独删除原记录。停止备案或厂商拒绝备案时，均不提交视频。

`knowledge.electron.ts` 验收助手新建并引用独立库、添加资料、按需搜索读取与修改外部编辑过的同一文件。页面用例检查首页跨库搜索、新建与自定义封面、工作区引用、每次都参考、粘贴、导入、整理、删除撤销、外部改动自动更新、冲突选择和重启后的内容，并输出 1440×900 亮暗与 1024×700 亮色截图。

`canvas-files.electron.ts` 验收文件与画布互通：Agent 用 bash 调用 FFmpeg 渲染两段视频，导入画布并接为生视频节点的参考，再按镜号顺序导出副本和清单。

`blender.electron.ts` 用脚本化对话驱动真实 Electron、Blender 和 FFmpeg。未设置 `HUA_BLENDER` 时跳过，测试不下载程序。先按上文准备桌面产物和 `HUA_FFMPEG_ROOT`，在会话可读的临时目录（例如 `~/.cache` 下的新目录，避免宿主机独立的 `/tmp`）解压官方 Blender 4.3.2 Linux x64 包，运行后删除临时目录。

```sh
source hua/scripts/engineer-env.sh E6 >/dev/null && HUA_BLENDER=/path/to/blender xvfb-run -a pnpm --filter @hua/e2e test blender.electron.ts
```

用例将 `fixtures/turntable.py` 交给助手的 `write` 工具，渲染两个镜头并重做远景。它核对原节点选版、两次整图导出的目录、清单、SRT 和视频字节，再逐包比较顺剪成片和两镜的顺序。控制台输出版本及每镜渲染秒数，截图写入 `.results`。另见 [Mac 剪映手工验收](../docs/demos/jianying-roundtrip.md)。

2026-12-28 在 Linux x64 的隔离会话工作目录实测，Blender 4.3.2 用两个 CPU 线程渲染 384×216、12 帧/秒的 WebM。每镜 1 秒，蓝色远景用时 8.49 秒，橙色特写 9.38 秒，改色重渲染远景 9.37 秒（脚本内计时）。整条桌面用例用时 59.6 秒。两次导出分别写到 `导出/未命名画布 1` 和 `导出/未命名画布 1 (2)`。FFmpeg 顺剪后回导的第三个节点时长 2 秒，字幕单独交付。

走查中，宿主机 `/tmp` 下的程序在助手会话内不可见，`bash` 回执带有非零退出码，但工具调用本身成功。继续导入只会得到「找不到指定的媒体文件」。因此先在会话里确认可执行文件路径，检查命令退出状态和渲染日志，再解码核对输出。

Linux 桌面用例「新建独立画布」在空画布检查成片禁用，拖入两段样片，从「添加片段」菜单逐段选入，换序、裁剪、叠化并合成。重启后检查草稿和预览，该用例和手动创作主线都用 zenity 替身选定用例目录里的 `movie.mp4`，核对「已保存」提示中的文件名，再用 FFprobe 检查实际文件。

「混合时长分镜」用例在桌面重启后打开原会话的编译报告，检查 2、3、6 秒三镜整批调整为 4、4、6 秒，单独确认插入后才出现三个视频节点。用 `agent-video.electron.ts -g 混合时长分镜` 单独运行，查看 1440×900 的[亮色](gen-def/shot-durations-light.png)和[暗色](gen-def/shot-durations-dark.png)报告。

`agent-video.electron.ts` 的「新建独立画布」用例从缩略图多选两段视频，拖动和键盘换序、拖动裁剪，检查自动报错、配乐与字幕轨道。合成后重启，检查资产库成片卡片解码 512 像素宽的缩略图，播放器仍加载 1920 像素宽的原片。另存为后核对时长和继续修改时的起点与转场。输出 1440×900 和 1024×700 的亮暗截图。

`agent-video.electron.ts` 用脚本化对话和模拟视频厂商验证助手完成三个目标。助手用 `write` 和 `bash` 运行立方体渲染程序，接入参考视频并在批准一次花费后提交生成。顺剪用例逆序拖入两段视频，按导出清单剪辑，逐帧比对成片。剪映用例按模型实际收到的工具列表选择打开应用或说明手动导入步骤，`editor-plugin.mjs` 只模拟原生通道中的应用。各用例重启桌面端后比对会话中的工具调用和结果，连线和成片导入还按调用 ID 验证撤销与重做。运行方法同上，将文件名换成 `agent-video.electron.ts`。真实模型的自主选工具能力和真机剪映需要另行手测。

`canvas-groups.electron.ts` 用三个接续镜头检查嵌套组。用例依次核对组外上游缺结果时的提示、外层组按连线运行、组内单节点只运行自己，以及取消子组后不再提交后续镜头。`agent-video.electron.ts` 的「嵌套组」用例由助手编组，经一次确认运行整组。1440×900 的亮色和暗色截图见 [cnv-grp](cnv-grp)。

`video-media.electron.ts` 用界面实际使用的媒体地址检查视频节点与版本条的封面、续接节点的尾帧，并在播放器中拖到中间继续播放。

`tests/three-shot-short.spec.ts` 是 M2 三镜头主流程，同样需要 `HUA_FFMPEG_ROOT`（版本与 SHA-256 默认值在 `fixtures.ts`，可用 `HUA_FFMPEG_VERSION`、`HUA_FFMPEG_SHA256`、`HUA_FFPROBE_SHA256` 覆盖）。选中已完成节点时点击节点画面，避开视频节点中央的播放键。

`configureByok(home)` 在启动前写入仅本次生效的 mock profile，使用随机测试密钥、单次运行固定的测试连接 ID、临时工作区和两个回环监听端口。对话复用桌面开发服务器的 Anthropic Messages 流。图片夹具使用 B3 的 OpenAI Images 录制响应和已编译的 caller，向路由解析器注入测试凭据与本地传输，并通过 `x-hua-submission-token` 与回执查询端点支持重启对账。画布、任务表、媒体库和图片 HTTP 路由都使用应用实现。录制的成功响应是一张单像素 PNG，测试核对图片能解码、任务归属、投递状态和媒体 ID。

Host 退出用例让回放服务暂缓返回图片，确认节点处于提交状态后向本次启动的 Host 发送 SIGKILL。测试保留原生恢复对话框的待响应状态，检查渲染窗口在五秒内提示重启且不再显示提交状态。截图保存在测试输出目录的 `host-stopped.png`。正常应用通过原生对话框提供重启、退出及诊断操作。

桌面安装包验收在独立目录中回放一次本地生图请求，使用安装包自带的运行时处理图片。验收会解码画布原图和对应的 WebP 缩略图，在各平台截图产物中保存 `generated-image.png` 和 `generated-thumbnail.webp`。
