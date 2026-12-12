# 创意市场（提示词包交易）

日期：2026-10-19（第三稿）　状态：已实施（2026-10-19）

用户把自己的剧本方法包、制片提示词包上架，其他用户用平台积分购买后获得**使用授权**。本期只做完整闭环：

```
上架 → 审核 → 展示 → 试用 → 购买 → 使用 → 更新 → 评价打分 → 举报 → 管理处理 → 结算 → 分析
```

> 实施情况（2026-10-19）：本文所有阶段均已落地，包括后端（market 模块、积分充值、积分开通会员、调度阶段）、增量升级脚本 `db:upgrade:creative-market`（已在一次性库上演练）、Web（市场、详情、试用、购买、已购、创作者中心与上架向导、封面编辑、举报、管理端七页、充值与充值包配置）以及测试（API 集成测试、Web 单测、`playwright.creative-market.config.ts`）。工程说明见 `docs/architecture.md` 的 Creative Market 一节，运维步骤见 `docs/setup-and-operations.md`。

## 0. 已定决策

| # | 决策 |
|---|---|
| D1 | 市场开启时积分常显、可充值，不再只跟平台 AI 开关走 |
| D2 | 积分不能提现成人民币 |
| D3 | 卖家收入先进结算期，到期入账 |
| D4 | 试用消耗试用者自己的模型额度 |
| D5 | 上架资格由管理员配置：所有用户 / 只有会员 |
| D6 | 一个包只有一种语言；要卖其他语言就再上架一个 |
| D7 | 公开包的提示词，买家可以查看，也可以复制成私人包修改；隐藏包只能使用 |
| D8 | 程序侧只拦一种上架：已购的包本身不能上架。用户自己抄写或复制后上架不做程序拦截，靠人工审核和举报处理；首次发布时间就是权属证据 |
| D9 | 不做查重 |
| D10 | 本期同时做积分充值（支付宝）和积分开通会员 |
| D11 | 只有持有授权的用户能评价打分 |
| D12 | 开发阶段，表结构可以直接改；canary 有真实数据，上线时提供增量结构升级脚本 |
| D13 | 试用产生的剧本和对话是临时数据，默认 7 天后删除，管理员可在市场设置里调整 |

### 本期做 / 不做

| 本期做 | 本期不做 |
|---|---|
| 剧本包、制片包两类商品；封面与 UI 美术 | “最具创意”、编辑打分 |
| 价格区间与档位、佣金比例、结算期 | 查重、AI 预审 |
| 积分充值、积分开通会员 | 积分提现 |
| 人工审核、上下架、暂停、删除并收回授权 | AI 生成封面 |
| 试用（限定阶段/链路、限轮次）、静态示例 | 版本锁定、作者主页、关注、站内信 |
| 授权使用、隐藏模式、复制为私人包 | 评价点赞、评价排序算法 |
| 评价打分、卖家回复、举报与处理 | 市场全文搜索 |
| 管理端：审核、商品、举报、订单结算、标签、设置、分析 | |

## 1. 角色与闭环

| 角色 | 动作 |
|---|---|
| 卖家 | 从个人包创建商品 → 填信息、封面、标签、试用范围、示例、价格、可见性 → 提交审核 → 看订单、待结算与已结算收入 → 发布新版本 → 下架 / 重新上架 → 回复评价 |
| 买家 | 浏览筛选 → 详情、示例、评价 → 试用 → 购买 / 领取 → 在包列表里使用 → 查看或复制（仅公开包）→ 评价 → 举报 |
| 管理员 | 审核 → 精选排序 → 处理举报（驳回 / 暂停 / 删除并收回授权、退款 / 隐藏评价）→ 标签、市场设置、充值档位 → 看分析 |
| 系统 | 成交记账、结算到期入账、排行刷新、试用计数、试用会话清理 |

## 2. 核心模型：授权 + 壳包

```
卖家个人包（随意编辑）
   │ 提交审核时冻结
   ▼
商品版本 ── 引用 ──▶ 包内容（不可变，按内容哈希寻址，多个版本可共用同一份）
   │ 审核通过，成为商品的“当前版本”
商品 listing（市场展示用的投影：标题、封面、价格、排序键）
   │ 购买 / 领取
   ▼
购买记录 = 授权 + 订单（买家 × 商品 唯一）
   │ 同一事务创建
   ▼
壳包：买家账户里的一行包记录，带 market_purchase_id，没有自己的内容
   │ 激活（制片）/ 被剧本选用（剧本）
   ▼
运行时：壳包 → 购买记录（active）→ 商品当前版本 → 包内容
```

- 现有选包逻辑都指向包行：制片侧按账户激活 `agent_prompt_packages`，剧本侧用 `scripts.playbook_id`。壳包让这些逻辑不用改，只在“取包内容”的入口多一个分支。
- 壳包没有内容，所以**“已购的包不能上架”在结构上就成立**（D8）：上架的源包必须是有内容的个人包，壳包没有可冻结的内容。
- 公开包“复制为私人包”会生成一个普通个人包，记录 `origin_listing_id / origin_version_id`。**这只是记录，不拦上架**，审核员和举报处理人能看到来源提示。
- 隐藏包的内容从不进入买家账户。读取内容的接口按“卖家本人 / 管理员 / 公开且已购”授权。
- 卖家的新版本审核通过后，商品指向新版本，所有买家自动使用。已开始的运行沿用现有冻结规则：制片整轮冻结；剧本已开始的阶段保留快照。

## 3. 状态机

### 3.1 商品

```
draft ─提交─▶ pending ─通过─▶ published ─卖家下架─▶ delisted ─重新上架─▶ published
                │                │
                └─驳回─▶ rejected  ├─管理员暂停─▶ suspended ─恢复─▶ published
                  （改后再提交）   └─管理员删除─▶ removed（终态）
```

| 状态 | 市场可见 | 可购买 | 已有授权 |
|---|---|---|---|
| published | 是 | 是 | 正常 |
| delisted | 否 | 否 | 正常 |
| suspended | 否 | 否 | 正常（调查中） |
| removed | 否 | 否 | 按处理结果：保留，或收回并退款 |

商品首次通过审核后不再回到 pending；之后的变更都以“新版本”的形式审核，审核期间旧版本照常在售。

### 3.2 版本

`pending → approved | rejected`，卖家可以撤回 pending（`withdrawn`）。新版本通过后，旧的 approved 版本变为 `superseded`。每个商品同时最多一个 pending 版本。

需要审核：内容、标题、简介、详情、封面、标签、试用范围、示例。
立即生效，不审核：价格（区间与档位内）、可见性（公开 ↔ 隐藏）、下架 / 重新上架。

### 3.3 购买记录

```
授权：active ──收回──▶ revoked
结算：free（免费领取，无结算）
      pending ──到期──▶ settled
          └──期内退款──▶ cancelled
```

## 4. 积分

### 4.1 显示规则

`account-ai-navigation.ts` 的策略改为：`显示积分 = 平台 AI 开 || 市场开`。市场开、平台 AI 关时，账单页只列积分流水，不显示模型用量面板；会员结账支持积分。

