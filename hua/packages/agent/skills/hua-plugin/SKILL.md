---
name: hua-plugin
description: 用户要制作、修改或排查 Hua 插件，或要在界面上增加入口、面板、工具时使用。
---

## 先确认要做什么

弄清插件做什么、出现在哪里、要不要花钱生成。能用合理默认值补全的细节不追问。用户只是询问或要方案时，不写文件，也不安装。

打包格式、界面插槽、图标和排错方法见 `dsh-doc` 技能中的插件开发部分。本指南只说明 Hua 开放的能力，两者不一致时以本指南为准。

用户要改内置插件时，说明应用更新会覆盖这些改动，另建独立用户插件，不改安装目录。接入生成服务、中转站或修改生成插件时，改用 `model-plugin` 技能。

## 制作步骤

1. 在当前工作目录新建一个文件夹，照文末示例写文件，先做能用的最小版本。包名、条目 `id`、工具名和客户端 `id` 都换成自己的，不与已有插件重名。
2. 用 `plugin_manager` 的 `install_bundle` 安装，`target` 写文件夹的绝对路径。不自己运行 pnpm，不改 Hua 的配置文件。
3. 看返回的 `application`。`applied` 表示已生效；`restart-required` 表示要重启 Hua，把原因告诉用户；`failed` 时按 `error` 修好后重新安装。
4. 实际调用一次新工具，或请用户看一眼新界面，再说明入口在哪里、哪些没有验证。
5. 停用、启用和卸载用 `set_bundle` 与 `remove_bundle`，用户也可以在「插件」页操作。

## 可以使用的 Hua 能力

插件工具在 `execute(args, exec)` 中用 `ctx.tools.execute()` 调用助手已有的工具，并传入 `exec.agent` 和 `exec.signal`。读写的是当前对话的画布，撤销、权限和花费确认都与助手直接调用相同。参数以你手中的工具说明为准，常用的有：

| 用途 | 工具 |
|---|---|
| 读取画布的节点与连线 | `canvas_read` |
| 增加、修改、移动、删除节点 | `canvas_add_nodes`、`canvas_update_node`、`canvas_move_nodes`、`canvas_remove_nodes` |
| 连线与编组 | `canvas_connect`、`canvas_disconnect`、`canvas_group` |
| 查看可用的生成模型 | `list_models` |
| 生图、生视频 | `generate_image`、`generate_video` |
| 查看任务进度 | `check_task`、`list_tasks` |
| 读取角色、场景和道具 | `asset_list`、`asset_read` |
| 读取和新建文档 | `doc_list`、`doc_read`、`doc_create` |

- 成功时结果在 `result.value`；`result.isError` 为真时读 `result.error.message`，停下并报告，不自动重试。
- `generate_image` 和 `generate_video` 只接受已有节点的 `nodeId`，先建好带模型和提示词的节点。它们返回时任务已提交，成片要等任务完成。

## 花费与安全

- 安装他人提供的插件前，先告诉用户：插件可访问本机文件和已保存的密钥，只安装信任的来源。得到用户确认后再调用 `install_bundle`。用户自己让你编写的插件不用重复提醒。
- 生成必须走上表的工具，由 Hua 按用户的「生成前问我」或「直接生成」处理。不得读取或保存用户的密钥。
- 只在用户明确要出图或出视频时提交生成。插件启动、定时器和界面渲染中不提交。
- 工具说明里写清会不会花钱。用户拒绝花费时，保留已建节点并停止。
- 不直接读写 Hua 的数据库和画布文件。
- 界面文字用中文，颜色使用 `--dsw-alias-*` 变量，不写死色值，明暗主题都要看得清。

## 画布工具示例

这个插件给助手增加 `quick_shot` 工具：读取画布，新建生图节点，按需提交生成。它还在输入框下方显示一行提示。只需要工具时删掉 `client.js`、`./client` 导出和 `dsh.client`；只需要界面时让 `index.js` 导出空的 `apply()`。
