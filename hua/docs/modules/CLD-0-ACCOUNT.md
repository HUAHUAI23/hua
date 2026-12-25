# 模块规格：CLD-0 桌面账号

- 负责人：E1
- 评审人：B0；实现 PR 由 E2 互审
- 状态：草稿
- 里程碑：M0
- 相关：Issue #69、[云端架构](../10-cloud-architecture.md#4-关键流程)、[数据归属](../09-data-placement.md#3-本地的存储介质)、[ADR-0006](../adr/0006-byok-keychain-no-fallback.md)

## 1. 职责与边界

本模块让桌面用户通过系统浏览器授权登录，查看账号与会员档位，并退出当前账号。M0 仅显示服务端返回的 `membership.tier`，不据此授予功能，也不提供订阅、支付、余额、用量或云空间页面。

账号令牌只由 Host 持有。Renderer 只收到用户 id、显示名、档位、登录阶段和可本地化的错误类别。访问令牌只保留在 Host 内存，刷新令牌只写入系统钥匙串；二者都不写入数据库、配置、日志、Session 或 Renderer。

桌面主进程拥有 Electron `safeStorage` 与自定义协议入口。Host 通过受限的私有 IPC 请求主进程加密、解密、删除刷新令牌、打开验证网页并接收授权回调。账号服务拥有 HTTP 流程、PKCE verifier 和业务状态，不能直接调用 Electron API。

## 2. 包与角色

| 包或模块 | 角色 | 服务或位置 |
|---|---|---|
| `@hua/account` | Host 服务定义与实现 | `ctx.huaAccount` |
| `@hua/account-platform` | Desktop Host 的 IPC 客户端与服务 provider | `ctx.huaAccountPlatform` |
| `apps/desktop` | `safeStorage`、系统浏览器与 `hua://auth/callback` 的主进程 provider | 主进程私有 IPC；密文位于 `$HUA_HOME/account-refresh-token.enc` |
| `@hua/ui-account` | Client consumer | Settings 的 `account` section |

`@hua/account` 依赖 `@hua/db` 的稳定设备 id。Desktop profile 必须先装配 `@hua/account-platform` provider，再装配 `@hua/account`；浏览器 profile 不装配此 Host 插件。

## 3. 服务接口

```ts
export type AccountPhase = 'loading' | 'signed-out' | 'authorizing' | 'signed-in' | 'offline' | 'error'

export interface AccountSnapshot {
  readonly phase: AccountPhase
  readonly user: { readonly id: string; readonly displayName: string } | null
  readonly accountId: string | null
  readonly tier: string | null
  readonly login: { readonly id: string; readonly userCode: string; readonly verifyUrl: string; readonly expiresAt: number } | null
  readonly error: 'network' | 'protocol' | 'keychain' | 'expired' | null
}

export interface HuaAccount {
  getState(): AccountSnapshot
  startSignIn(): Promise<AccountSnapshot>
  cancelSignIn(id: string): Promise<AccountSnapshot>
  retry(): Promise<AccountSnapshot>
  signOut(): Promise<AccountSnapshot>
  watch(signal: AbortSignal): AsyncIterable<AccountSnapshot>
}
```

`startSignIn()` 只创建一次登录尝试、向 `/v1/auth/device` 申请设备授权、把 `user_code` 附加到 `verify_url` 并请求主进程打开系统浏览器，随后立即返回不含令牌的尝试状态。Host 在后台等待来自本应用 `hua://auth/callback?code=…` 的授权码，使用一次性 code 和 PKCE verifier 调用 `/v1/auth/token`，保存轮换令牌后请求 `/v1/me` 并发布已登录状态。

`cancelSignIn(id)` 只取消与当前 id 相同的等待尝试；取消后不交换迟到的授权码。若取消发生在令牌兑换后，Host 会清理已保存的令牌并吊销该会话，完成清理前不会启动新的授权尝试；钥匙串清理失败时发布 `keychain` 错误。`retry()` 在本地有刷新令牌时执行一次 refresh 轮换与 `/v1/me` 读取，在无刷新令牌时启动新的状态读取，不自动创建重复授权尝试。

`signOut()` 先清除 Host 内存令牌，再删除钥匙串刷新令牌；仅在本地删除成功后，以 best-effort 方式调用 `POST /v1/auth/logout`。服务端调用失败不恢复本地令牌、不排队重试，且本地已退出。钥匙串删除失败时保留错误状态并拒绝报告退出成功；不会调用服务端 logout。

`watch(signal)` 先产生当前快照，再产生状态变化；调用者取消 `signal` 后迭代结束。Host 初始化时读取钥匙串。已有刷新令牌且网络不可用时状态为 `offline` 并保留令牌，用户可显式重试。无令牌时状态为 `signed-out`。

账号 API 使用 Config 中的 `apiBaseUrl`。非回环地址必须为 HTTPS；HTTP 仅允许 loopback 开发地址。每次请求发送 `X-Client-Platform`、`X-Client-Version` 与 `X-Hua-Device-Id`，设备 id 使用 `ctx.huaDb.deviceId`。刷新令牌兑换与退出请求不得记录请求体或令牌。

