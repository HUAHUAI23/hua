# Bun 单文件与容器部署

构建工具固定为 Bun **1.4.3**（2026-10-10 发布），`@types/bun` 固定为当时最新的 **1.4.2**。运行层不需要安装 Bun。`packageManager`、`engines`、Docker 构建层和 CI 必须一起维护。

## 构建产物

```text
运行镜像：debian:bookworm-slim
├── /app/bin/mina-server        # 代码、Bun runtime、静态资源、SQL
├── /usr/bin/ffmpeg
└── CA certificates 和系统动态库

二进制内的资源：/$bunfs/root/mina-assets/
├── web/                       # Vite 输出及预生成 .br/.gz
├── scalar/standalone.js
└── db/knowledge-invariants.sql
```

`scripts/docker/main.ts` 分派服务、健康检查和数据库升级命令；服务仍由 `start.ts` 统一承载 Hono、WebSocket、后台任务和静态站点，保留原有退出排空机制。

Bun 1.4.3 实测会保留嵌入目录的**末级目录名**及其内部结构。构建脚本先整理 `mina-assets`，再通过 `compile.assets` 嵌入；运行时从 `import.meta.dir` 读取。不要直接把开发模式的 `../../apps/web/dist` 当作二进制内路径。

## 本地构建

```sh
# 先安装 package.json 锁定的 Bun 1.4.3
bun install --frozen-lockfile
bun run build:binary
bun run check:binary

# 已完成项目构建时，可仅重新编译；默认当前操作系统/架构
bun run compile:binary --target bun-linux-x64
bun run compile:binary --target bun-linux-arm64 --outdir dist/arm64

# 可选：测量 bytecode 版本，不覆盖默认产物
bun run compile:binary --bytecode --outdir dist/bytecode
```

构建启用 `minify`，关闭 source map、环境变量自动内联及 dotenv/bunfig/package.json/tsconfig 自动加载。前端资源按扩展名检查，拒绝源码、map、隐藏文件、符号链接和 source map 引用。Brotli/gzip 在构建时生成，服务端直接返回对应嵌入文件，避免首个请求同步压缩整个 chunk。

默认不开 bytecode。它主要影响解析和启动时间，不能证明数据库、对象存储、AI 调用或业务吞吐变快。比较时应使用同一版本、同一架构、同一数据和相同资源限制，分别记录启动至 liveness 的耗时、空闲/负载 RSS、请求 p95/p99、事件循环延迟与产物体积。不要把一次启动 smoke test 当成吞吐基准。

2026-10-10 在本机 Linux x64、Bun 1.4.3、同一完整构建产物上交替运行各 5 次，得到以下结果。数据库和 S3 均使用不可达的本地测试地址，无真实请求；RSS 在 liveness 成功后约 200 ms 采集，属于启动测量，不代表长期负载内存。

| 构建 | 二进制大小 | 启动中位数 | RSS 中位数 |
| --- | ---: | ---: | ---: |
| minify | 109.8 MiB | 1539 ms | 173.6 MiB |
| minify + bytecode | 132.4 MiB | 721 ms | 188.0 MiB |

当前 bytecode 体积增加约 21%，并非 Bun 1.3.11 试验中的接近翻倍。对于频繁启动或扩容的部署，可以用 `MINA_BUILD_BYTECODE=true` 或 CLI `--bytecode` 启用；默认保留较小的产物和启动 RSS。两种产物都需要相同的功能回归。

同机各重启 3 次，测量首个主 JS chunk 的 Brotli 响应（回环网络、读完整响应）：源码入口运行时压缩的中位数为 210.34 ms，嵌入预压缩文件为 10.01 ms。对应传输大小为 561,980 和 548,851 字节；压缩质量分别为 6 和 9。该结果说明首次静态响应避免了压缩成本，不代表 API 或真实网络的端到端吞吐提升。

## 镜像构建与运行

```sh
docker buildx build --platform linux/amd64 --load -t mina:local .
bun run check:image

# 可选的 bytecode 镜像
docker buildx build --platform linux/amd64 --build-arg MINA_BUILD_BYTECODE=true --load -t mina:bytecode .

# 只导出二进制，无须在宿主机安装 Bun 或项目依赖
docker buildx build --platform linux/amd64 --target binary --output type=local,dest=dist/linux-x64 .

docker run --rm --name mina \
  --read-only --tmpfs /tmp:rw,nosuid,nodev,size=1g \
  --cap-drop=ALL --security-opt=no-new-privileges \
  --stop-timeout 60 \
  --env-file /secure/mina-runtime.env \
  -p 3000:3000 mina:local
```

运行身份为 `10001:10001`，二进制由 root 拥有且不可被服务用户改写。`/tmp` 用于媒体处理，应按最大文件和并发调整容量。关闭容器时预留至少 `MINA_SHUTDOWN_GRACE_SECONDS + 10` 秒，默认建议 60 秒。镜像健康检查调用二进制的 `--healthcheck`，无需额外 HTTP 客户端。