### 4.2 积分流向

| 方向 | 途径 |
|---|---|
| 进 | 充值（支付宝）、卖包收入（结算后）、退款、管理员调整 |
| 出 | 购买提示词包、开通 / 续费会员、平台 AI 用量（已有） |
| 禁止 | 提现 |

### 4.3 充值

- 档位放在 `system_settings` 的 `billing.credit-top-up`：`{ enabled, packs: [{ id, cnyMinor, credits, bonusCredits }] }`。档位很少，用配置即可，订单里存实际金额与积分，不依赖档位行。
- 走支付内核：新主体 `credit_top_up`，主体 ID 指向 `billing_top_ups` 行。支付成功时在同一事务里把充值记录标为成功，并写一条 `top_up` 流水。
- 每个账户同时只有一笔待支付充值（部分唯一索引），复用会员结账弹窗与 `/account/orders`。

### 4.4 积分开通会员

- `membership_plans` 加 `credit_price`；为空表示该套餐不能用积分买。
- **不经过支付内核**：支付内核管真实货币和外部网关。积分支付是账户内转移，在一个事务里完成：扣积分（`membership_purchase` 流水）→ 订单标为已支付 → 调用与支付宝成交相同的会员开通函数。订单加 `payment_kind money | credits` 和 `credit_amount`。

### 4.5 价格、佣金、结算

- 售价为整数积分，必须在 `[priceMin, priceMax]` 内且属于 `priceSteps`。`priceMin = 0` 时允许免费包。
- `佣金 = round(售价 × commissionBps / 10000, 2)`，`卖家所得 = 售价 − 佣金`，比例锁定在购买记录上。例：5 积分、2000 bps → 佣金 1，卖家 4。
- 结算天数默认 7 天，管理员可改，只影响新订单。
- 退款：正常不退。只有管理员处理举报时可以退：
  - 结算期内：取消结算，全额退给买家；
  - 已结算：从卖家追回所得（扣到 0 为止），差额由平台承担并记在购买记录上。

### 4.6 新增流水类型

| 类型 | 账户 | 金额 | 幂等键 |
|---|---|---|---|
| `market_purchase` | 买家 | −售价 | `market_purchase:<purchaseId>` |
| `market_income` | 卖家 | +卖家所得 | `market_income:<purchaseId>` |
| `market_refund` | 买家 | +退款 | `market_refund:<purchaseId>` |
| `market_clawback` | 卖家 | −追回 | `market_clawback:<purchaseId>` |
| `membership_purchase` | 买家 | −积分价 | `membership_purchase:<orderId>` |

`billing_transactions.source_type` 新增 `market_purchase`、`membership_order`。佣金不进任何账户余额，只记在购买记录和日统计上。

## 5. 原创保护（本期范围）

| 机制 | 说明 |
|---|---|
| 授权不给副本 | 买家没有内容，壳包不能上架 |
| 隐藏模式 | 买家读不到内容；运行过程只显示标题、看不到调用详情——复用平台默认包的 `detailsVisible`，`prompt_source` 新增 `market_hidden`（按 system 处理）、`market_public`（按 user 处理） |
| 人工审核 | 每个新商品、新版本都经过人工审核；审核台展示复制来源提示和与上一版本的差异 |
| 举报 + 时间证据 | 抄袭举报附原商品；处理页并排展示两边的首次发布时间和版本时间线，时间在先即权属证据 |

隐藏模式只能尽力保护：买家可以在对话里诱导模型复述提示词。上架页如实说明；系统协约里加一条不复述提示词的标准。

## 6. 试用

| | 剧本包 | 制片包 |
|---|---|---|
| 卖家选择 | 开放的阶段（如立项、人设） | 开放的文本链：对话、剧本、分镜表创作（试用是不绑定画布的对话，需要项目、节点表单或要写回画布的链路不开放） |
| 运行环境 | 试用剧本：`scripts.market_trial_listing_id` 非空，不进剧本列表；推进到范围外的阶段被拒绝 | 试用线程：`chat_threads.market_trial_listing_id` 非空，`workflow_id` 为空，不产出画布节点和媒体 |

- 费用由试用者自己的额度承担（D4）；没有额度时引导配置 Key 或充值。
- 每人每个商品限 N 轮（默认 10），用 `market_trial_usage` 原子计数。
- 隐藏模式在试用中同样生效；试用用当前已审核版本。
- 每次“开始试用”都是一次新的临时会话，不进剧本列表和对话列表。试用剧本和试用对话从创建起保留管理端设置的天数（默认 7 天），到期后由清理任务分批**永久删除**：剧本连同阶段、步骤、文档、版本、提案、检查点、生成记录、事件和模型调用记录一起删除（`purgeScripts`），对话连同消息、运行、步骤、计划和模型调用记录一起删除（`purgeThreads`）。扣费流水和预授权记录在计费表里，不受影响。试用壳（每个账号对每个商品一份的方法论副本）复用，不删除。
- 静态示例：卖家最多填 3 组“输入 → 输出”，随版本审核，在详情页直接展示。

## 7. 评价、打分、举报

**评价**
- 只有持有 active 授权的买家能评价，卖家不能评自己。
- 每个购买记录一条：1–5 星，加不超过 500 字的文字，可以修改。
- 卖家对每条评价回复一次，可以修改。
- 评分在评价写入的同一事务里，按增量更新到商品的 `rating_sum / rating_count`。被隐藏的评价、已收回授权的评价不计入。

**举报**
- 对象：商品或评价。任何登录用户都能举报。同一用户对同一对象只能有一条未处理的举报；每账户每天最多 20 条。
- 商品举报原因：抄袭侵权（附原商品或来源说明）、违规内容、与描述不符、恶意提示词、其他。
- 评价举报原因：辱骂、广告、无关、其他。
- 处理：驳回 / 暂停商品 / 删除商品（选择是否收回授权、是否退款）/ 隐藏评价。举报人可以在“我的举报”里看到结果。

## 8. 权限

Mina 的账户就是一个用户（`accounts.owner_user_id`），画布和项目的协作是资源级共享，没有多人共用的账户。所以市场的一切权限都按账户判断，没有额外的角色。

| 操作 | 卖家 | 买家 | 其他用户 | 管理员 |
|---|---|---|---|---|
| 看详情、示例、评价 | ✓ | ✓ | ✓ | ✓ |
| 看内容（公开包） | ✓ | ✓ | ✗ | ✓ |
| 看内容（隐藏包） | ✓ | ✗ | ✗ | ✓ |
| 复制为私人包 | — | 仅公开包 | ✗ | — |
| 工作过程与调用详情 | — | 公开包可见，隐藏包不可见 | — | ✓ |
| 编辑、发布版本、改价、下架 | ✓ | ✗ | ✗ | 暂停 / 删除 / 精选 |
| 评价 | ✗ | ✓ | ✗ | 隐藏 |

上架资格：`listingEligibility = all | members`。选 members 时，提交新商品或新版本需要有效会员；会员到期后已上架的商品继续售卖。

### 8.1 边界规则（第三稿补充）

