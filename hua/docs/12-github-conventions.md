# 12 · GitHub 协作规范（共用一个账号）

> 适用于所有人（B0 与 E1–E4）。配置文件的样板在 [templates/github/](templates/github/)，F6 时放进仓库的 `.github/` 与 `hua/scripts/`。
> 核心思路：**GitHub 账号是共用的，但每一次提交、每一个 PR、每一次审查都能对应到具体的人和具体的任务**。

---

## 1. 共用账号带来的限制，以及怎么弥补

| 限制 | 弥补 |
|---|---|
| GitHub 上所有提交都显示为同一个账号 | 每个人在本机设置自己的 `user.name`（工程师 ID）；**每个人用自己的 SSH 密钥签名提交**，CI 校验签名与工程师 ID 一致 |
| PR 作者不能批准自己的 PR，同账号的「Approve」不能用 | 用 `/approve <工程师ID>` 评论代替，由 `review-gate` 检查作为必需的状态检查（§7） |
| 账号密码共用，有人离开时风险大 | **不共享密码**：账号密码与 2FA 只由账号所有者（产品负责人）保管；每个人只在账号上登记自己的 SSH 密钥（标题写工程师 ID），离开时单独删除 |
| GitHub 审计日志区分不了人 | 以签名提交、提交 trailer 和周报为准 |

> 如果以后条件允许，改为 GitHub 组织 + 每人一个账号会更好；本文的提交与任务规范仍然适用。

## 2. 身份：工程师 ID

- **角色 ID** 跟着工程块走，人换了角色 ID 不变：`B0`、`E1`、`E2`、`E3`、`E4`。
- **工程师 ID** = 角色 ID + 姓名拼音，例如 `E2-zhangsan`。人员更换时只换后半段（`E2-lisi`），历史记录仍然可以按角色追溯。
- 登记在 `.github/engineers.yml`（ID、姓名、负责的工程块、SSH 签名公钥、起止日期），变更需要 B0 批准。
- B0 当前由 Claude 担任，工程师 ID 为 `B0-claude`；B0 的提交还会带上 `Co-Authored-By: Claude …` trailer。

**每个人在自己电脑上执行一次**：

```bash
git config user.name  "E2-zhangsan"
git config user.email "<共用账号的 noreply 邮箱>"
git config gpg.format ssh
git config user.signingkey ~/.ssh/hua_e2_zhangsan.pub
git config commit.gpgsign true
git config commit.template .github/commit-template.txt
```

然后把同一把公钥同时添加到 GitHub 账号的「Authentication key」和「Signing key」（标题写 `E2-zhangsan`），并在 `.github/allowed_signers` 中增加一行。

## 3. 任务 ID

- 每个任务都有 ID：来自 [07 Backlog](07-backlog.md)（例如 `MED-1`、`CNV-2`）；backlog 之外的工作（缺陷、临时任务）使用 `GH-<Issue 编号>`。
- **每个任务对应一个 GitHub Issue**，标题为 `[MED-1] 媒体库：导入与去重`；标签：`owner:E2`、`block:B2`、`type:feat`；里程碑：`M1`。
  - 入职登记的任务 ID 固定为 `ONB-<角色>`（例如 `[ONB-E2] 登记 E2-codex 与 SSH 签名公钥`，提交中写 `Task: ONB-E2`），标签 `owner:E2`、`type:chore`，里程碑 `M0`。
  - 可用标签：`owner:E1…E4`、`block:B1…B8`、`type:feat|fix|chore|docs|spike|test|refactor`、`b0`；不使用 GitHub 默认标签（enhancement、documentation 等）。