配置来自运行时环境变量。也可挂载仅 UID 10001 可读的 secret 文件，并设置 `MINA_ENV_FILE=/run/secrets/mina.env`；已有环境变量优先，指定文件无法读取时启动失败。生产模式不会自动读取仓库或工作目录中的 `.env`。`MINA_WEB_DIST_DIR` 和 `MINA_SCALAR_BUNDLE_PATH` 是可选的显式资源覆盖，默认使用嵌入资源。

Dockerfile 支持 amd64/arm64 交叉编译。发布 CI 当前只发布并测试 `linux/amd64`；增加 arm64 发布前须在对应原生 runner 或 QEMU 中执行同样的验证，不能把交叉编译成功视为运行验证通过。

## 数据库升级

升级作为发布前的独立操作运行，先备份、按现有上线记录停写或停服务，再执行对应命令。二进制只分派既有 CLI，不猜测十多个历史升级脚本的执行顺序，也不自动运行它们。

```sh
docker run --rm mina:local migrate --help
docker run --rm --env-file /secure/mina-runtime.env mina:local migrate db:upgrade:system-settings
docker run --rm --env-file /secure/mina-runtime.env mina:local migrate db:sync:knowledge

# 蘑菇云访问链接与邀请功能：发布新版前执行，新增 users.mogu_invite_code
docker run --rm --env-file /secure/mina-runtime.env mina:local migrate db:upgrade:mogu-referral

# 既有参数原样传给对应升级脚本
docker run --rm --env-file /secure/mina-runtime.env mina:local migrate db:upgrade:attachment-texts --backfill-chat --writers-stopped
```

统一入口要求显式提供 `MINA_DATABASE_URL`，避免误连默认数据库；知识库 seed 的 `--dry-run` 除外。SQL 资源从二进制内读取。`db:push`、`db:generate`、`db:reset`、`db:drop`、Studio 等开发工具不放进运行镜像。

源码部署可在 `apps/api` 执行 `bun run db:upgrade:mogu-referral`；该升级可重复运行，仅增加一个可空字段，不改变已有邀请关系。全局蘑菇云链接与默认邀请码保存在现有 `system_settings` 表的 `ai.mogu.referral` 配置中。

**首次初始化数据库仍使用现有 schema 发布流程。** 仓库当前没有已提交的 Drizzle 版本迁移目录；把运行方式换成二进制并不会自动生成安全的历史迁移。需要新建数据库时，在受控源码构建环境执行现有初始化流程，或先建立并审阅版本化 SQL 迁移。`migrate db:sync:knowledge` 只安装已有表上的规则，不能代替完整 schema 初始化。

## 验证与 CI

`check:binary` 把程序复制到临时目录，在无项目依赖的工作目录运行，用干扰用 `.env` 和 `bunfig.toml` 检测自动加载；子进程仅获得合成配置，不继承开发数据库或 provider 密钥。检查首页、chunk、压缩内容一致性、HEAD、缓存、SPA fallback、Scalar、非法路径、健康接口、未认证 WebSocket 拒绝，以及 SIGTERM 正常退出。

`check:image` 额外验证 UID、FFmpeg、只读根文件系统、PATH 中无独立 Bun/Node/npm CLI，以及导出的运行文件系统中无 `.ts`、`.tsx`、`.map`、`.env` 或 `node_modules`，并限制 `/app` 只有一个程序文件。该文件检查不意味着嵌入的 Bun CLI 能力被禁用，见下文保护边界。

使用显式的 **临时测试数据库**可增加真实 WebSocket 升级和二进制 SQL 迁移测试。测试创建独立随机 schema，结束后删除；测试管理员需要安装 pgvector 的权限。

```sh
# 本地完全隔离网络和临时 PostgreSQL
python3 scripts/test-offline.py --script scripts/docker/smoke.ts --binary dist/mina-server

# Linux 容器与测试 PostgreSQL 共享宿主网络，仅用于此 smoke test
MINA_POSTGRES_TEST_DATABASE_URL=postgres://mina_test:mina_test@localhost:5432/mina_test \
  bun --no-env-file scripts/docker/smoke.ts --image mina:local --host-network
```

默认 smoke 不开短信，阿里云 SDK 不会被构造。加 `--auth-providers` 会用合成凭据开启短信登录、注册和阿里云验证码，确认这些客户端在二进制里能构造、服务能启动且 `/api/auth/config` 报告已启用；凭据是假的，不发出任何真实请求。发布工作流两种都跑。

```sh
python3 scripts/test-offline.py --script scripts/docker/smoke.ts --binary dist/mina-server --auth-providers
```

`aliyun-sms.bundle.test.ts` 把阿里云适配器按普通 ESM bundle、standalone 和 bytecode 三种形式构建，用本机回环服务走完发短信和校验验证码。阿里云 SDK 是带 `exports.default` 的 CommonJS 包，Bun 打包时 `import X from` 可能拿到整个 exports 对象，运行时报 `Object is not a constructor`，源码运行和单元测试都发现不了；因此适配器用 `require(...).default` 显式取类。引入同类 SDK 时照此处理，并补一个打包后运行的测试。

