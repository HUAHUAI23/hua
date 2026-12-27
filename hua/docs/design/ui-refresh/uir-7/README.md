# UIR-7 页面与弹窗截图清单

对应 [#1017](https://github.com/HUAHUAI23/hua/issues/1017) 和[视觉规范](../../ui-refresh.md#4-视觉)。完整窗口由 Electron 使用模拟模型和测试账号拍摄，尺寸均为 1440 × 900。改前为 `659a026ae`，改后为 `dc5a1b013` 的界面。点击图片可查看原图。

## 完整窗口对照

| 页面 | 改前亮色 | 改后亮色 | 改前暗色 | 改后暗色 |
| --- | --- | --- | --- | --- |
| 会话 · 已统一 | ![会话改前亮色](before-conversation-light.png) | ![会话改后亮色](conversation-light.png) | ![会话改前暗色](before-conversation-dark.png) | ![会话改后暗色](conversation-dark.png) |
| 画布首页 · 已统一 | ![画布首页改前亮色](before-home-light.png) | ![画布首页改后亮色](home-light.png) | ![画布首页改前暗色](before-home-dark.png) | ![画布首页改后暗色](home-dark.png) |
| 文字创作 · 已统一 | ![文字创作改前亮色](before-writing-light.png) | ![文字创作改后亮色](writing-light.png) | ![文字创作改前暗色](before-writing-dark.png) | ![文字创作改后暗色](writing-dark.png) |
| 资产未选画布 · 已统一 | ![资产未选画布改前亮色](before-assets-light.png) | ![资产未选画布改后亮色](assets-light.png) | ![资产未选画布改前暗色](before-assets-dark.png) | ![资产未选画布改后暗色](assets-dark.png) |
| 通用 · 已统一 | ![通用改前亮色](before-general-light.png) | ![通用改后亮色](general-light.png) | ![通用改前暗色](before-general-dark.png) | ![通用改后暗色](general-dark.png) |
| 助手 · 已统一 | ![助手改前亮色](before-preferences-light.png) | ![助手改后亮色](preferences-light.png) | ![助手改前暗色](before-preferences-dark.png) | ![助手改后暗色](preferences-dark.png) |
| 账号 · 已统一 | ![账号改前亮色](before-account-light.png) | ![账号改后亮色](account-light.png) | ![账号改前暗色](before-account-dark.png) | ![账号改后暗色](account-dark.png) |
| 助手模型 · 已统一 | ![助手模型改前亮色](before-assistant-light.png) | ![助手模型改后亮色](assistant-light.png) | ![助手模型改前暗色](before-assistant-dark.png) | ![助手模型改后暗色](assistant-dark.png) |
| 生成模型 · 已统一 | ![生成模型改前亮色](before-generation-light.png) | ![生成模型改后亮色](generation-light.png) | ![生成模型改前暗色](before-generation-dark.png) | ![生成模型改后暗色](generation-dark.png) |
| 对话与画布 · 已统一 | ![对话与画布改前亮色](before-split-light.png) | ![对话与画布改后亮色](split-light.png) | ![对话与画布改前暗色](before-split-dark.png) | ![对话与画布改后暗色](split-dark.png) |

## macOS 设置侧栏回归

在 Linux Electron 的 1440 × 900 窗口中设置 `html[data-platform="darwin"]`，对比本次修复前后同一通用页。两种主题均只有左上角 220 × 48 像素发生变化。修复后，横坐标 100 处的第 16 和 56 像素行底色一致，亮色为 `#f3f1ec`，暗色为 `#1f1e1b`。返回按钮保留 48 像素的系统窗口按钮避让区。此验证未覆盖原生 macOS 窗口按钮。

| 主题 | 修复前 | 修复后 |
| --- | --- | --- |
| 亮色 | ![亮色侧栏顶部断开](before-darwin-light.png) | ![亮色侧栏延伸到窗口顶部](darwin-light.png) |
| 暗色 | ![暗色侧栏顶部断开](before-darwin-dark.png) | ![暗色侧栏延伸到窗口顶部](darwin-dark.png) |

## 其他完整窗口

| 页面或弹窗 | 亮色 | 暗色 |
| --- | --- | --- |
| 会话统计 · 已统一 | ![会话统计改后亮色](statistics-light.png) | ![会话统计改后暗色](statistics-dark.png) |
| 资产空状态 · 已统一 | ![资产空状态改后亮色](library-light.png) | ![资产空状态改后暗色](library-dark.png) |
| 新建资产 · 已统一 | ![新建资产改后亮色](new-asset-light.png) | ![新建资产改后暗色](new-asset-dark.png) |
| 新建作品 · 已统一 | ![新建作品改后亮色](new-script-light.png) | ![新建作品改后暗色](new-script-dark.png) |
| 文档列表 · 已统一 | ![文档列表改后亮色](documents-light.png) | ![文档列表改后暗色](documents-dark.png) |
| 新建文档 · 已统一 | ![新建文档改后亮色](new-document-light.png) | ![新建文档改后暗色](new-document-dark.png) |
| 会员与额度 · 已统一 | ![会员与额度改后亮色](account-member-light.png) | ![会员与额度改后暗色](account-member-dark.png) |
| 未登录查看价格 · 已统一 | ![未登录查看价格改后亮色](account-signed-out-prices-light.png) | ![未登录查看价格改后暗色](account-signed-out-prices-dark.png) |
| 离线账号 · 已统一 | ![离线账号改后亮色](account-offline-light.png) | ![离线账号改后暗色](account-offline-dark.png) |
| 大画布 · 已统一 | ![大画布改后亮色](wide-light.png) | ![大画布改后暗色](wide-dark.png) |
| 画布设置 · 已统一 | ![画布设置改后亮色](defaults-light.png) | ![画布设置改后暗色](defaults-dark.png) |
| 提示词包 · 已统一 | ![提示词包改后亮色](prompts-light.png) | ![提示词包改后暗色](prompts-dark.png) |
| 分集与分镜 · 已统一 | ![分集与分镜改后亮色](writing-episodes-light.png) | ![分集与分镜改后暗色](writing-episodes-dark.png) |
| 本集资产 · 已统一 | ![本集资产改后亮色](episode-assets-light.png) | ![本集资产改后暗色](episode-assets-dark.png) |
| 分镜视频 · 已统一 | ![分镜视频改后亮色](episode-shots-light.png) | ![分镜视频改后暗色](episode-shots-dark.png) |
| 项目画布 · 已统一 | ![项目画布改后亮色](episode-canvas-light.png) | ![项目画布改后暗色](episode-canvas-dark.png) |
| 成片编辑器 · 已统一 | ![成片编辑器改后亮色](canvas-compose-light.png) | ![成片编辑器改后暗色](canvas-compose-dark.png) |
| 生成任务队列 · 已统一 | ![生成任务队列改后亮色](queue-light.png) | ![生成任务队列改后暗色](queue-dark.png) |

## 页面、弹窗与浮层核对

同一组件的不同入口和状态合列。下表按界面实现核对，链接指向代表截图或组件浏览器测试图。未单独拍摄的状态注明所用组件或核对方式。

| 区域 | 页面、弹窗或状态 | 结果 | 核对内容 |
| --- | --- | --- | --- |
| 导航 | 侧栏、图标栏、最近会话、账号入口 | 已统一 | [品牌旁去掉版本](conversation-light.png)，设置的通用页保留版本 |
| 导航 | 会话搜索、排序、分组、重命名、删除确认 | 无需改 | 沿用会话列表的菜单、表单和确认框 |
| 首页 | 新会话、已有会话、输入框、附件与引用 | 已统一 | [输入框与气泡](conversation-dark.png)，保留上下文占用提示 |
| 会话 | 会话统计、时间、速度、用量、缓存命中 | 已统一 | [同一入口展开明细](statistics-dark.png) |
| 会话 | 更多、轨迹、返回对话、环境 | 已统一 | 通过右上角菜单切换视图，环境默认折叠，验收见 refresh.electron.ts |
| 会话 | 后台任务、收到执行请求、生成结果与定位 | 已统一 | [运行中队列](queue-light.png)，任务按媒体种类命名，触发卡片使用暖色气泡 |
| 会话 | 权限审批、提问、工具明细、上下文菜单 | 无需改 | 沿用会话控件及其交互 |
| 自由创作 | 模型、参数、预设选择、管理预设 | 已统一 | [预设管理](../../../../packages/client/ui-kit/tests/__screenshots__/presets-dark-1440.png) |
| 画布 | 画布列表、新建、空状态、分栏、放大、返回 | 已统一 | [首页](home-light.png)，[独立画布](wide-dark.png)隐藏成片入口 |
| 画布 | 缩放、适应视图、节点菜单、快捷操作、连线预览、分区 | 已统一 | [视口控件和标识](split-dark.png)，[分区](episode-canvas-light.png) |
| 画布 | 节点素材选择、历史、参数、生成进度、重试与确认 | 已统一 | [生成节点](queue-dark.png)，沿用节点操作和媒体浮层 |
| 画布 | 画布设置、默认模型、提示词包列表与编辑器 | 已统一 | [默认值](defaults-dark.png)，[提示词包](prompts-light.png) |
| 画布 | 新建、复制、重命名、恢复默认、删除提示词包 | 已统一 | 共用表单和删除确认框 |
| 文字创作 | 作品库、作品卡片、创作引导、新建作品 | 已统一 | [作品库](writing-dark.png)，[新建作品](new-script-light.png) |
| 文字创作 | 作品工作台、正文、分集切换、阶段操作、原稿 | 已统一 | [正文](../../../../packages/client/ui-playbooks/tests/__screenshots__/writing-text-1440-dark.png) |
| 文字创作 | 修改标题、管理分集、删除作品、导出 | 已统一 | [删除确认](../../../../packages/client/ui-playbooks/tests/__screenshots__/delete-light.png)，[导出](../../../../packages/client/ui-playbooks/tests/__screenshots__/export-1440-dark.png) |
| 文字创作 | 创作资料、补充材料、关联资产、创作笔记及预览 | 已统一 | [资料](../../../../packages/client/ui-playbooks/tests/__screenshots__/writing-materials-1440-light.png)，[笔记](../../../../packages/client/ui-playbooks/tests/__screenshots__/writing-notes-1440-dark.png) |
| 文字创作 | 步骤历史、版本比较、检查点操作 | 已统一 | [步骤历史](../../../../packages/client/ui-playbooks/tests/__screenshots__/writing-history-1440-dark.png) |
| 文字创作 | 方法库、详情、导入预览、复制、发布、删除 | 已统一 | [方法库](../../../../packages/client/ui-playbooks/tests/__screenshots__/methods-1440-light.png)，共用方法操作弹窗 |
| 文字创作 | 方法编辑、阶段、模块、参考文档、模型选择 | 已统一 | [模块](../../../../packages/client/ui-playbooks/tests/__screenshots__/editor-modules-1440-light.png)，[参考文档](../../../../packages/client/ui-playbooks/tests/__screenshots__/editor-references-1440-dark.png) |
| 制作 | 分集与分镜、本集资产、分镜视频 | 已统一 | [分集](writing-episodes-light.png)，[本集资产](episode-assets-dark.png)，[分镜视频](episode-shots-light.png) |
| 制作 | 项目画布成片、载入镜头、合成任务、预览与保存 | 已统一 | [成片编辑器](canvas-compose-dark.png)，项目画布可载入镜头 |
| 文档 | 列表、搜索、编辑器、新建、冲突处理 | 已统一 | [文档状态](../../../../packages/client/ui-documents/tests/__screenshots__/documents-states-dark.png)，[新建](new-document-light.png) |
| 文档 | 引用、过期提示与更新确认 | 已统一 | [过期提示](../../../../packages/client/ui-kit/tests/__screenshots__/staleness-light-1440.png) |
| 素材库 | 未选画布、空列表、作用域、分类、筛选、搜索 | 已统一 | [未选画布](assets-light.png)隐藏不可用操作，[空列表](library-dark.png)只留一个新建按钮 |
| 素材库 | 新建、编辑、同名提示、删除确认 | 已统一 | [新建](new-asset-dark.png)，[校验](../../../../packages/client/ui-kit/tests/__screenshots__/asset-light-1440.png) |
| 素材库 | 详情、变体、图片、视频、声音与媒体查看器 | 已统一 | [资产面板](../../../../packages/client/ui-assets/tests/__screenshots__/assets-theme-light.png)，沿用媒体查看器 |
| 任务 | 任务栏、队列、分类、进度、定位、取消、重试、结果未知确认 | 已统一 | [运行中](queue-dark.png)，[任务状态](../../../../packages/client/ui-tasks/tests/__screenshots__/task-bar-status-light.png) |
| 任务 | 空队列、加载、失败 | 已统一 | [空队列](../../../../packages/client/ui-tasks/tests/__screenshots__/task-bar-empty.png)，[加载](../../../../packages/client/ui-tasks/tests/__screenshots__/task-bar-loading.png)，[失败](../../../../packages/client/ui-tasks/tests/__screenshots__/task-bar-error.png) |
| 账号 | 登录、会员、额度、存储空间、离线与重连、退出 | 已统一 | [未登录](account-light.png)，[会员](account-member-dark.png)，[离线](account-offline-light.png) |
| 账号 | 公开价格、订单、账单、购买与支付提示 | 已统一 | [价格](account-signed-out-prices-dark.png)，共用账号卡片和弹窗 |
| 设置 | 通用、语言、外观、版本、助手、会话偏好 | 已统一 | [通用](general-light.png)，[助手](preferences-dark.png)，下拉与选中项使用暖色 |
| 设置 | 助手模型、生成模型、能力来源、模型目录 | 已统一 | [助手模型](assistant-light.png)与助手区分图标，[生成模型](generation-dark.png)只显示一次登录提示 |
| 设置 | 新增、编辑、测试与删除连接 | 已统一 | 使用连接弹窗和删除确认框的共用标题、表单和按钮 |
| 设置 | 用量、插件管理、技能与 MCP、远程连接 | 已统一 | 设置页标题和卡片使用同一组样式，插件管理标题与其余页一致 |
| 扩展 | 插件列表与详情、安装确认、自动化任务列表与编辑 | 无需改 | 保留基线插件提供的页面、表单和操作 |
| 通用 | 菜单、下拉、表单校验、放弃修改、危险操作确认 | 已统一 | 使用共用弹窗、按钮和焦点样式 |
| 系统 | 原生打开、保存、目录选择和系统权限提示 | 无需改 | 由操作系统绘制 |