- **由审查人合并 PR**（2026-12-13 产品负责人决定）。每个 PR 由一名非作者工程师审查：作者在 PR 正文的 `Reviewed-by:` 中指定审查人，默认 E1↔E2、E3↔E4 互审，跨模块的 PR 选受影响最大的模块负责人。审查人负责代码细节，评论 `/approve <ID>` 或 `/changes <ID>`；`ci`、`commit-check`、`review-gate` 全部通过后，由**审查人** squash 合并，最终提交信息带 `Task`、`Engineer`、`Reviewed-by`。作者不合并自己的 PR；除 B0 维护 `hua/docs/` 中的规划文档与 STATUS 外，任何人不直接推送 `main`。所有人共用一个 GitHub 账号，分支保护约束不了任何人，这些规则靠自觉执行。
- **需要 B0 的 PR**：修改 `.github/review-rules.yml` 中列出的方向性路径（ADR、共享契约、核心层基线、云端 API、`.github`）时，`review-gate` 还要求 `B0` 的 `/approve`。B0 只看方向、架构边界与验收标准，批准后仍由审查人合并。模块规格与工程块文档由审查人审查合并，B0 事后通读。
- **开发阶段提速规则**（2026-12-13 产品负责人决定）：审查只做一轮，`/changes` 只用于正确性缺陷、与契约或方向不符、安全与密钥问题，其余写成「建议（不阻塞）」并直接 `/approve`，由作者在后续 PR 处理；批准之后的追加推送不需要重新批准，审查人合并前看一眼新增的提交；后续模块的规格与第一个实现 PR 一起提交，不单独开规格 PR；界面变更附 2–3 张关键界面截图（注明提交与模型模式；用 `gh pr comment <N> --body "…" --attach a.png` 上传，评论里只写文字不算附图），不要求演示 GIF；合并只需要 `commit-check`、`review-gate` 与 Linux `ci`，桌面打包、性能基准、e2e 不挡合并。**合并自动执行**：审查人的批准晚于最新提交、上述检查全部通过时，`hua/scripts/auto-merge.sh`（keepalive 每轮运行）自动 squash 合并，提交信息为 PR 标题加 `Task`、`Engineer`、`Reviewed-by`；批准后又有推送的，由审查人看过新增提交后手动合并。提交 trailer 由 `prepare-commit-msg` 钩子按分支名自动补齐；每次提交后 `post-commit` 钩子打印待办（`hua/scripts/inbox.sh`）。
- Issue 正文写明目标、验收标准（来自模块规格与 DoD）、依赖。
- 所有 Issue 放在 GitHub Projects 看板上，列为：待办 → 进行中→ 审查中 → 已完成。

## 4. 分支

`<角色ID小写>/<任务ID>-<简述>`，例如 `e2/MED-1-media-import`。以当天合并为目标；PR 不设行数上限，以一个可验证的功能为单位。

## 5. 提交信息

```text
<type>(<scope>): <概要，72 个字符以内>

<为什么改、改了什么（可选）>

Task: MED-1
Engineer: E2-zhangsan
```

| 部分 | 规则 |
|---|---|
| type | `feat` 新功能 · `fix` 修复 · `refactor` 重构 · `perf` 性能 · `test` 测试 · `docs` 文档 · `build` 构建 · `ci` · `chore` 杂项 · `revert` 回退 |
| scope | 模块或包名：`media`、`canvas`、`gen-tasks`、`cloud-space` 等 |
| 必需的 trailer | `Task:`（任务 ID）、`Engineer:`（工程师 ID） |
| 可选的 trailer | `Refs: #123` · `Breaking-Change: <说明>` · `Refs: dsh@<官方提交>`（人工移植官方修复时） · `Assisted-by: <AI 工具>` · `Co-Authored-By:` |

**CI 的 `commit-check` 会检查每个提交**：格式正确；带有 `Task` 与 `Engineer`；`Engineer` 在 `engineers.yml` 中且处于在职状态；提交的 SSH 签名能用 `allowed_signers` 验证，并且签名人就是 `Engineer`；分支前缀与 `Engineer` 的角色一致。

## 6. PR

- **标题**：`[MED-1] feat(media): 导入时按 sha256 去重`
- **正文**：使用[模板](templates/github/pull_request_template.md)，包括任务、执行人、审查人、变更内容、验证方式、DoD 清单、截图；用 `Closes #<Issue>` 关联 Issue。
- **合并方式**：只允许 squash merge。仓库设置为「默认使用 PR 标题与描述作为提交信息」。PR 模板最后是 trailer 块（`Task`、`Engineer`、`Reviewed-by`），所以 squash 之后 `main` 上的每个提交都带着这些信息。
- **`main` 的保护规则**：必须通过 PR 合并；必需的检查为 `ci`、`commit-check`、`review-gate`；线性历史；禁止强推；要求提交签名。