`/api/health/ready` 的现有语义是进程是否接收请求、是否正在排空，**不检查 PostgreSQL、S3 或 AI provider 的可用性**。

发布工作流先 `load` 镜像并完成带 PostgreSQL 的 smoke test，再推送镜像、附加 SBOM 和 `provenance: mode=max`，最后通过 GitHub OIDC 对镜像 digest 执行 Cosign keyless 签名。PR 只构建和验证。缓存使用新的 `binary-image` scope 与 `mode=min`；旧的源码构建缓存不会因此自动删除，需在仓库的 Actions cache 管理中清理旧记录。构建参数和证明材料里不得放密钥。

SBOM 额外扫描 `deps` 构建阶段，以记录编译前的 JavaScript 依赖；只扫描最终 ELF 和系统包无法完整识别嵌入的 npm 组件。该清单包含构建依赖，不能把所有条目都理解成生产运行时依赖。

## 保护边界

最终镜像不分发原始 TypeScript/TSX、独立前端构建目录、node_modules、source map 和环境文件，但二进制包含可执行的 JavaScript 与必要字符串。Bun 编译和 bytecode **不提供加密**；提示词、路由和错误文本仍可能被提取。浏览器必须收到前端 JS/CSS，因此无法向使用者隐藏前端实现。真正不能交付的算法、提示词或密钥应保留在不交付的远程服务中。

对拿到镜像的人，前端产物可通过浏览器或资源提取读取，格式化即可分析；后端打包代码需要先定位、提取，再梳理压缩变量、合并模块及依赖，人工阅读比原始 TypeScript 困难，但仍属于 JavaScript 分析，不能按原生机器码逆向的难度估计。准确还原原始类型、注释、文件拆分和变量名通常无法保证。开启 bytecode 不改变这一保护边界；本次普通与 bytecode 产物均能直接检索到数据库配置名、迁移命令说明、SQL 函数名及使用 JavaScript Unicode 转义表示的提示词片段；这种转义可直接解码，不是加密。

Bun 官方支持通过 `BUN_BE_BUN=1` 让 standalone executable 忽略应用入口，作为完整 Bun CLI 运行；本机执行 `BUN_BE_BUN=1 dist/mina-server --version` 实测返回 `1.4.3`。因此，最终镜像没有独立的 Bun 安装或 `bun` 命令，不等于移除了执行脚本、构建或包管理能力；应用入口中的环境变量过滤也无法阻止这个先于入口执行的分支。不要把这一构建形式当成禁止执行任意脚本的安全边界。

不再额外分发源码和 node_modules 减少应用文件暴露及镜像体积，固定非 root 用户和只读运行限制可写范围；SBOM、构建证明和签名用于追溯与完整性验证。这些措施不能替代漏洞修复、访问控制及运行时密钥管理。

## 官方依据

- [Bun 1.4.3 Release](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.3)
- [Bun standalone executables / embedded assets](https://bun.com/docs/bundler/executables)
- [Bun 1.4.1 的启动和运行时变化](https://bun.com/blog/bun-v1.4.1)
- [Docker multi-stage builds](https://docs.docker.com/build/building/multi-stage/)
- [Docker test before push](https://docs.docker.com/build/ci/github-actions/test-before-push/)
- [Docker attestations](https://docs.docker.com/build/ci/github-actions/attestations/)
- [Cosign GitHub installer / OIDC](https://github.com/sigstore/cosign-installer)

## 本次验证记录（2026-10-11）

- Bun 1.4.3 的完整 monorepo 构建、二进制脚本类型检查、冻结锁文件安装、Docker workspace 检查和 actionlint 均通过。
- 普通和 bytecode 二进制均通过独立目录运行、真实测试数据库 WebSocket 握手、嵌入 SQL 同步与退出测试。显式 secret 文件的读取及非法数据库配置拒绝也已测试。
- 实际完成 `linux/amd64` 多阶段镜像构建；容器以 UID 10001、只读根文件系统、移除 capabilities 的设置通过完整 smoke test，FFmpeg 可运行，运行文件系统扫描通过。
- 使用默认 Bun 1.4.3 在离线网络和临时 PostgreSQL 中执行 API、Web 与 contracts 回归：3,047 个测试，3,042 通过、5 跳过、0 失败。此前在 Bun 1.3.11 也存在的 6 个失败来自过期断言：步骤总用量应包含路由调用、分集生成应分别检查对应的已采用细纲、画布重制位置应遵循当前间距；已修正测试，未改变这些业务规则。
- 默认本机 Bun 与 bunx 已升级为 1.4.3；管理端 Playwright 浏览器集成 32/32 通过。
- 本机离线测试入口已显式使用 UTF-8 并安装 pgvector，避免默认 SQL_ASCII 导致中文字符偏移错误或扩展缺失导致误报。
- SBOM/provenance/Cosign 已接入发布工作流；远程镜像发布与签名结果以对应提交的 GitHub Actions 记录为准。工作流不部署生产环境。
