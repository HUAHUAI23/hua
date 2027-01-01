# @hua/tool-playbooks

Host 提供 `ctx.playbooks` 后，插件在 Agent 会话中注册工作台工具。普通对话也可在文字创作域创建和读取作品，`playbook_create_from_text` 未指定方法时使用共用的默认方法。创建后可从回执打开该作品。方法发布和作品创建由工作台校验引用、原文版本与集目录。

`playbook_export_work` 接收作品 `scriptId`、会话可写目录下的 `path`（.txt 或 .md）和可选的 `range`（`final` 或 `all`）。导出单独请求用户确认路径和缺稿提示，完全权限会话也需确认。确认后独占新建文件。同名文件保留。没有可导出的已采用稿件时返回 `blocked`。写作方法 JSON 沿用 `playbook_export`。

`playbook_create` 省略 `methodId` 时发布仅供作品引用的内置短剧创作快照，不增加个人方法或改变默认选择，`language` 可选 `zh-Hans`（默认）或 `en`。指定已发布的方法时沿用该方法的语言。

`playbook_read` 的 `models` 视图分页列出可选模型。

`playbook_publish` 用 `formatVersion: 2` 发布含阶段指导与共享模块库的方法。步骤用 `modules` 指定固定键，用 `mayActivate` 指定按需键，用 `checkpoint` 选择确认方式，用 `model: { provider, model }` 指定模型，省略时跟随作品。方法摘要展示键、确认方式和末步成果名，省略指导与模块正文。

用 `playbook_read` 的 `prompt` 视图传方法 ID 和步骤位置，按 offset 续读本步指导与运行时材料清单。修改内置方法时用 `playbook_publish` 提交完整个人版本并传 `purpose: "activate"`。仍有步骤引用的模块须先从步骤移除。

`playbook_read` 的 `methods`、`scripts` 列表按 `next.before` 续页。指定 `id` 后，`method`、`episodes`、`materials`、`history` 和 `changes` 按 `next.offset` 续页，每页默认 2 条，最多 20 条。`history` 和 `changes` 续页时请传回原读取位置，每页回执均以顶层 `position` 记录本次焦点，变化条目中的位置只标识依据来源。`script` 返回当前或指定位置的动作、检查点和阻塞摘要。交接返回有效 DOC 版本和作品人物副本，过期时保留阻塞路径。分集交接成功时返回 `episodeId`，包含 `scriptId` 和永久集键 `episode`，用于标识作品中的分集。全剧交接时该字段为 `null`。`position.episode` 只用于工作台定位。卡片使用工具结果中的 `hua.playbook.v1`，不读取原文、方法指令或最新稿。展示元数据保留 Host 核验的作用域与来源画布 ID，供点击后定位，模型摘要省略这两个字段。

在文字创作会话中，助手按用户意图决定是否写作。修改意见默认针对当前作品的阶段、步骤和集号，沿用工作区提供的修订和待审运行 ID，普通问题不触发写作。

重跑前和待审时都可用 `playbook_read` 的 `references` 逐页读取参考名和版本。`referencesConfirmed` 为真时沿用原选择，否则遇到 `pendingVersion` 时请作者选择，先通过 `playbook_amend` 逐份采用再重新读取，或向 `playbook_run` 传入当前 `referenceKey` 使用采用稿。`fromScratch` 仅用于从头重写。作者选择保持不变时，向 `playbook_amend` 传入采用稿和 `script` 返回的 `keepChanges`。

`playbook_run` 的 `candidateRunId` 指向待审稿。传 `authorRequest` 时在候选上修改，作者手改过时可随附完整 `candidateText`。省略要求时从头重写。`playbook_read` 的 `candidates` 列出历史候选，`playbook_decide` 的 `restore` 用 `restoreRunId` 换回同修订的历史候选。

写作途中 `check_task` 返回当前阶段 `phase`、已写字数 `characters` 和能否续写 `continuable`。要求改变后续内容时先核对一次，仍在写且可续写才用 `cancel_task` 停下。还没有正文或正文不符合要求时保留当前任务，告诉用户写完再改。`playbook_run` 的 `continueRunId` 指向停下的运行，保留已写出的全部正文，按 `authorRequest` 从断点接着写，本轮不结束，助手随后说明怎么处理。改写停下时须同时传回 `check_task` 返回的 `candidateRunId`。两个运行 ID 均不可传空串。`playbook_read` 的 `script` 在 `unfinished` 中说明有没有可接着写的正文，`unfinished` 视图分页返回正文。

写作失败时，`check_task` 的 `reason` 和 `playbook_read` 的 `stopped.reason` 提供失败原因与下一步。分集连写因写作失败暂停时，按连写 ID 查询的 `reason`、作品的 `autoWrite.reason` 与总任务通知使用同一条诊断。结果未确认时先核对任务和用量，勿自动重试。

单步和连写在派发前复核作品知识库资料。资料有变时需要重新估价。

