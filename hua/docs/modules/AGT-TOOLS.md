# 模块规格：AGT-TOOLS 助手工具清单

- 负责人：B0（方向）；清单细化由 AGT-CAP-0（#813）完成
- 状态：方向已定（产品负责人，2026-12-25），清单为草案
- 相关：[总体计划 §2](../00-master-plan.md)、[TOOL-CNV](TOOL-CNV.md)、[CHN](CHN.md)、[PLY](PLY.md)、[REF](REF.md)

## 1. 规则

1. **一个工具就是一个真正的能力。** 名字用「动作 + 对象」，用户听得懂，例如连接节点、抽取资产、写分镜表。只看名字和一句说明就知道何时用。
2. **原子。** 一个工具只做一件事，产出一种结果。不用参数在多种能力之间切换，不需要先查目录才知道能做什么。
3. **内部步骤不是工具。** 估价、采样、绑定、核对回执、编译预览、应用候选属于某个能力的实现，由服务自己完成，不交给模型拼装。
4. **同一动作可以批量。** 一次新建多个节点仍是一个动作。把新建、修改、连线混在一个工具里则不是。
5. **组合由助手完成。** 不提供「一键做短片」这类包办流程的工具。做法写在操作指南中，按需读取。
6. **通用动作只有一份。** 查询进度和取消对所有后台任务共用一套，不按模块重复提供。
7. **结果说清产出和下一步可用的 ID**，让下一个工具能直接接上。生成类工具直接调用即可：权限为「生成前问我」时系统问一次，为「直接生成」时立即执行。没有估价工具，也没有单独的价格确认。
8. **数量用加载方式控制，不用合并控制。** 清单过长时按领域按需加载，不为省 token 把不同能力塞进一个工具。

判断方法：如果说明里需要写「当参数 X 为 A 时做这个，为 B 时做那个」，或者要写「先调用另一个工具准备」，就应当拆分或收回实现内部。查看资料取得 ID 不算准备步骤。

## 2. 目标清单（草案）