| 情况 | 规则 |
|---|---|
| 会员闸门 | 浏览和购买不需要会员。**使用和试用都要调用模型**，所以照常经过现有的会员闸门（`requireMembership` 开启时，非会员会得到 402 和开通会员的恢复入口）。详情页对非会员提前提示“使用需要会员”，避免买了用不了 |
| 包的语言 | 卡片和详情页显示包的语言标签。制片包只有一种语言；画布或对话的输出语言与包不一致时，这次运行用平台默认（与“部分覆盖回落到编译默认”的现行规则一致），并在运行过程里提示“当前语言不在此包中，已使用平台默认”。购买确认框也会提示语言 |
| 市场关闭 | 入口隐藏，不能浏览和购买；已购的包照常使用，结算照常进行。积分入口的显示见第 17 节待确认项 |
| 卖家被封禁 | 名下在售商品自动暂停；已购授权不受影响 |
| 卖家删除源包 | 不影响商品：商品用的是提交时冻结的内容 |
| 买家移除壳包 | 只是从包列表里隐藏，授权仍在；在“我的已购”里可以重新加入 |
| 买家正在使用的包被暂停 | 不影响使用；暂停只影响售卖 |

## 9. 用户侧界面

### 9.0 必须遵守的 UI 规范

市场的每个界面都按 `docs/ui-design.md` 和 `docs/development-standards.md` 前端规则实现，并通过下面四条检查：

| 要求 | 在市场里怎么落实 |
|---|---|
| 美观、视觉好 | 视觉重点只放在**封面**上（用户内容）；界面本身用排版、对齐、留白和细线来分层，不靠装饰 |
| 与项目风格统一 | 只用语义 token：主按钮用墨色（`bg-foreground`），蓝色只用于链接、焦点、选中；控件高 32px，圆角 6px，悬停只用 `bg-accent`；卡片外观沿用风格模板卡片（`rounded-md border border-border`，悬停时 `hover:border-primary`），**不加阴影、不做悬停位移、不用渐变、不用装饰插画、不用模糊效果** |
| Linear 设计哲学 | 打开页面直接就是商品网格，不放大标题和宣传语；账户页和管理页的页面标题只给读屏器（`sr-only`）；一行筛选栏；不常用的选项收进“更多”；列表支持键盘上下移动、回车打开 |
| 组件与国际化 | 只用 `@mina/ui/components/*` 和项目里的表单组件（`NumberStepper`、`PresetNumberField`、`DurationField`、`SettingsSection/SettingsRow`、`Admin*` 系列、`MediaImage`），不用原生 select、checkbox、number input；所有文案走 `useMessages()`，数字和日期用 `@mina/i18n` 的格式化函数；错误按 `error.code` 显示本地化文案 |
| 屏蔽复杂性 | 每个需要填写的地方都有**预设值 + 自定义**（见 9.6），并且有合理默认；不填任何东西也能完成上架；金额类输入旁边实时给出一句白话结果（如“你将获得 4 积分”） |

### 9.1 页面与入口

| 路由 / 入口 | 内容 |
|---|---|
| 侧栏工作台导航“创意市场” | 市场关闭时隐藏 |
| `/market` | 见 9.2 |
| `/market/$listingId` | 见 9.3 |
| `/account/market/purchases` | 我的已购：表格（商品、类型、语言、购买时间、价格、状态），行操作“去使用” |
| `/account/market/listings` | 创作者中心：顶部一条收入指标（待结算、已结算、累计订单），下面是商品表格（状态徽章只给异常状态：审核中、被驳回、已暂停），“上架新包”按钮放在表格头部右侧 |
| `/account/market/listings/$listingId` | 编辑商品：上架向导（9.4）+ 版本历史 + 审核意见 + 评价回复 |
| `/account/market/reports` | 我的举报及处理结果 |
| 制片 Agent 设置 → 提示词包 | 新增“已购”分组：作者、语言、版本、锁标识（不公开）；操作：激活、查看（公开）、复制为私人包（公开）、从列表移除 |
| 剧本方法包列表、新建剧本的方法选择 | 同上 |
| 会员页结账弹窗 | 支付方式分段控件：支付宝 / 积分；选积分时显示余额与支付后余额 |
| 账单页 | 表格头部“充值积分”按钮，打开档位弹窗（9.5） |

### 9.2 市场首页

```
[ 剧本包 | 制片包 ]                                  排序：最受欢迎 ▾
全部  悬疑  都市  古装  短剧  …（标签按钮，横向滚动）   免费 / 付费 ▾  更多 ▾
───────────────────────────────────────────────────────────────
官方精选（横向一行，左右按钮翻页，与风格模板栏同一套交互）
───────────────────────────────────────────────────────────────
┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐
│ 封面3:2 │ │        │ │        │ │        │   网格 4 / 3 / 2 列
├────────┤ …
│标题     │
│摘要两行 │
│作者 ★4.6│
│标签 5积分│
└────────┘
```

- 类型切换用分段控件；标签用与风格模板选择器相同的按钮组；排序用 `Select`。
- 卡片组件和风格模板卡片抽成一个共用的封面卡片，两处外观一致：封面 3:2，下方是固定高度的信息区（标题、两行摘要、作者与评分、标签与价格），异步数据加载完成时布局不跳动。
- 卡片角标只显示两种例外：“官方精选”和“已拥有”。普通信息不加徽章。
- 不公开的包在价格旁边放一个 16px 的锁图标，悬停提示“提示词不公开，仅可使用”。
- 页面滚动到底部自动加载下一页，按 keyset 游标翻页；加载时显示骨架卡片。
- 空状态用 `@mina/ui` 的 `Empty`：一个线性图标、一句说明、一个操作（例如“清除筛选”）。不用插画。

### 9.3 详情页

```
┌──────────────────────────────────────────┬─────────────────────┐
│ 封面（3:2，大图）                          │ 试用                 │
│ 标题                                      │ 浮动聊天卡片          │
│ 作者 · 语言 · ★4.6 (32) · 销量 · 更新时间   │ 范围：阶段 1–2        │
│ 标签                                      │ 剩余 8 / 10 轮       │
│ [ 5 积分  购买 ]   ··· 举报                │ 使用你的平台额度       │
├──────────────────────────────────────────┤                     │
│ 介绍 | 示例 | 覆盖范围 | 版本 | 评价 (32)    │                     │
└──────────────────────────────────────────┴─────────────────────┘
```

- 主操作只有一个墨色按钮，随状态变化：购买 → 领取（免费）→ 去使用（已拥有）。已拥有且是公开包时，旁边多一个次级按钮“查看提示词”。
- **试用面板**按项目聊天规范实现：浮动卡片、44px 头部、用户消息是灰底块、助手消息是正文、工作过程是可折叠行、输入框带分隔细线的操作条。剧本包复用剧本工作台的对话组件，制片包复用 Agent 对话组件；市场只负责外面这层面板和范围、轮次提示，不另写一套聊天界面。
- 覆盖范围用列表展示：覆盖的阶段或链打勾，未覆盖的写“使用平台默认”。
- 评价标签页：顶部是评分分布（5 条细横条 + 平均分），下面按时间倒序列出评价，卖家回复缩进显示在评价下方。有资格评价时，列表顶部显示“写评价”。
- 购买确认使用 `Dialog`：商品名、语言、价格、当前余额、购买后余额。余额不足时主按钮换成“充值积分”，充值弹窗关闭后回到确认。
- 窄屏下，试用面板改为从底部弹出的 `Sheet`。