`playbook_run` 是模型写作 job，不触发生成审批。`playbook_auto_write` 按分集阶段与终点集逐币种汇总估价，在授权目标中列出各币种上限。通用花费策略检查首个币种，工具在询问前核对其余币种，Host 在启动前复核全部币种，扣除本次调用自己的预留。`playbook_auto_write` 作为 `spend` job 沿用当前会话的「生成前问我 / 直接生成」权限和会话预算，通过审批后调用 `ctx.playbooks.startAutoWrite` 逐集自动采纳推进；`check_task` 和 `cancel_task` 均接受连写 ID（`autoWriteId`）或单步运行 ID。回执的 `model` 返回实际提供方和模型 ID，指定模型缺失时另附 `warning` 说明已跟随作品。未设预算时可用缺价模型写作，回执省略金额，按实际 token 记录用量。`authorRequest` 只用于本轮。自动确认步骤在检查通过后自动采纳，其余步骤等待作者确认。agent-kit 与 huaPolicy 审核位置、预期修订、请求 ID、报价、目标和输入版本，派发前再次核对。运行回执包含可用的 job 和链 ID。`cancel_task` 与 `check_task` 将运行 ID 填入 taskId，分别请求取消和核对，未知结果不自动重试。`playbook_decide` 和 `playbook_amend` 每次单独请求作者确认，不继承花费许可。
作品和分集工具见 [AGT-TOOLS](../../../docs/modules/AGT-TOOLS.md)。从文档或粘贴原文创建作品时不传集数，粘贴原文以请求 ID 去重。`playbook_create` 按 [PLY](../../../docs/modules/PLY.md) 复制本工作区文档的当前版本。创建回执的 `document` 与作品详情的 `source` 指向作品原文，详情的 `document` 指向当前位置的采纳稿，均可交给 `doc_read`。当创建回执或 `playbook_read` 的 `script` 视图给出 `suggestedEpisodeCount` 时，用 `playbook_episode_count` 提议总集数并请求一次确认。后续改总数也需确认，缩减时提示移除的集号范围。编辑使用读取到的修订，删除作品或分集时单独请求作者确认。

Host 构造工作台时，在同步的 `canAccess` 中对照 `getPlaybookToolInvocation()`（以及兼容的 `getPlaybookToolAccess()`）校验发起会话与文字创作域（包括按运行 ID 取消或核对），在 `origin` 中用作品会话接收写作结果，在 `approved` 中对经 `agent-kit` 与 `huaPolicy` 放行的报价调用其 `approved(quote)`。凭据仅在本次同步服务调用期间有效。工具不注册第二套工作台或持有 CHN 的写入凭据。

`playbook_read` 的 `methods` 首页包含内置入口 `builtin`，空项目也可用。用 `method` 读取步骤，`playbook_export` 导出完整原文，`playbook_copy` 新增个人副本。以上操作可传 `language` 选择内置原文，默认 `zh-Hans`，英文用 `en`。内置入口不接受重命名或删除。

方法库支持 `playbook_copy`、`playbook_rename_method`、`playbook_delete_method` 和 `playbook_activate`。重命名返回新 ID，默认选择跟随新 ID。激活时传 null 恢复内置方法。删除和 `playbook_import` 经用户确认后才写入；导入前展示名称、阶段数和模块数。`playbook_export` 按 offset 返回可拼接的 JSON，含完整方法指导，只在用户要求导出时使用。

`playbook_rewrite_selection` 改未完成稿时传回 `playbook_read` 的 `unfinished` 视图返回的 `draft`，含运行 ID、作品修订号和全文标识。跨页选区须来自同一份正文。作者单次确认后，`replaceUnfinished` 在事务内复核运行和完整原文，只更新停下的正文，保留原候选，不保存 DOC、不启动写作。过期时重新读取并请作者确认。

文档稿件工具按作品、位置与当前 `draft`（文档 ID、版本）核对作用域。`playbook_revisions` 每页 10 项，指定版本后返回该次修改的序号和前后各 120 字的摘要。`playbook_rewrite_selection` 按原文精确匹配，重复时需指定 UTF-16 起点。`playbook_undo_change` 和 `playbook_redo_change` 支持整次或按序号处理。发生重叠时先返回冲突，请作者逐处选择。展示差异并单次批准后再次核对版本，追加 DOC 稿件，不自动采纳。

从 `playbook_read` 的 `history` 取得检查点 ID。`playbook_continue` 从该结果继续，`playbook_redo_step` 将这一步置为待写。工具展示稿件、版本和受影响的后续步骤，作者单次批准后复核预览，返回新稿件版本、检查点、修订和写作位置。两者均不启动模型。

用 `playbook_read` 的 `characters` 分页查看作品人物、所选状态、来源与差异。用 `playbook_character_add` 新增，`playbook_character_edit` 只提交改动字段，`playbook_character_merge` 合并设定，`playbook_character_delete` 删除，`playbook_character_select` 提交该步全部人物 ID。

`sync` 列出整理状态和未整理原因。解决模型或预算问题后，用 `playbook_character_retry` 重试同一作品中 `failed` 的检查点。`unknown` 不可重试。人物表在本机免费读取，正文由作品对话模型整理并记入写作用量，不受直接生成设置限制。

作品资料用 `playbook_material_add` 添加、`playbook_material_rename` 改名、`playbook_material_replace` 按版本替换、`playbook_material_remove` 移除。文字附件传原文件名与完整正文。用 `playbook_read` 的 `materials` 读取指定位置的选择、文档 ID 和当前版本，正文用 `doc_read`。用 `playbook_material_select` 提交该步全部参考 ID，空列表清除选择。

导出作品写入文件期间阻止更新重启。

批量更新用 `playbook_read` 的 `affected` 视图核对位置、检查点和原因，给 `playbook_run` 传按返回顺序勾选的 `syncDrafts` 和首份位置。每份决定后重读 `script` 的 `pendingSync`，再更新下一份。失败或取消后等待作者确认重试。

用 `playbook_read` 的 `suggestions` 视图按位置分页查看更新候选的对照。作者明确选择后，`playbook_decide` 传 `action: adopt` 和升序的 `acceptChanges` 序号。省略序号表示接受整份，全部放弃传 `reject`。