| 领域 | 工具 | 现状 |
|---|---|---|
| 画布 | `split_text_to_canvases` 按位置逐字拆分长文本 | 工作区内的画布和文本节点 ID、遗漏范围与字数、可用 `undo_edit` 整批撤销的 batchId |
| 画布 | `undo_edit` 撤销、`redo_edit` 重做 | 当前会话在当前画布的原始调用 ID 和新序号 |
| 画布 | 读画布；新建节点；修改节点；移动节点；删除节点；连接节点；断开连接；编组；解组；选用版本 | 新建只支持文本和生图，修改只支持文本；断开、选用版本缺失；解组混在 `canvas_remove_nodes` 中 |
| 文字创作 | `playbook_continue` 从旧结果继续，`playbook_redo_step` 重做历史步骤 | 展示受影响的步骤与稿件，经作者确认返回位置、检查点和新版本 |
| 文字创作 | `playbook_export_work` 导出已采用的作品正文，可包含各阶段成果 | 确认缺稿后新建 TXT 或 Markdown 文件，返回路径 |
| 文字创作 | `playbook_revisions` 查稿件版本和修改明细，`playbook_rewrite_selection` 经作者确认改写未完成稿或文档选区 | 版本、作者、时间和修改序号，确认差异后返回未完成稿的运行 ID 和正文标识，或文档 ID 和版本 |
| 文字创作 | `playbook_undo_change` 撤销指定修改，`playbook_redo_change` 重做指定修改 | 逐处冲突或确认后的稿件新版本，保留后续编辑 |
| 文字创作 | `playbook_create_from_text` 原文建作品，`playbook_create` 从已有文档建作品 | 返回作品 ID、位置和修订，新建原文同时返回文档 ID 和版本 |
| 文字创作 | `playbook_rename` 重命名、`playbook_archive` 归档、`playbook_unarchive` 取消归档、`playbook_delete` 删除 | 返回作品 ID 和新修订，删除经确认返回已删 ID |
| 文字创作 | `playbook_material_add` 添加文字或附件、`playbook_material_replace` 替换正文 | 资料文档 ID、版本与作品修订 |
| 文字创作 | `playbook_material_rename` 改名、`playbook_material_remove` 移除、`playbook_material_select` 选择步骤参考 | 作品 ID 与修订，`playbook_read` 的 materials 视图列出资料和选中状态 |
| 文字创作 | `playbook_episode_count` 经确认建立或修改总集数、`playbook_episode_add` 增集、`playbook_episode_rename` 改集标题、`playbook_episode_delete` 确认后删集 | 返回作品 ID、新修订和集数 |
| 写作 | 写剧本；改剧本；写分镜表；改分镜表 | 写剧本与写分镜藏在 `chain_run` 的参数中 |
| 资产 | 抽取资产、列出、读取、新建、修改、删除、生成资产图、挂图、选用和移除图片 | `extract_assets` 供用户勾选候选。`create_asset`、`update_asset` 返回资产引用，`delete_asset` 先列出引用分镜和节点。`generate_asset_images` 提交后返回逐项任务和节点，后台通知报告关联图片引用及失败项。`asset_attach_image`、`adopt_asset_image`、`remove_asset_image` 返回图片引用 |
| 提示词包 | `prompt_pack_list` 列出包和当前选择，`prompt_pack_read` 读取模块，`prompt_pack_preview` 预览三段提示词，`prompt_pack_export` 导出 JSON | 返回包 ID 与版本、模块键与内容、预览文本或可导入文件内容 |
| 提示词包 | `prompt_pack_create` 新建、`prompt_pack_copy` 复制、`prompt_pack_import` 导入、`prompt_pack_rename` 改名与说明、`prompt_pack_activate` 激活、`prompt_pack_delete` 删除 | 单次确认后返回包与版本或已删除 ID |
| 提示词模块 | `prompt_module_add` 追加、`prompt_module_edit` 修改名称、正文或开关、`prompt_module_move` 移动、`prompt_module_delete` 删除 | 展示差异并确认后返回包版本和有序模块键，冲突保留双方内容 |
| 风格 | 设定画面风格 | 藏在 `chain_run` 中 |
| 分镜到画布 | 把分镜表放到画布 | 拆成 `chain_compile`、`chain_apply` 两步 |
| 模型 | `list_models` 查询可用性、能力和参数；`read_model_source` 查询来源；`select_model_source` 切换来源 | 模型目录或指定用途当前来源，生成仍走原审批 |
| 生成 | 生成图片；生成视频；`flow_run` 运行单节点、流程组、普通组或指定成员；`run_downstream` 从节点运行到下游 | 按选定节点汇总审批，返回运行 ID |
| 看与审 | 看图片；看视频；审阅镜头 | 看图与抽帧合在 `media_view`；看片与审阅藏在 `chain_run` 中 |
| 参考片 | 拆解参考视频；设定复刻范围；读取拆解 | 七个工具，含采样、绑定等内部步骤（#809） |
| 文档 | 列出；读取；新建；保存；查看历史；恢复旧版本 | 历史与恢复缺失 |
| 文件 | 导入到画布；从画布导出 | 已有：`canvas_import_media`、`canvas_export_media` |
| 成片 | 合成成片 | 已有 |
| 后台任务 | 查询进度 `check_task`；取消 `cancel_task` | taskId 接受任务 ID、运行 ID 或本会话提交回执的 jobId。返回状态、进度、已确认费用、费用是否待核实、结果 ID 和失败码 |
| 通用 | 运行程序；读写文件；上网；操作电脑；子任务 | 底座已有；电脑操作未启用（#807） |

文字创作的阶段推进、确认和改稿沿用同一套写作工具，工作台只决定当前作品和阶段。

## 3. 验收

- 每个工具的说明不超过三句：做什么、何时用、产出什么。
- 用一组真实说法检验选择是否正确，例如「把这段剧本里的角色和场景抽出来」「给第三镜换个更暗的画面」「把这两个节点断开」。记录首选工具的正确率，改动前后对比，不允许下降。
- 旧会话中的旧工具卡片仍能显示。旧工具名不再提供给模型。
- 一条检查：新增工具须在本清单登记领域、动作和产出。