### 9.4 上架向导（创作者）

一个页面内分 5 步，左侧是步骤列表，右侧是当前步骤。每一步都自动保存草稿，可以随时离开。

| 步骤 | 内容 | 默认值（不填也能走完） |
|---|---|---|
| 1 选择包 | 我的个人包卡片列表（类型、语言、模块数、最近修改时间）；壳包本来就不在这里 | 最近修改的包 |
| 2 展示信息 | 标题、摘要（带字数）、详情（Markdown，编辑 / 预览两个标签页）、标签（最多 5 个，从标签按钮里点选） | 标题 = 包名；摘要 = 包描述 |
| 3 封面 | 模板库（预设）+ 色板 + 主题词；或切换到“上传图片”（自定义），带 3:2 裁剪框 | 按包类型自动选第一个模板，主题词 = 标题 |
| 4 试用与示例 | 试用范围：预设“推荐”（剧本：前两个阶段；制片：对话 + 剧本链）或“自定义”打勾；示例默认收起，可选填最多 3 组 | 推荐范围；不填示例 |
| 5 定价与可见性 | 价格：管理员档位做成按钮组，档位外可选“自定义”（在管理员区间内用 `NumberStepper`），旁边实时显示“买家支付 5 积分，你将获得 4 积分（平台佣金 20%）”；可见性：分段控件“公开 / 不公开”，每项下面一行说明；勾选原创声明 | 最低档位；不公开 |

最后是确认页：卡片预览（就是市场里看到的样子）+ 各项摘要 + “提交审核”。

### 9.5 其他弹窗

- **充值积分**：档位按钮组（如 ¥10 / ¥30 / ¥68 / ¥128，显示赠送积分），选中后直接显示支付二维码，复用会员结账的二维码与轮询组件。
- **写评价**：5 颗星（键盘左右键可调）+ 文本框（字数计数）；只打星不写字也可以提交。
- **举报**：原因用单选（`RadioGroup`）预设；选“抄袭侵权”时出现“原商品”选择（从市场搜索选取）或来源说明；补充说明选填。
- **复制为私人包**：一句话说明“复制后可自由修改，来源会被记录”，默认名称为“原名（副本）”。

### 9.6 “预设 + 自定义”清单

| 位置 | 预设 | 自定义 |
|---|---|---|
| 上架价格 | 管理员配置的档位按钮 | 区间内用步进器输入 |
| 试用范围 | “推荐” | 逐项打勾 |
| 封面 | 模板 + 色板 | 上传图片 |
| 标签 | 管理员标签按钮 | 无（由管理员维护） |
| 举报原因 | 单选原因 | “其他” + 说明 |
| 管理端：佣金比例 | 10% / 15% / 20% / 30% | `PresetNumberField` 自定义 |
| 管理端：结算天数 | 0 / 3 / 7 / 14 天 | 自定义天数 |
| 管理端：试用轮次 | 5 / 10 / 20 | 自定义 |
| 管理端：试用保留天数 | 3 / 7 / 14 / 30 天 | 自定义 |
| 管理端：价格档位 | 一键套用“推荐档位”0/1/3/5/10/20/50 | 逐个增删 |
| 管理端：充值档位 | 一键套用推荐档位 | 逐行编辑（参照会员套餐编辑器） |
| 管理端：驳回原因 | 常见原因按钮（内容不完整、描述不符、违规内容、疑似抄袭） | 自由填写 |

### 9.7 封面美术

**模板封面**是平台提供的“美术”，保证卖家不需要美术能力也能做出统一、好看的封面：

- 风格：平面、排版主导、单色块构图，与产品克制的气质一致；不用渐变、发光和照片素材。
- 剧本包母题：稿纸格线、分栏线、页边批注符号、场次编号排版。
- 制片包母题：取景框角标、分镜格、胶片齿孔、场记板斜纹。
- 每个模板 6 组色板。封面是图片内容，不随亮暗主题变化；色值作为固定的作品色在 `packages/ui/src/styles/globals.css` 声明成 `--market-cover-*` token（与 `qr-surface` / `qr-ink` 同类的例外），并补充到 `docs/ui-design.md`。不在组件里写死颜色。
- 主题词用 Inter 渲染，字重最高 600，与全站一种字体的规则一致。

**生成与存储**：前端用 Canvas 把模板渲染成两份 WebP——卡片图 640×427（≤ 80 KB）和大图 1500×1000（≤ 400 KB）；上传的图片经 3:2 裁剪后同样导出这两份。服务端没有缩略图管线，所以由前端产出，网格只加载卡片图。显示统一用 `MediaImage` 和稳定的内容接口，不在前端存签名链接。


### 9.8 封面图片的生命周期

封面是卖家自己的图片文件（用途 `market_cover`），计入卖家的存储空间。每次在封面编辑器里点保存都会上传一组新的卡片图和大图，所以旧图必须及时删掉，不能靠定期扫描。

一张封面图**在用**，当且仅当它出现在：任何商品的已保存草稿或商品投影（线上封面）里，或者在一个线上版本、待审版本、或该商品最新版本上（草稿为空时会从最新版本重新打开）。

下列操作提交后，立即检查被它放下的图片，不再在用的直接永久删除（文件和记录一起，不进回收站）：

| 操作 | 被放下的图片 |
|---|---|
| 草稿换封面 | 草稿里原来的封面 |
| 放弃草稿 / 丢弃从未提交的商品 | 草稿里的封面 |
| 提交新版本 | 上一个最新版本的封面 |
| 撤回待审版本 | 撤回前草稿里正在编辑的封面 |
| 审核通过新版本 | 原来的线上封面 |

线上封面在新版本审核通过之前一直保留，买家看到的封面不会因为卖家改草稿而消失。删除在业务操作提交之后进行，失败只记日志，不影响业务操作本身。实现见 `modules/market/market-covers.ts`。
## 10. 管理端

管理侧栏新增“创意市场”分组，每页是 `adminNavigationItems` 里的一行加一个 `AdminPageShell` 页面。列表页使用 `AdminFilterBar` + `AdminFilterSelect` + `AdminSearchInput` + `AdminDataTable`，详情用 `AdminDetailSheet`（头部 → 指标条 → 事实列表 → 折叠的历史 → 可复制的 ID），设置页用 `SettingsSection` / `SettingsRow`。

