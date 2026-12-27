# 云端部署说明

`Dockerfile` 产出四个镜像，都以 uid 1000 运行，只含打包后的入口，不含依赖目录、测试和密钥。`compose.yaml` 只用于本机验证。

## 镜像

构建上下文是仓库根目录，放行的文件列在 `Dockerfile.dockerignore`。

```sh
for target in api gateway worker migrate; do
  docker build -f cloud/deploy/Dockerfile --target "$target" -t "hua-cloud-$target" .
done
```

| 目标 | 作用 | 端口 | 实例数 |
|---|---|---:|---|
| `migrate` | 依次执行 API 与网关的数据库迁移，成功后以 0 退出；也用于配置检查和运营命令 | 无 | 每次发布运行一次，不要并行运行 |
| `api` | 账号、会员、订单、余额接口与浏览器登录页 | 3100 | 初始 2 |
| `gateway` | AI 网关 | 3101 | 初始 2，按并发连接数扩容 |
| `worker` | 查单、关单、月度发放与到期 | 3102，仅健康检查 | **至少 1**，可以多个 |

基础镜像按摘要固定，依赖按 `pnpm-lock.yaml` 安装，同一提交重复构建得到相同的程序文件。`local` 目标含假渠道，禁止推送或部署。

## 环境变量

