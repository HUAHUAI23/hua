# EXT-4 停用生成插件

由 `plugins.electron.ts` 在 E1 隔离的完整 Electron 应用中截取，使用当前产品主题。改动前把五个客户端包换回 `d18984475` 重新打包，Host 相同。插件是 `hua-plugin` 技能自带的 River 示例，回放环境不联网：图片返回 `river-mountain.png`，视频受理后一直生成。`river-mountain.png` 裁自 `reference/mina/apps/web/public/images/mina-cinematic-wall.webp`。

## 画布节点

停用插件后，成片仍在，选中节点提示「模型不可用」并可换模型。进行中的视频显示「已暂停」和处理方法。改动前节点只说「请先选择模型」，视频一直显示「生成中」。

| 完整窗口 | 改动前 | 改动后 |
|---|---|---|
| 1440×900 亮色 | ![画布节点改动前 1440×900 亮色](before-canvas-1440-light.png) | ![画布节点改动后 1440×900 亮色](after-canvas-1440-light.png) |
| 1440×900 暗色 | ![画布节点改动前 1440×900 暗色](before-canvas-1440-dark.png) | ![画布节点改动后 1440×900 暗色](after-canvas-1440-dark.png) |
| 1024×700 亮色 | ![画布节点改动前 1024×700 亮色](before-canvas-1024-light.png) | ![画布节点改动后 1024×700 亮色](after-canvas-1024-light.png) |

## 任务列表

厂商已受理视频任务。插件停用后可停止本地跟踪，界面提示厂商仍可能计费。

| 完整窗口 | 改动前 | 改动后 |
|---|---|---|
| 1440×900 亮色 | ![任务列表改动前 1440×900 亮色](before-tasks-1440-light.png) | ![任务列表改动后 1440×900 亮色](after-tasks-1440-light.png) |
| 1440×900 暗色 | ![任务列表改动前 1440×900 暗色](before-tasks-1440-dark.png) | ![任务列表改动后 1440×900 暗色](after-tasks-1440-dark.png) |
| 1024×700 亮色 | ![任务列表改动前 1024×700 亮色](before-tasks-1024-light.png) | ![任务列表改动后 1024×700 亮色](after-tasks-1024-light.png) |

## 连接与密钥

重启后插件仍停用。连接和密钥保留，菜单中只有删除。改动前仍显示测试与管理，Host 会拒绝保存。

| 完整窗口 | 改动前 | 改动后 |
|---|---|---|
| 1440×900 亮色 | ![连接与密钥改动前 1440×900 亮色](before-settings-1440-light.png) | ![连接与密钥改动后 1440×900 亮色](after-settings-1440-light.png) |
| 1440×900 暗色 | ![连接与密钥改动前 1440×900 暗色](before-settings-1440-dark.png) | ![连接与密钥改动后 1440×900 暗色](after-settings-1440-dark.png) |
| 1024×700 亮色 | ![连接与密钥改动前 1024×700 亮色](before-settings-1024-light.png) | ![连接与密钥改动后 1024×700 亮色](after-settings-1024-light.png) |

## 安装插件的说明

说明插件可访问本机文件和已保存的密钥。

| 完整窗口 | 改动前 | 改动后 |
|---|---|---|
| 1440×900 亮色 | ![安装插件的说明改动前 1440×900 亮色](before-install-1440-light.png) | ![安装插件的说明改动后 1440×900 亮色](after-install-1440-light.png) |
| 1440×900 暗色 | ![安装插件的说明改动前 1440×900 暗色](before-install-1440-dark.png) | ![安装插件的说明改动后 1440×900 暗色](after-install-1440-dark.png) |
| 1024×700 亮色 | ![安装插件的说明改动前 1024×700 亮色](before-install-1024-light.png) | ![安装插件的说明改动后 1024×700 亮色](after-install-1024-light.png) |