| 页面 | 内容 |
|---|---|
| 审核 | 待审队列，按提交时间排序。抽屉内依次是：卡片预览；展示信息；完整内容；与上一版本的差异；复制来源提示；卖家其他商品。底部固定：通过 / 驳回（驳回原因有预设按钮） |
| 商品 | 按状态、类型、标签、卖家筛选；行菜单：设为精选 / 调整顺序 / 推荐语、暂停、恢复、删除（`AlertDialog` 二次确认，勾选“收回授权”“退款”） |
| 举报 | 未处理在前；抄袭类举报在抽屉里并排展示两个商品的首次发布时间与版本时间线 |
| 订单与结算 | 购买记录；风险标记用警示色徽章；行菜单：退款 |
| 标签 | 表格内直接编辑名称（两种语言）、拖动排序、启停开关、适用类型 |
| 设置 | 分组：市场（开关、上架资格）、价格（区间、档位）、佣金与结算、试用（轮次、保留天数）、积分充值（开关、档位）。每组一句说明，全部有默认值，所有数字项都是“预设 + 自定义” |
| 分析 | 遵循管理台分析规范：顶部是开放式指标条（12px 标签 + 等宽数字，主 KPI 用 30px），左侧宽栏放趋势图，右侧窄栏放热门商品与热门卖家；零数据时保留坐标轴并显示一句空提示 |

所有管理动作写入 `market_moderation_events`。

## 11. 数据模型

### 11.1 设计原则（对齐 2026-10-16 性能整改的结论）

1. **大正文与热行分离。** canary 前 8 张大表占库约 80%，主要是 TOAST 里的正文和快照。包内容只存在一张不可变、按哈希寻址的表里；商品、版本、购买记录都是小行，任何列表查询都不读正文。
2. **不可变 + 引用复用。** 只改元数据的新版本复用同一份内容；多个买家运行同一版本时，剧本快照跨账户共享，不在每个买家名下各存一份。
3. **列表一律 keyset 分页**，`(排序键, id)` 都有对应索引，不扫描 JSON。
4. **一个事务只锁一个账户余额。** 购买只锁买家，结算只锁卖家，退款只锁买家，追回只锁卖家，所以不会出现两个账户互相等锁的死锁。
5. **购买路径不碰商品行。** 销量、热度由日统计和定时刷新得到，热门商品不会形成热点行锁。
6. **统计预聚合。** 分析与排行只读日统计表，不扫描购买记录。
7. **配置走 `system_settings` + 进程内缓存**（与 RuntimeTuning 同一机制，15 秒刷新），热路径不查配置表。
8. 遵循现有约定：`前缀_uuid` 文本主键；`timestamps()`；积分用 `numeric(16,6)`；状态用 text 加 `$type`；用部分唯一索引表达“同时只有一个”；用 check 约束守住金额关系。

### 11.2 配置（复用 `system_settings`）

| key | config |
|---|---|
| `market.policy` | `enabled`、`listingEligibility`、`priceMin`、`priceMax`、`priceSteps[]`、`commissionBps`、`settlementDays`、`trialTurnLimit`、`trialRetentionDays` |
| `billing.credit-top-up` | `enabled`、`packs[]` |

保存时用 revision CAS，变更后经现有总线通知各副本刷新。

### 11.3 新表

#### `market_tags` — 标签（小表，全量缓存）

| 列 | 类型 | 说明 |
|---|---|---|
| id | text PK | `mtag_…` |
| slug | text | 唯一 |
| name_zh_hans / name_en | text | 两种界面语言的名称 |
| scope | text | `script \| studio \| both` |
| sort_order | int | |
| enabled | bool | 停用代替删除：商品里已有的标签 ID 不会悬空 |
| timestamps | | |

#### `market_contents` — 包内容（不可变，唯一的大正文表）

| 列 | 类型 | 说明 |
|---|---|---|
| id | text PK | `mcnt_<sha256(kind, locale, 规范化内容)>` |
| kind | text | `script \| studio` |
| locale | text | |
| format_version | int | 内容结构版本 |
| structure_tag | text | 剧本：阶段结构版本；制片：链目录版本 |
| module_count | int | 详情页“覆盖范围”用，不用读正文 |
| coverage | jsonb | 小摘要：覆盖的阶段号或链 key 列表 |
| byte_size | int | |
| content | jsonb | 包快照，列压缩设为 lz4 |
| created_at | timestamptz | |

- 写入用 `insert … on conflict do nothing`。只改展示信息的版本自动复用同一份内容。
- 运行时按 id 读取，配进程内 LRU 缓存（内容不可变，所以缓存永不失效，多副本也安全；按字节设上限，例如 64 MB）。
- 列表和 DTO 永远不选这一列。

#### `market_listings` — 商品（市场展示投影）

| 列 | 类型 | 说明 |
|---|---|---|
| id | text PK | `mlst_…` |
| seller_account_id | text FK | |
| kind / locale | text | |
| status | text | `draft \| pending \| published \| delisted \| suspended \| removed` |
| visibility | text | `public \| hidden` |
| price_credits | int | check `>= 0` |
| current_version_id | text | 当前已审核版本 |
| pending_version_id | text null | |
| version_seq | int | 版本号分配 |
| title / summary | text | 来自当前版本的投影，卡片直接用 |
| cover_card_media_id / cover_hero_media_id | text | |
| tag_ids | text[] | 当前版本标签的投影 |
| featured_rank | int null | 非空即精选，数值即顺序 |
| featured_note | text null | |
| sales_count | int | 定时刷新 |
| popularity_30d | int | 近 30 天有效销量，定时刷新 |
| rating_sum / rating_count | int | 评价事务内增量更新 |
| rating_score | numeric(6,4) | 贝叶斯平均，定时刷新 |
| first_published_at | timestamptz | 权属证据，写入后不再改 |
| last_version_at | timestamptz | “最新更新”排序 |
| delisted_at / suspended_at / removed_at | timestamptz | |
| timestamps | | |

索引（市场查询都带 `where status = 'published'`）：

| 索引 | 用途 |
|---|---|
| `(kind, popularity_30d desc, id desc)` | 最受欢迎（默认） |
| `(kind, last_version_at desc, id desc)` | 最新更新 |
| `(kind, rating_score desc, id desc)` | 评分最高 |
| `(kind, featured_rank, id)` where `featured_rank is not null` | 精选横带 |
| GIN `(tag_ids)` | 标签筛选 |
| `(seller_account_id, updated_at desc, id desc)`（不带 status 条件） | 创作者中心 |
| `(status, updated_at desc, id desc)` | 管理端商品列表 |

- 表设置 `fillfactor = 90`：评分计数是非索引列，留出页内空间便于 HOT 更新。
- 免费 / 付费筛选在索引扫描后过滤；商品量在 10⁴–10⁵ 级时足够，不另建索引。

#### `market_listing_versions` — 版本（审核对象，小行）

| 列 | 类型 | 说明 |
|---|---|---|
| id | text PK | `mver_…` |
| listing_id | text FK | |
| version_no | int | |
| status | text | `pending \| approved \| rejected \| withdrawn \| superseded` |
| content_id | text FK → market_contents | |
| source_package_id | text | 卖家的源包；只做记录，不设外键 |
| origin_listing_id | text null | 源包若是复制而来，记下复制来源，给审核员看 |
| title / summary | text | check 长度 |
| description | text | 详情 markdown，≤ 20,000 字 |
| cover_card_media_id / cover_hero_media_id | text | |
| tag_ids | text[] | |
| trial_scope | jsonb | `{ stages: [1,2] }` 或 `{ chains: [...] }` |
| examples | jsonb | ≤ 3 组，每组 ≤ 4,000 字 |
| changelog | text | |
| submitted_by_user_id / submitted_at | | |
| reviewed_by_user_id / reviewed_at / reject_reason | | |
| timestamps | | |