稳定错误码为 `HUA_ACCOUNT_UNAVAILABLE`、`HUA_ACCOUNT_PROTOCOL_ERROR`、`HUA_ACCOUNT_KEYCHAIN_ERROR`、`HUA_ACCOUNT_LOGIN_EXPIRED` 与 `HUA_ACCOUNT_NOT_SIGNED_IN`。错误消息不包含 URL 查询、授权码或令牌；UI 根据错误类别显示本地化的重试提示。

## 4. 数据

账号快照与访问令牌只保存在 Host 内存。刷新令牌以 Electron `safeStorage` 密文存放于 `$HUA_HOME/account-refresh-token.enc`，IPC 只接受账号模块的固定记录名，不向 Renderer 暴露通用加解密调用。

本模块不建 SQLite 表，不备份账号状态，不保存个人资料缓存。授权尝试、PKCE verifier、device code 和授权 code 只在一次 Host 生命周期内存活，应用退出或取消后丢弃。

## 5. 事件

`watch()` 流在启动、登录、退出、离线与错误状态变化后发送新的 `AccountSnapshot`。快照不包含访问令牌、刷新令牌、PKCE verifier、device code 或授权 code。

## 6. 给模型的工具

无。账号信息不会进入模型上下文、Session 事件或工具结果。

## 7. 给人的 UI

Settings 的账号页显示登录按钮，授权期间显示短码、打开网页入口、有效期与取消按钮；登录后显示账号名、档位和退出按钮。离线、授权过期、协议错误与钥匙串错误均保留当前可恢复状态，并提供重试或重新登录操作。

所有产品文案属于 `@hua/ui-account` 的中英文 locale 字典。Renderer 不接收令牌，也不打开任意 URL；打开验证网页由 Host 校验回环/HTTPS 地址后经主进程调用系统浏览器。

## 8. 失败与恢复

网络失败不清除已有刷新令牌，状态报告为 `offline`。服务端响应字段不符合 OpenAPI 约束时状态报告为 `protocol` 错误，不接受部分账号对象。授权超时与取消会中止尚未完成的网络调用并丢弃 PKCE verifier。

钥匙串不可用时不把刷新令牌写入文件或配置回退。加密不可用、密文无法解密或记录损坏均显示 `keychain` 错误，保留错误诊断于 Host 日志但不记录密文或令牌。

退出时本地删除成功即完成本地退出，服务端 logout 失败只记录不含敏感数据的诊断。退出期间应用崩溃可能令服务端 session 未撤销；该 session 仍受 90 天刷新令牌有效期约束，用户下次启动时仍须先清理本地令牌才能显示已退出。

## 9. 性能预算

账号状态来自 Host 内存；`getState()` 与每次快照发布不访问网络或磁盘。登录、刷新与退出的网络操作可等待服务端响应，不阻塞 UI 绘制。

## 10. 测试计划

- 单元测试覆盖 API URL 校验、请求头、OpenAPI 响应解析、PKCE、授权回调解析、阶段转换和错误码映射。
- 契约测试让真实 Host provider 与 fake keychain、fake Desktop bridge 通过相同的服务断言。
- Host 集成测试使用 mock HTTP 验证 device → callback → token → `/v1/me`、启动恢复 refresh、token 轮换、重试与 offline 保留刷新令牌。
- 退出测试验证钥匙串删除先于 HTTP logout；服务端失败仍保持已退出；钥匙串删除失败时不发送 logout。
- IPC 测试拒绝未知操作、非授权协议、错误 path、缺失/重复 code 和不可信 URL，并确认 Renderer 看不到令牌字段。账号模块使用独立的 `huaAccount` Typert 命名空间，避免和 Harness 账号服务的 `account` 命名空间冲突。
- Client 组件测试覆盖已登录、未登录、授权中、离线、失败、取消与退出状态；手动验收通过 mock API 完成浏览器回调与账号显示。

## 11. 拆分与估时

| 子任务 | 估时 | 依赖 |
|---|---|---|
| 模块规格与服务定义 | 0.5 天 | #78 OpenAPI 已合并 |
| safeStorage IPC 与 Desktop Host provider | 1 天 | F4 品牌协议、私有 Host IPC |
| Host 账号流程与 mock HTTP 测试 | 1 天 | @hua/db、#78 |
| Settings UI、locale 与组装 | 0.5 天 | ui-settings-general |
| 登录回调联调与 M0 验收 | 0.5 天 | #83 云端服务可运行 |

## 12. 未决问题

安装包的云端地址按打包时选定的环境固定，见 [CLD-CLIENT §3.6](CLD-CLIENT.md#36-发布环境)；开发 profile 默认使用 `http://127.0.0.1:3110`。会员档位继续按服务端字符串展示，功能授权与订阅管理留待后续模块。