## 7. 审查

GitHub 的「Approve」不能用，所以用评论代替：

| 评论 | 含义 |
|---|---|
| `/approve self` | 仅限 [16 §2](16-task-dispatch.md#2-额度池槽位与身份) 的自审任务。作者列出检查项与实际运行的检查。 |
| `/approve E3-wangwu` | 审查通过（评论里同时写审查意见） |
| `/changes E3-wangwu` | 需要修改；作者修改后重新请求审查 |

命令写在评论**第一行开头**，ID 是**发命令的审查人自己的** ID，正文用真实换行（`--body-file` 或多行字符串，不要写字面 `\n`）。作者回复审查意见时不以 `/approve` 或 `/changes` 开头，否则会被门禁计为一次审查结论。

`review-gate` 检查（作为必需的状态检查）：

自审要求 PR 正文单独一行写 `Closes #<编号>`，只关联一个任务，`Task` 与 Issue 标题中的任务 ID 一致。只有 Issue 带 `review/self` 且无 `review/cross` 时，才接受 PR 作者在最新非同步提交和最后一次 `/changes` 之后的 `/approve self`。同步 main 时，自审与交叉审查都保留原批准。自审门禁只跳过通过 `commit-check` 同一规则验证的同步合并，要求 GitHub 已验签的 `web-flow` 提交、一个父提交来自 main，且文件树与无冲突合并结果一致。改到方向性路径或数据库迁移时，门禁把 Issue 改为 `review/cross`。PR 中的 `Reviewed-by` 预留给升级后的交叉审查人，自审合并时提交记录写 `Reviewed-by: self`。

交叉审查（含未标等级的任务）要求如下。

1. 存在至少一条 `/approve <工程师ID>`，且审查人 ≠ PR 的执行人；在最后一次 `/changes` 之后（批准后的追加推送不使批准失效）；
2. 修改了方向性路径时（`.github/review-rules.yml` 中列出：ADR、`@hua/contracts`、`@hua/ids`、核心层基线代码、云端 API、`.github`），还必须有 `B0` 的 `/approve`；
3. PR 正文中的 `Reviewed-by:` 与 `/approve` 的审查人一致。

审查规则：模块内部实现与 Service Definition 由 1 名工程师审查（接口变更时选使用方模块的负责人）；方向性路径另需 B0 的 `/approve`。审查人每次继续工作前先处理请自己审查的 PR，审查请求优先于自己的任务。

> 由于评论都来自同一个账号，这一机制建立在团队诚信之上；提交的作者身份由 SSH 签名保证。

## 8. 「完成事项」怎么登记、怎么查

**一个任务算完成**：PR 已合并 + Issue 已自动关闭 + 看板状态为「已完成」+ PR 中的 DoD 清单全部勾选。

**查询**（`main` 上的每个提交都带 trailer）：

```bash
# 某人完成的所有任务
git log main --grep "Engineer: E2-" --format='%h %s'
# 某个任务的全部提交
git log main --grep "Task: MED-1"
# 按任务与工程师列出本周的合并
git log main --since="1 week ago" --format='%(trailers:key=Task,valueonly,separator=%x2C) | %(trailers:key=Engineer,valueonly) | %s'
```

**周报**：`hua/scripts/weekly-report.ts` 按 `Engineer` 与 `Task` 汇总上一周合并到 `main` 的提交，生成 `hua/docs/reports/<年>-W<周>.md`；B0 每周一提交，并与看板核对。里程碑结束时用同样的方式生成交付清单，附在验收记录中。

## 9. 密钥与权限

- CI 中的签名证书、云端部署密钥等，作为仓库 Secrets，由账号所有者配置；工程师不接触。
- 每个人的 SSH 密钥只放在自己的电脑上，不复制、不共享。
- 人员离开时：从 GitHub 账号删除他的 SSH 密钥；在 `engineers.yml` 中填写结束日期；从 `allowed_signers` 中移除。