索引：唯一 `(listing_id, version_no)`；部分唯一 `(listing_id) where status = 'pending'`；审核队列 `(submitted_at, id) where status = 'pending'`。

#### `market_purchases` — 购买记录（授权 + 订单合一）

| 列 | 类型 | 说明 |
|---|---|---|
| id | text PK | `mpur_…` |
| order_no | text | 唯一，展示给用户 |
| listing_id | text FK | |
| version_id | text | 购买时的版本，仅作记录 |
| buyer_account_id / buyer_user_id | text FK | |
| seller_account_id | text FK | 冗余，供卖家查询 |
| price | numeric(16,6) | 0 表示免费领取 |
| commission_bps | int | 锁定的比例 |
| commission_amount / seller_amount | numeric(16,6) | check `commission_amount + seller_amount = price` |
| status | text | `active \| revoked` |
| settlement_status | text | `free \| pending \| settled \| cancelled` |
| settle_at / settled_at | timestamptz | |
| refund_amount / clawback_amount / platform_absorbed | numeric(16,6) | 默认 0，check `refund_amount <= price` |
| refunded_at / revoked_at / revoke_reason | | |
| risk_flags | text[] | `same_ip`、`invite_relation` |
| ranked | bool | 无风险标记才计入排行 |
| timestamps | | |

| 索引 | 用途 |
|---|---|
| 唯一 `(buyer_account_id, listing_id)` | 一人一份授权；购买幂等；卡片上的“已拥有”判断 |
| 唯一 `(order_no)` | |
| `(buyer_account_id, created_at desc, id desc)` | 我的已购 |
| `(seller_account_id, created_at desc, id desc)` | 卖家订单 |
| `(seller_account_id) where settlement_status = 'pending'` | 待结算合计 |
| `(settle_at, id) where settlement_status = 'pending'` | 结算任务领取 |
| `(listing_id, created_at desc, id desc)` | 管理端按商品查看 |
| `(created_at desc, id desc)` | 管理端全部订单 |

不做独立的订单表和授权表：二者一一对应，合并后“是否已拥有”只需一次唯一索引查找，免费领取也只是 `price = 0` 的同一种行。

#### `market_reviews` — 评价

| 列 | 类型 | 说明 |
|---|---|---|
| id | text PK | `mrev_…` |
| listing_id | text FK | |
| purchase_id | text FK | 唯一：一份授权一条评价 |
| author_account_id / author_user_id | | |
| rating | smallint | check 1–5 |
| body | text | check ≤ 500 |
| seller_reply / seller_replied_at | | check ≤ 500 |
| status | text | `visible \| hidden` |
| hidden_reason | text null | |
| edited_at | timestamptz null | |
| timestamps | | |

索引：唯一 `(purchase_id)`；详情页 `(listing_id, created_at desc, id desc) where status = 'visible'`。

#### `market_reports` — 举报

| 列 | 类型 | 说明 |
|---|---|---|
| id | text PK | `mrep_…` |
| target_type | text | `listing \| review` |
| target_id | text | |
| listing_id | text | 冗余，便于按商品汇总 |
| reporter_account_id / reporter_user_id | | |
| reason | text | 枚举 |
| details | text | ≤ 2,000 |
| evidence_listing_id | text null | 抄袭举报所指的原商品 |
| status | text | `open \| dismissed \| actioned` |
| action | text null | `suspend \| remove \| hide_review` |
| resolution | text null | 给举报人看的处理说明 |
| handled_by_user_id / handled_at | | |
| timestamps | | |

索引：队列 `(status, created_at, id)`；部分唯一 `(reporter_account_id, target_type, target_id) where status = 'open'`；节流计数 `(reporter_account_id, created_at)`；`(listing_id, created_at desc)`。

#### `market_trial_usage` — 试用计数

| 列 | 类型 |
|---|---|
| account_id + listing_id | 联合主键 |
| turns_used | int |
| first_used_at / last_used_at | timestamptz |

计数用一条语句：`insert … on conflict do update set turns_used = turns_used + 1 where turns_used < $limit returning turns_used`，没有返回行就是轮次已用完。另建索引 `(first_used_at)` 供转化率统计。

#### `market_listing_daily_stats` — 日统计（排行与分析的唯一数据源）

| 列 | 类型 |
|---|---|
| day + listing_id | 联合主键 |
| seller_account_id / kind | 冗余 |
| orders / ranked_orders / free_claims | int |
| gross / commission / seller_income | numeric(16,6) |
| refunds / refund_amount | int / numeric |
| trial_accounts | int（首次试用的账户数） |

与购买、退款、首次试用在同一事务里 upsert。索引：`(day)`、`(seller_account_id, day)`。行数不超过“当天有动静的商品数 × 天数”。

#### `market_moderation_events` — 管理审计（只追加）

字段：`id`、`actor_user_id`、`action`、`target_type`、`target_id`、`listing_id`、`reason`、`before`/`after`（只存状态等小字段，不存正文）、`created_at`。索引：`(listing_id, created_at desc)`、`(created_at desc, id desc)`。

### 11.4 改动的现有表

| 表 | 改动 | 说明 |
|---|---|---|
| `agent_prompt_packages` | 加 `market_purchase_id`、`origin_listing_id`、`origin_version_id`；部分唯一 `(account_id, market_purchase_id)` | 壳包与复制来源。壳包的名称与作者在列表里关联商品读取，版本更新时**不回写 N 个壳包** |
| `script_playbooks` | 同上 | |
| `script_playbook_snapshots` | `account_id` 改为可空：空表示共享快照，id 为内容哈希；读取条件改为 `account_id = 阶段账户 or account_id is null` | 1,000 个买家运行同一版本只存 1 份快照，而不是 1,000 份 |
| `agent_llm_calls.prompt_source`、剧本步骤与调用的 `prompt_source` | 新增 `market_hidden`、`market_public` | 复用现有可见性判断 |
| `scripts` | 加 `market_trial_listing_id`；剧本列表索引改为部分索引 `where market_trial_listing_id is null`；另建 `(account_id, market_trial_listing_id)` | 试用剧本不进列表，也不拖慢列表查询 |
| `chat_threads` | 加 `market_trial_listing_id`（试用线程的 `workflow_id` 为空） | |
| `membership_plans` | 加 `credit_price numeric(16,6) null`，check `> 0` | |
| `membership_orders` | 加 `payment_kind money \| credits`、`credit_amount` | |
| `billing_top_ups` | 加 `payment_id`；部分唯一 `(account_id) where status = 'pending'` | 接入支付内核 |
| 计费契约 | 第 4.6 节的流水类型与来源类型 | |
| `media_objects.purpose` | 新增 `market_cover` | |

### 11.5 数据量与保留