密钥从部署环境的密钥管理注入，不写进镜像、仓库或命令行。变量缺失或无效时进程启动失败，错误只给出变量名。部署前先运行[配置检查](#配置检查)。

| 变量 | 用于 | 必填 | 密钥 | 用途 |
|---|---|---|---|---|
| `HUA_CLOUD_ENV` | api、gateway、worker | 是 | 否 | 环境名：`development`、`staging` 或 `production`，见[预发布与正式环境](#预发布与正式环境) |
| `HUA_CLOUD_DATABASE_URL` | 全部 | 是 | 是 | PostgreSQL 16 连接串，各服务使用同一个数据库 |
| `HUA_CLOUD_REDIS_URL` | api、gateway | 是 | 是 | Redis 7 连接串，用于限流与并发 |
| `HUA_CLOUD_JWT_SECRET` | api、gateway | 是 | 是 | 访问令牌签名密钥，至少 32 字节，两个服务必须相同 |
| `HUA_CLOUD_PUBLIC_URL` | api、gateway、worker | 是 | 否 | API 的公网地址，开发环境的本机回环地址以外必须是 HTTPS。支付通知地址由它生成 |
| `HUA_CLOUD_ISSUER` | api、gateway | 否 | 否 | 令牌签发者，两个服务必须相同 |
| `HUA_CLOUD_AUDIENCE` | api、gateway | 否 | 否 | 令牌受众，默认 `hua-desktop`，两个服务必须相同 |
| `HUA_CLOUD_PAYMENT_KEYS` | api、worker | worker 必填 | 是 | 加密支付渠道配置，两个服务必须相同。api 不设置时不提供下单和支付通知 |
| `HUA_CLOUD_ENTITLEMENT_KEYS` | api、密钥脚本 | 否 | 是 | 加密权益签名私钥。不设置时不提供 `GET /v1/entitlements` |
| `HUA_CLOUD_CHANNEL_KEYS` | gateway、配置渠道的运营命令 | 写入启用渠道时必填 | 是 | 加密模型渠道凭据，网关保留在途任务引用的旧版本 |
| `HUA_CLOUD_GATEWAY_CONFIG` | gateway | 是 | 否 | 模型、准入档位与限额，见[网关配置](#网关配置) |
| `HUA_CLOUD_TEMP_BUCKET` | gateway、worker | 媒体必填 | 是 | 两个进程使用同一个[临时桶](#临时桶与数据保留)。不设置时 worker 不删除对象 |
| `HUA_CLOUD_WORKER_TOKEN` | gateway、worker | 媒体必填 | 是 | 两端相同的随机令牌，至少 32 个字符，不含空白 |
| `HUA_CLOUD_GATEWAY_URL` | worker | 媒体必填 | 否 | 网关内网 HTTPS 地址。与令牌一起设置或一起省略 |
| `HUA_CLOUD_TRUSTED_PROXIES` | api、gateway | 否 | 否 | 可信反向代理的地址或 CIDR 网段，逗号分隔，见[客户端地址](#客户端地址)。api 与 gateway 经过同一组代理时填相同的值 |
| `HUA_CLOUD_API_HOST`、`HUA_CLOUD_GATEWAY_HOST`、`HUA_CLOUD_WORKER_HOST` | 对应服务 | 否 | 否 | 监听地址，默认 `0.0.0.0` |
| `HUA_CLOUD_API_PORT`、`HUA_CLOUD_GATEWAY_PORT`、`HUA_CLOUD_WORKER_PORT` | 对应服务 | 否 | 否 | 监听端口，默认见上表 |
| `HUA_CLOUD_HOLD_REVIEW_MS` | worker | 否 | 否 | 已发送但结果未知的调用进入人工核查时告警。核查时长为 1 至 86400000 的整数毫秒，默认 86400000，冻结总时长上限为 24 小时 |
| `HUA_CLOUD_API_DRAIN_MS`、`HUA_CLOUD_GATEWAY_DRAIN_MS`、`HUA_CLOUD_WORKER_DRAIN_MS` | 对应服务 | 否 | 否 | 停止时等待在途工作的最长毫秒数，默认 30000 |

三个 `*_KEYS` 的格式相同：`{"active":"<版本>","keys":{"<版本>":"<32 字节的 base64>"}}`。各用不同的密钥。轮换时加入新版本并改 `active`，旧版本保留到没有数据使用它为止。

### 预发布与正式环境

`staging` 与 `production` 在启动时拒绝以下设置，`development` 不检查：

- `LOCAL_FAKES_URL`、`LOCAL_SMS_SECRET`，它们只用于本机的假短信、假支付和假模型。
- `HUA_CLOUD_DATABASE_URL`、`HUA_CLOUD_REDIS_URL`、`HUA_CLOUD_ISSUER`、`HUA_CLOUD_ALERT_WEBHOOK_URL`、`HUA_CLOUD_GATEWAY_URL` 和临时桶 `endpoint` 指向本机：回环地址、`0.0.0.0`、`localhost`，没有主机名或本地套接字。连接数据库的本机代理也会被拒绝。内网地址可以使用。
- `HUA_CLOUD_PUBLIC_URL` 和临时桶 `public_url` 不是公开的 HTTPS 地址：私有、链路本地或保留网段，单段主机名，`.local`、`.internal`、`.lan`、`.home.arpa`、`.test`、`.invalid` 等后缀，或带账号、查询串、片段。`HUA_CLOUD_PUBLIC_URL` 还不能带路径。检查只看地址本身，不解析 DNS。

`production` 另外不使用 `environment` 为 `sandbox` 的支付宝渠道：写入时拒绝，库中已有的按渠道不可用处理。`staging` 可以用沙箱渠道验证支付。

### 桌面端媒体来源

打包前在 `apps/desktop/packaging/cloud-environments.json` 的目标环境填写 `mediaOrigins`，例如 `["https://bucket.oss.example.com"]`。列出临时桶预签名上传和产物下载地址实际使用的全部 HTTPS origin，含非默认端口。不要填写路径、通配符、签名参数或存储凭据。除 `none` 外，列表缺失或为空会阻止打包。安装包只信任随包配置。切换桶域名前先发布包含新旧来源的客户端。

开发时可设置 `HUA_MEDIA_ORIGINS='["http://127.0.0.1:9000"]'`，端口需与本机签名地址一致。目录制品来源单独配置。

### 客户端地址

api 与 gateway 按客户端地址限制频率。`HUA_CLOUD_TRUSTED_PROXIES` 为空时使用连接地址，`X-Forwarded-For` 不起作用。经过七层负载均衡时，把它和其他反向代理到达服务时使用的网段填进去，例如 `10.0.0.0/24,fd00:1::/64`。

连接来自这些网段时，服务从 `X-Forwarded-For` 末尾向前取第一个不在网段内的地址；其他来源的该请求头一律忽略。代理必须把客户端地址追加到该请求头末尾，只写地址，不带端口。网段只填代理实际使用的范围：范围内的任何主机都能指定客户端地址。前缀长度 0 视为无效。

### 配置检查

部署前用要注入的环境运行，不连接任何服务：

```sh
docker run --rm --env-file <环境文件> hua-cloud-migrate bun cloud/worker/src/check-config.js
```

末尾加 `api`、`gateway` 或 `worker` 只检查指定进程，各进程使用不同环境时分别检查。每行给出进程、变量名和 `missing` 或 `invalid`，不输出值；`HUA_CLOUD_GATEWAY_CONFIG` 与 `HUA_CLOUD_TEMP_BUCKET` 精确到字段。全部通过时退出码为 0，有问题时为 1。数据库与 Redis 连接串按客户端的解析规则检查，启动时同样报出变量名；密码里的 `%` 等字符需做百分号编码。

### 网关配置

`HUA_CLOUD_GATEWAY_CONFIG` 是一段 JSON，只有 `llm` 必填。

```json
{
  "llm": {
    "<逻辑模型>": {
      "provider": "<价格规则中的厂商名>",
      "context_tokens": 128000,
      "overhead_tokens": 1000,
      "tiers": { "<会员档位>": 0 },
      "images": { "tokens_per_image": 1600, "max_images": 10, "max_edge": 4096, "max_bytes": 5242880 }
    }
  }
}
```

- `tiers` 列出可以调用该模型的档位及排队优先级，数值大的先执行。没有列出的档位返回 403，包括 `free`。
- `images` 省略时，该模型不接受图片。
- 每个网关实例的提交和轮询共用一个转存队列。`delivery.concurrency` 默认 2，`delivery.max_bytes` 默认 134217728。每个任务逐份解码，同时最多占用一个临时文件。修改配置时同步设置 Compose 的 `/tmp` tmpfs 上限为单文件上限（按页向上取整）乘以并发数，默认 128 MiB × 2 = 256 MiB。
- 容器内存预算还需加上网关和对话请求的常驻开销，以及并发数乘以单次转存的下载、回读缓冲与 FFmpeg 解码工作集。按最大分辨率压测峰值后留出余量，内存紧张时降低并发。临时空间不足时保持冻结，校验完成后才结算。
- 可选项及默认值：`concurrency` 200（全部实例合计）、`channel_concurrency` 50（每个渠道）、`queue` `{"max_waiters":200,"max_wait_ms":10000}`、`rate_limits` 每分钟账号 60、设备 60、IP 600、`retry_window_ms` 86400000、`stream` `{"first_chunk_ms":120000,"idle_ms":120000,"total_ms":1800000,"drain_ms":30000}`。
- `first_chunk_ms` 与 `idle_ms` 不能超过 240000。负载均衡的空闲超时要大于这两个值，并关闭对 `text/event-stream` 的缓冲。

### 图片与视频

在 `HUA_CLOUD_GATEWAY_CONFIG` 中增加以下两个字段，保留原有的 `llm`。示例价格按图片尺寸和视频分辨率区分，`spec` 要覆盖价格规则使用的全部参数，统一单价时可省略。填入厂商实际交付文件的 HTTPS 来源，只写协议、主机和非默认端口，不带路径或末尾斜线。

```json
{
  "media": {
    "image/volcengine/doubao-seedream-5-0-pro-260628": {
      "provider": "ark", "tiers": { "studio": 0 }, "max": 17, "spec": { "size": ["2K"] }
    },
    "video/volcengine/doubao-seedance-2-0-260128": {
      "provider": "ark", "tiers": { "studio": 0 }, "max": 15, "spec": { "resolution": ["720p", "1080p"] }
    }
  },
  "delivery": { "origins": ["https://outputs.example.com"] }
}
```

- 网关支持 Seedream 5.0 Pro、5.5 和 Seedance 调用器声明的模型键。`max` 为最大图片张数（含分层）或最大视频秒数，自动时长按上限冻结。Seedream 5.0 Pro 分层最多返回 17 张，5.5 最多返回 100 张。转存和重启恢复都按该任务冻结时记录的张数校验。配置对应档位的 `images` 或 `milliseconds` 价格。每个模型默认最多 14 个输入槽，每份 32 MiB，可用 `max_inputs` 和 `max_input_bytes` 调整。
- 配置启用的 `volcengine-ark` 渠道，在 `gateway.ai_model_capabilities` 中关联模型，按渠道能力填写 `inputs`。发布签名目录前，在 gateway 镜像中运行 `bun cloud/gateway/src/index.js models`。输出的 `models` 数组仅用于按 ID 筛选待发布条目。签名目录中的每项都要保留 `id`、`name` 和 `kind`，不能直接发布命令输出。渠道变更后重新生成并发布。缺少渠道、临时桶、令牌或交付来源时，清单排除相应媒体模型，旧客户端的新请求在冻结前返回 503 和具体原因，对话仍可用。
- 只允许 worker 从内网访问 `POST /internal/media/tasks/:id/advance`。先部署网关和 worker，确认令牌、地址及桶配置一致再开放渠道。worker 按租约轮询和处理取消，网关校验转存文件后结算。下线前先停止新提交，等在途任务和补取窗口结束再撤销桶、来源和内部访问权限。

### 临时桶与数据保留

`HUA_CLOUD_TEMP_BUCKET` 是一段 JSON：

```json
{
  "endpoint": "https://<S3 兼容端点>",
  "public_url": "https://<桌面端与厂商访问桶的地址>",
  "bucket": "<私有桶>",
  "region": "<地域>",
  "access_key_id": "<访问密钥 ID>",
  "secret_access_key": "<访问密钥>"
}
```

可选项及默认值：`virtual_hosted_style` `false`、`timeout_ms` 30000（最大 60000）。

worker 约每分钟删除一次到期的临时对象，到期后留 5 分钟余量。删除失败 5 分钟后重试，超过到期时间 1 小时仍失败则发 `cleanup` 运维告警。调用与任务记录创建满 18 个月后删除，临时对象没有确认删除的任务记录保留。桶上另配生命周期规则作兜底，删除创建超过 14 天的 `gateway/` 对象：输入在任务结束前和结束后 24 小时内、产物在交付后 72 小时内需要保留，期限不能短于这些窗口。

## 健康检查与停止

三个服务都提供以下接口，不需要登录，也不返回原因。不要对公网开放。

| 路径 | 含义 | 用途 |
|---|---|---|
| `GET /health` | 进程能响应 | 存活检查，失败则重启 |
| `GET /ready` | api、gateway 能访问 PostgreSQL 与 Redis，worker 最近一轮访问数据库成功 | 就绪检查，失败则不分配流量，不要重启 |

镜像内置的 `HEALTHCHECK` 使用 `/health`。

收到 SIGTERM 或 SIGINT 后，进程立即关闭监听和空闲连接，等在途请求结束，再断开数据库并以 0 退出。网关还会等客户端已离开的对话完成计费，worker 会做完当前一批。超过 `*_DRAIN_MS` 时强制断开并退出，未完成的对话保留冻结等待对账，worker 的工作由其他实例在租约过期后接手。

编排平台的停止宽限期要比 `*_DRAIN_MS` 至少长 10 秒。对话最长可持续 `stream.total_ms`，要完全不中断对话，需要把网关的两个时间都设到它以上。先从负载均衡摘除实例，再发停止信号。

## 发布

1. 确认 PostgreSQL、Redis 可用，并完成数据库备份。首次发布需要能创建 `btree_gist` 扩展的数据库角色。
2. 对目标环境运行[配置检查](#配置检查)，全部通过后运行 `migrate`。退出码不是 0 就停止发布，旧版本继续服务，不要启动新版本。API 与网关的迁移各在一个事务内，失败的一方整体回滚，修复后重新运行即可，已完成的部分会跳过。
3. 更新 `worker`、`api`、`gateway`，每次更新一部分实例，等新实例 `/ready` 返回 200 再继续。
4. 首次启用权益签发时，在 `migrate` 镜像中运行 `bun cloud/api/src/scripts/entitlement-keys.js stage`，之后的步骤见 [API 说明](../api/README.md#权益签发)。

## 运营配置

在服务器上完成两个数据库迁移后，用 `migrate` 镜像运行以下命令。源码下可把 `bun cloud/api/src/scripts/ops.js` 换成 `pnpm --filter @hua/cloud-api db:ops`。配置命令需要 `HUA_CLOUD_ENV` 和 `HUA_CLOUD_DATABASE_URL`。只给有运营权限的操作者开放执行环境。

复制[示例配置](ops.example.json)，由产品负责人将每处价格占位改为十进制整数字符串。商品以分计价，规则按每 `unit` 个计量单位收取 `unit_price` 额度。示例中的权益、渠道 UUID、模型与厂商地址也要换成实际值。逻辑模型、厂商和准入档位与[网关配置](#网关配置)保持一致。支付渠道另用 [db:ops put](../api/README.md#支付渠道) 配置。

```sh
bun cloud/api/src/scripts/ops.js config show
bun cloud/api/src/scripts/ops.js config check /config/ops.json /run/secrets/channels.json
bun cloud/api/src/scripts/ops.js config apply /config/ops.json - < /run/secrets/channels.json
```

- `show` 输出当前版本、商品、规则、渠道和已签名的模型清单。按清单的 `url` 下载公开模型列表。
- `check` 打印差异，运行写入校验和签名后回滚，不上传制品，不检查存储桶写权限。`apply` 重新读取当前版本，打印差异后直接执行。两次执行间若有人改过配置，以应用时的差异为准。数据库写入和逐项审计一起提交，失败一起回滚。上传后提交失败可能留下未发布的按摘要命名的对象。
- 只更新列出的商品、规则和渠道，每一项填写完整。重复应用输出空差异。商品下架用 `enabled: false`，价格规则到期填 `ends_at`。改价保留旧版，已下单和已冻结的交易沿用原快照。
- 渠道用固定的小写 UUID，`models` 中可按模型指定别名和权重。渠道密钥文件是从公开版本名 `key_ref` 到厂商密钥字符串的 JSON 对象。最后一个参数为 `-` 时从标准输入读取。新增或改动启用的渠道时，提供该文件及网关同款 `HUA_CLOUD_CHANNEL_KEYS`。轮换时更换 `key_ref` 并提供新密钥，仅改变密钥文件不会触发写入。停用时把该 UUID 的值替换成 `{"enabled":false}`，无需密钥，旧任务仍按原版本查询。密钥文件只读挂载，不写入公开配置。
- 顶层 `models` 是完整公开目录，省略时保留上一版，空数组发布空目录。只允许 `id`、`name` 和 `kind`（`llm`、`image`、`video`）。内容变化时需要 `HUA_CLOUD_CATALOG_FILE` 指向独立的受限 JSON 文件，包含发布桶公网前缀 `public_url`、客户端已信任的 `kid`、独立于权益密钥的 Ed25519 PKCS#8 DER 私钥的 Base64 字符串 `private_key` 和 `storage` 对象。后者填写 `endpoint`、`region`、`bucket`、`accessKeyId`、`secretAccessKey`，OSS 另设 `virtualHostedStyle: true`。发布后通过 `GET /v1/catalog/latest?kinds=models&since=0` 检查清单。

## 回滚

1. 把 `gateway`、`api`、`worker` 换回上一版本的镜像，同样等 `/ready` 成功。
2. 不回滚数据库。没有反向迁移，迁移必须兼容上一版本的代码，见[云端架构 §7](../../hua/docs/10-cloud-architecture.md#7-环境与发布)。
3. 环境变量随镜像版本一起回退，但保留新加入的密钥版本，否则用它加密的数据无法读取。
4. 迁移造成数据错误时，停止全部服务，再从备份恢复。恢复会丢失之后的付款与扣费记录，须逐笔与支付渠道核对。

## 本机运行

需要 Docker Compose。镜像在本机构建，端口只绑定 127.0.0.1。

```sh
docker compose -f cloud/deploy/compose.yaml up --build --wait
docker compose -f cloud/deploy/compose.yaml run --rm smoke
docker compose -f cloud/deploy/compose.yaml down --volumes
```

`docker compose -f cloud/deploy/compose.yaml run --rm --build check-config` 用本机环境运行配置检查。

`HUA_LOCAL_API_PORT`、`HUA_LOCAL_GATEWAY_PORT` 可更换本机端口。`smoke` 依次完成短信注册、购买、支付通知、worker 查单、对话计费和对象存储读写，任何一步失败都以非 0 退出。只想确认环境可用时用下面的冒烟脚本，以上命令用于手工调试。

验证停止时不中断对话：运行 `docker compose -f cloud/deploy/compose.yaml run --rm smoke bun smoke.js drain`，输出 `streaming` 后在另一个终端执行 `docker compose -f cloud/deploy/compose.yaml stop gateway`。

gateway、worker、migrate 使用正式镜像，启动时加载 `cloud/gateway/local/fetch.ts`，把发往支付沙箱和模型厂商的请求转给假渠道。api 使用 `local` 镜像中的入口，与正式入口只差短信。

本机对象存储是 versitygw，与阿里云 OSS 有以下差异，部署到 OSS 前要用真实存储桶重新验证：

- versitygw 使用路径形式的地址，OSS 要求存储桶在域名中，即 `virtualHostedStyle: true`。
- versitygw 会拒绝类型或大小与签名不符的上传，但不核对签名地址中的 SHA-256，内容不同也返回 200。不要依赖存储端核对，网关使用输入前自己核对摘要。
- 本机走 HTTP，没有 CDN、生命周期规则和存储桶权限策略。

### 冒烟脚本

```sh
bash cloud/deploy/smoke.sh
```

需要 Docker Compose 2.24 或更高版本。一条命令依次完成：

1. 构建镜像，启动，执行迁移。seed 用运营命令预检、应用和重复应用配置，配置模拟支付渠道，等全部服务就绪。
2. 主流程：短信注册（假手机）、下单、假渠道付款、发放额度、查询余额、网关对话（模拟厂商）、结算后核对余额，以及模型目录摘要核对和对象存储读写。
3. 重启：依次停启 `api`、`gateway`、`worker`，每次都留一个未支付订单和一个持有冻结的进行中回答。重启后订单只发放一次，冻结只扣费一次，重复的支付通知和重复的请求不改变余额。
4. 媒体恢复：暂停 worker，上传参考图，向模拟厂商各提交一次图片和视频。在冒烟专用数据库中，用仅针对本次图片任务的临时约束让首次结算回滚，保留已校验的图片。视频保留厂商任务 ID。确认共冻结 13 点后重启网关并启动 worker，按原键查询、重复提交，再按任务 ID 下载并逐字节核对。每项只有一次冻结和一次厂商提交，图片扣 7 点，视频按 4123 毫秒扣 5 点，最终余额 114868 点，无剩余冻结。
5. 每日对账：调用 worker 的每日任务（按次日 00:21 UTC 触发，当天数据才到期），结果必须无差异。
6. 删除本次的容器、数据卷、网络和镜像标签。构建缓存和基础镜像保留。

全部成功时退出码为 0。任何一步失败、或按 Ctrl-C 中断时返回非 0，同样清理环境，各步骤与各服务的日志留在 `cloud/deploy/smoke-logs/<运行编号>/`，查完自行删除。每次运行使用独立的 compose 项目和镜像标签，不发布任何端口，可以并行运行，也不影响上面手工启动的环境。

重启步骤发 SIGTERM，与发布时的停启一致。它不覆盖进程被强制杀死：网关在回答中途被杀时，冻结保持 `held`，到期后进入人工核查，不会自动结算或释放。

#### 内存与耗时

`compose.smoke.yaml` 限制每个容器的内存，超出时容器被杀，冒烟失败，`containers.txt` 中 `oom_killed=true`。下表是 16 核、25 GiB 的开发机上实测的峰值，脚本每次运行也会打印。`migrate`、`seed`、`smoke` 运行时间短，没有单独测量。

| 容器 | 峰值（MiB） | 上限（MiB） |
|---|---:|---:|
| `postgres` | 98–112 | 256 |
| `redis` | 9–13 | 128 |
| `storage` | 18–19 | 128 |
| `fakes` | 11 | 128 |
| `api` | 39–41 | 256 |
| `gateway` | 34–36 | 256 |
| `worker` | 24–25 | 256 |
| `migrate`、`seed`、`smoke` | 未测 | 256 |

- 内存：构建步骤不受上述限制。从空缓存运行一遍，Docker 守护进程与全部容器的匿名内存峰值合计约 0.9 GiB（不含页缓存）。建议至少留 2 GiB 可用内存。
- 耗时：从空缓存、未拉取基础镜像开始约 3 分钟（取决于网络）；有缓存时约 1 分半。
- 磁盘：基础镜像与构建缓存合计约 2 GB。

## 已知限制

- 正式 api 入口没有短信渠道，也没有注册入口，只能用预先写入数据库的账号密码登录。
- 运营配置只提供[服务器命令](#运营配置)，没有管理网页。