| 表 | 增长驱动 | 量级估计（10 万用户） | 单行 | 保留 |
|---|---|---|---|---|
| market_contents | 有内容变化的版本数 | 10⁴–10⁵ 行，每行 10–200 KB（压缩前） | 大 | 已审核版本永久保留（权属证据）；只被驳回 / 撤回版本引用的内容 30 天后回收 |
| market_listings | 商品数 | 10⁴–10⁵ | < 1 KB | 永久 |
| market_listing_versions | 版本数 | 10⁵ | 1–30 KB | 永久 |
| market_purchases | 购买次数 | 10⁶ | ~300 B | 永久（账务） |
| market_reviews | ≤ 购买数 | 10⁵–10⁶ | < 1 KB | 永久 |
| market_reports | 举报数 | 10⁴ | < 3 KB | 永久 |
| market_trial_usage | 试用账户 × 商品 | 10⁶ | ~60 B | 永久（体积小） |
| market_listing_daily_stats | 活跃商品 × 天 | 10⁶ / 年 | ~120 B | 永久；以后可按月汇总旧数据 |
| 试用剧本 / 线程及其运行数据 | 试用次数 | 量大 | 大 | 到达保留天数（默认 7 天）后永久删除，计费记录保留 |
| 封面图片（`media_objects`，`market_cover`） | 换封面次数 | 每个商品 2 张在用 | 几十到几百 KB | 计入卖家存储空间；不再被任何地方显示时立即删除（见 9.8） |

唯一可能变大的是 `market_contents` 和试用会话的运行数据：前者靠内容寻址去重，并且不进列表投影；后者有到期清理。

## 12. 关键路径

### 12.1 购买（一个事务，只锁买家账户）

1. 从内存读取市场配置；查商品 `status = 'published'`。请求带 `expectedPrice`，与当前价格不一致返回 `409 MARKET_PRICE_CHANGED`。
2. `insert market_purchases … on conflict (buyer_account_id, listing_id) do nothing returning`；已存在就直接返回已有授权（幂等）。
3. 不允许购买自己的商品。
4. 条件扣款：`update accounts set credit_balance = credit_balance - $p where id = $buyer and credit_balance >= $p returning`，写 `market_purchase` 流水；余额不足返回 `402 MARKET_INSUFFICIENT_CREDITS`。免费领取跳过这一步。
5. 创建壳包。
6. upsert 当天的日统计。

商品行不更新，所以热门商品不会形成锁热点。风险标记（同 IP、邀请关系）在事务内用已有数据计算，结果只影响 `ranked`。

### 12.2 结算任务 `settleMarketPurchases`

在调度器里新增一个阶段。用 `for update skip locked` 按 `settle_at` 领取最多 100 条到期记录。每条一个短事务：给卖家加余额，写 `market_income` 流水（幂等键防重），标记 `settled`。多副本可以同时跑，互不重复。

### 12.3 排行刷新 `refreshMarketRankings`（每 10 分钟）

一条语句从日统计汇总近 30 天的 `ranked_orders`，只更新数值有变化的商品（含需要衰减到 0 的），同时刷新 `sales_count` 和 `rating_score`。卡片上的销量最多延迟 10 分钟，评分的星数和人数是实时的。

### 12.4 运行时取内容

- **制片**：现有的 `captureRuntimePackage` 先取激活的包；若是壳包，用一条 SQL 依次关联购买记录（active）、商品、当前版本，拿到 `content_id`，再从 LRU 缓存取内容。每轮只多一次带索引的查询；`prompt_source` 按可见性取 `market_hidden` 或 `market_public`。
- **剧本**：阶段开始时如果方法是壳包，取内容并与平台默认合并成快照，写入共享快照（`account_id` 为空，内容哈希为 id），阶段钉住这个快照 id。之后版本更新不影响已开始的阶段。

### 12.5 市场首页

一次 keyset 查询商品（页长 24），关联卖家显示名（主键查找）。当前页的“已拥有”用一次 `listing_id = any($ids)` 查询判断。第一页按（类型、排序、筛选）在进程内缓存 30 秒，多副本下各自过期即可。详情页读商品行、当前版本行（不含内容）、首页评价、本人购买与试用记录；内容只在点“查看提示词”时按权限读取。

### 12.6 分析

只读 `market_listing_daily_stats`（转化率另需 `market_trial_usage` 与 `market_purchases` 按时间索引关联）。查询保护与 `/admin/user-activity` 一致：区间最多 90 天，语句超时 4 秒，结果缓存 30 秒。

| 指标 | 定义 |
|---|---|
| 成交额 / 佣金 / 卖家收入 | 区间内日统计求和（退款计负） |
| 订单数、免费领取数 | 同上 |
| 试用 → 购买转化 | 区间内首次试用的账户中，在区间内买了同一商品的比例 |
| 趋势 | 每日成交额、佣金、订单数 |
| 热门商品 / 卖家 | 按 `ranked_orders` 与成交额取前 10 |
| 待办 | 待审数、未处理举报数、待结算总额 |

## 13. 工程结构与规范对照

### 13.1 后端

遵循 `docs/architecture.md` 的 route → service → repository → data source 分层，以及 `docs/development-standards.md` 的 API 规则。

```
apps/api/src/modules/market/
  market.routes.ts               只管 HTTP：apiValidator 校验、状态码、DTO 转换
  admin-market.routes.ts         管理端路由，要求管理员身份
  services/
    listings.service.ts          上架、版本、审核、上下架
    purchases.service.ts         购买、领取、退款、收回
    settlement.service.ts        结算、追回
    trials.service.ts            试用范围校验、计数
    reviews.service.ts / reports.service.ts / moderation.service.ts
    market-analytics.service.ts
    market-policy.ts             纯函数：价格校验、佣金计算、风险判定（单测覆盖）
  repositories/
    *.repository.ts              接口
    drizzle-*.repository.ts      Drizzle 实现
  ports.ts                       MarketPackSource、MarketLedger 等端口定义
  market-scheduler.ts            结算、排行刷新、试用清理、内容回收
```

| 规范 | 落实 |
|---|---|
| 解耦 | 市场模块只依赖自己的端口。两个工作台的适配器放在组合根 `apps/api/src/app/`，由那里调用各模块已有的公开服务。因此剧本工作台的导入边界测试不受影响，市场也不 import agent 或 screenwriting |
| 唯一入口 | 两侧“取当前包内容”的入口各加一个分支，调用 `MarketContentResolver` 端口；扣款与入账只走账本仓储的条件更新；结算只在结算服务里发生 |
| 契约 | `packages/contracts/src/modules/market/*.schemas.ts`；API 通过模块子路径导入（边界检查要求）；类型由 Zod 推断 |
| 错误 | `HttpError` + 语义 code + messageKey，在 `packages/i18n` 的 api-errors 里注册。新 code：`MARKET_DISABLED`、`MARKET_LISTING_UNAVAILABLE`、`MARKET_PRICE_CHANGED`、`MARKET_INSUFFICIENT_CREDITS`、`MARKET_SELF_PURCHASE`、`MARKET_NOT_ELIGIBLE`、`MARKET_PRICE_OUT_OF_RANGE`、`MARKET_VERSION_PENDING`、`MARKET_CONTENT_HIDDEN`、`MARKET_TRIAL_EXHAUSTED`、`MARKET_TRIAL_OUT_OF_SCOPE`、`MARKET_REVIEW_NOT_ALLOWED`、`MARKET_REPORT_LIMITED` |
| 服务不碰 Hono | 由 `check:boundaries` 保证 |
| 列表 | 全部 keyset 分页，游标不透明；筛选只用有索引的结构化列 |
| 配置 | `system_settings` + RuntimeTuning 的 companion 缓存；保存时 revision CAS |
| 调度 | 作为新阶段接入现有 `BackgroundTaskScheduler`，用 `SKIP LOCKED` 领取，多副本安全 |
| 客户端路由表 | 在 `apps/api/src/client.ts` 的 ClientSchema 里手工登记 |
| 测试 | 每组路由至少一个请求级测试；测试替身放在 `apps/api/src/test/doubles/market/`；并发购买、结算、退款用 PostgreSQL 集成测试（隔离库）；类型检查用 `bun run typecheck` |
| 升级 | `apps/api/scripts/db/upgrade-creative-market.ts`，只做增量结构、可重复执行；先在 canary 的转储副本上演练，不对 canary 跑 `db:push` |
| 文档 | 实施时把模块说明用英文写进 `docs/architecture.md`，升级命令写进 `docs/setup-and-operations.md`（仓库文档要求英文；本讨论稿用中文是为了定需求） |

### 13.2 前端

```
apps/web/src/features/market/
  api/           传输层（market-client.ts）
  hooks/         React Query 查询与变更、游标分页
  domain/        纯函数：价格提示文案参数、封面模板渲染、状态到按钮的映射
  components/    市场首页、详情、试用面板外壳、上架向导、封面编辑器、评价、举报、创作者中心
  components/admin/  管理端面板
apps/web/src/routes/market.*.tsx、account.market.*.tsx、admin.market.*.tsx
```

| 规范 | 落实 |
|---|---|
| 按功能分组 | 全部放在 `features/market`；共用的封面卡片从风格库组件中抽出，供两处使用 |
| 组件 | 只用 `@mina/ui/components/*` 与 `components/form`、`components/settings`、`features/admin/components` 中已有的组件 |
| 样式 | 只用 Tailwind 工具类与语义 token；不新增功能级 CSS 文件；封面色板作为 token 写入 `globals.css` |
| 国际化 | 所有文案进 `packages/i18n/messages/{en,zh-Hans}.json`，键名语义化（`market_listing_buy`）；运行 `bun run i18n:compile` |
| 媒体 | 封面只通过 `MediaImage` 与内容接口显示 |
| 测试与验证 | Playwright 规格 `tests/creative-market-ui.spec.ts` + 配置文件，覆盖首页、详情、购买、上架向导、管理端；在 `apps/web` 内运行 `bun test`；视觉改动按 ui-design 的方法读取计算样式验证 |

## 14. 里程碑

| 里程碑 | 内容 | 完成标志 |
|---|---|---|
| M1 积分底座 | 显示规则、充值档位与支付宝充值、积分开通会员、新流水类型 | 平台 AI 关、市场开时能充值并用积分开会员 |
| M2 商品与审核 | 市场配置、标签、内容表、上架表单、封面（模板 + 上传）、版本、审核台、商品管理 | 商品能从草稿走到发布 / 驳回 |
| M3 交易与使用 | 市场首页与详情、购买 / 领取、壳包、运行时解析、隐藏模式、复制为私人包、共享快照、结算任务、排行刷新、创作者中心 | 买家在两个工作台都能跑已购包；到期入账 |
| M4 试用 | 试用剧本 / 线程、范围限制、计数、静态示例、到期清理 | 详情页能试用 |
| M5 评价与举报 | 评价与回复、举报、暂停 / 删除 / 收回 / 退款 / 追回、审计 | 违规商品能被处理且账目平衡 |
| M6 分析与验收 | 分析看板、并发与端到端测试、升级脚本 | 第 15 节全部通过 |

## 15. 验收场景

1. 市场开、平台 AI 关：A 充值 ¥10 得到 100 积分；侧栏与账单显示积分。
2. 上架资格设为 members：非会员提交被拒；A（会员）用模板做封面，标价 5、隐藏模式，提交，管理员通过。
3. B 试用两轮（消耗 B 自己的额度），然后购买：B −5，佣金 1，A 待结算 4。重复点击购买只产生一条记录、一次扣款。
4. B 在新建剧本时选用已购方法并运行：工作过程只显示标题，读取内容的接口被拒绝。
5. B 打 5 星并评价，A 回复；未购买的 C 不能评价。
6. A 发布新版本，审核通过后 B 的下一个新阶段使用新版本，已开始的阶段不变。
7. 7 天后 A 余额 +4；A 用积分续会员。
8. C 购买一个公开包，查看并复制为私人包，改动后上架：程序不拦截，审核台显示复制来源提示。B 的壳包没有出现在可上架的源包列表中。
9. 原作者举报 C 抄袭：处理页并排显示两边的首次发布时间；管理员删除 C 的商品并退款——结算期内取消结算；已结算则追回，不足部分由平台承担，账目平衡。
10. 管理员把佣金改为 10%：新订单按 10%，旧订单不变。
11. 并发：同一买家 10 个并发购买请求 → 1 条记录、1 次扣款；多副本同时跑结算 → 每单只入账一次。
12. 1,000 个买家运行同一版本的剧本包 → 共享快照表里只多 1 行。
13. 分析页的成交额、佣金、订单数与购买记录核对一致。
14. B 在英文画布里使用一个中文制片包：这次运行用平台默认，并在运行过程里提示语言不在包中；购买确认框事先提示过语言。
15. 非会员（`requireMembership` 开启）可以购买，但试用和使用时收到 402 与开通会员入口；详情页提前提示“使用需要会员”。
16. UI 检查：所有新页面没有原生表单控件、没有写死的文案和颜色；在 `apps/web` 内运行 `bun test` 通过；读取计算样式核对控件高度、圆角、悬停色。

## 16. 风险

- **剧本结构演进**：剧本包依赖平台的阶段结构。内容记录了 `structure_tag`；平台结构变化后，不兼容的商品自动暂停并提示卖家更新，已购用户回落到平台默认方法，详情页提示原因。
- **隐藏模式不是绝对保护**（见第 5 节）。
- **积分与会员定价**：卖家收入不能提现，但能买会员，相当于平台用会员服务兑付卖家收入。会员的积分价要考虑这一点。
- **没有额度的用户无法试用**，只能看静态示例。

## 17. 已确认（2026-10-19）

| # | 决定 |
|---|---|
| Q1 | 市场与平台 AI 都关闭时，积分余额大于 0 的账户继续显示积分入口（只能用来开会员）；余额为 0 则隐藏 |
| Q2 | 卡片销量由排行刷新任务更新，最多延迟 10 分钟 |
| Q3 | 已审核版本的内容永久保留；只被驳回 / 撤回版本引用的内容 30 天后回收 |
