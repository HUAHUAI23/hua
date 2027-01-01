# @hua/ui-kit

Hua 客户端共用的弹窗和表单组件。新弹窗、新表单都用这里的组件，不再手写遮罩、`role="dialog"` 或原生 `<select>`；`hua/scripts/verify-dialog-controls.ts` 会在 CI 中拒绝新增。

控件高 32px、圆角 8px，卡片圆角 12px，弹窗圆角 14px，标题、正文和页脚左右留 28px。标题上下留 16px，正文上下留 16px（表单 28px），页脚上下留 12px。标题与页脚固定，仅正文滚动。`Dialog` 可用 `sidebar` 在右侧显示独立滚动的通栏内容，窄窗下排在正文和页脚之后。面板关闭用 `CloseButton`，顶部工具用 `ToolbarButton`，容器窄时可隐藏文字 span，保留图标和提示。正文 14px，辅助文字 13px。底层是基线 `ui-primitives` 的 `Modal`、`Menu` 和 `Button`；颜色只用 `--dsw-alias-*`，明暗主题自动跟随。

页面内容区没有可列出的东西时用 `EmptyState`：线性图标、一句标题、一句说明、可选的一个操作，无边框无底色。默认撑满内容区、停在视觉中心偏上；下面还有其他内容时加 `inline`。树节点、分组和菜单里的一行提示不用它。

文档和稿件共用 `isSaveShortcut`。两端都用 Ctrl/⌘+S 保存。长按时只保存一次，浏览器不会弹出保存网页对话框。

对话卡和参考片面板用 `shotLabel` 和 `shotReport` 显示镜头序号、标题、时长和生成方式。编译诊断由 `shotGuidance` 映射到 `shotZh` 和 `shotEn` 中的提示。

## 接入

1. `package.json`：`dependencies` 加 `"@hua/ui-kit": "workspace:~"`，`dsh.client.external` 加 `"@hua/ui-kit/client"`。
2. `tsconfig` 的 `references` 加 `{ "path": "../ui-kit" }`，然后运行 `pnpm install`。
3. 文案展开到自己的字典中，这样包内的 `t` 可以直接传给组件：

```ts
import { kitEn, kitZh } from '@hua/ui-kit/client'

export const en = { ...kitEn, createTitle: 'New asset' } as const
export const zh: Record<keyof typeof en, string> = { ...kitZh, createTitle: '新建资产' }
```

任务列表、对话卡片和画布通过 `generationPause` 选择暂停提示，分别合入 `generationEn` 和 `generationZh`。未发送的任务可取消，等待回执时不能取消。已受理的自备密钥任务只能停止本地跟踪。云端取消须经网关确认，已有结果时提示重新启用插件继续下载。

## 表单弹窗

```tsx
const submit = useCallback(() => {
  if (!name.trim()) setNameError(t('nameRequired'))
  else mutation.mutate({ name, kind })
}, [kind, mutation, name, t])

{open ? (
  <FormDialog
    busy={mutation.isPending}
    dirty={name !== ''}
    error={mutation.error ? t('saveFailed') : undefined}
    onClose={close}
    onSubmit={submit}
    submitLabel={t('create')}
    t={t}
    title={t('createTitle')}
  >
    <Field error={nameError} label={t('name')}>
      <TextInput data-modal-autofocus="" onChange={changeName} value={name} />
    </Field>
    <Field hint={t('kindHint')} label={t('kind')}>
      <Select onChange={setKind} options={kinds} value={kind} />
    </Field>
  </FormDialog>
) : null}
```

传给组件的回调用 `useCallback`（lint 会检查）。

- **打开与关闭**：挂载即打开，卸载即关闭，焦点回到打开它的控件。
- **`dirty`**：有未保存内容时传 `true`。点遮罩、按 Esc 或点关闭按钮会先询问是否放弃；点「取消」直接关闭。询问时继续输入，视为继续编辑。
- **`busy`**：提交按钮显示进度，不能重复提交，弹窗也不能关闭。按钮文字不用改成「保存中」。
- **错误**：能对应到字段的错误传给 `Field` 的 `error`，提交后第一个出错字段获得焦点；其余错误传给弹窗的 `error`。不要因为必填项为空而禁用提交按钮，否则用户看不到原因。
- **初始焦点**：给控件加 `data-modal-autofocus=""`。不要用 React 的 `autoFocus`，它会让关闭后的焦点丢失。不指定时聚焦第一个控件。
- **嵌套**：确认弹窗与原弹窗并列渲染，不放进它的 `children`。

## 组件

`PopoverPortal` 将带表单的选择面板挂到 `document.body`，在触发按钮上方或下方较宽裕的一侧打开，空间不足时在面板内滚动。点击外部或按 Escape 关闭，按 Escape 时焦点回到按钮。

| 组件 | 用途 |
| --- | --- |
| `Dialog` | 弹窗框架：标题、说明、滚动内容、底部操作栏。可用 `heading` 原位编辑标题，`title` 仍提供无障碍名称。`size` 按用途选择确认 `sm`（440px）、表单 `md`（640px）、浏览与编辑 `lg`（960px）。省略时，有 `onSubmit` 的表单用 `md`，其余有正文的用 `lg`，无正文的确认用 `sm`。随窗口缩窄，两侧各留至少 24px，底部操作始终可见 |
| `FormDialog` | 带「取消」和提交按钮的弹窗；`secondary` 可把「取消」换成「上一步」 |
| `ConfirmDeleteDialog` | 删除前确认，初始焦点在「取消」 |
| `Field` | 标签、提示、错误；只包一个控件。`errorAction` 在错误旁放一个解决问题的按钮 |
| `TextInput`、`TextArea`、`SecretInput` | 单行、多行、密钥输入，接受原生属性；多行输入高度固定，长文本在框内滚动 |
| `Select` | 下拉。不在 `Field` 中时传 `aria-label` |
| `RadioCards` | 单选卡片。带说明的选项用默认的竖排，两三个短选项用 `layout="row"` |
| `AdvancedSettings` | 折叠的高级设置，收起时保留输入；其中有字段出错时传 `invalid` 自动展开，错误清除后不会自动收起 |
| `Steps` | 步骤条，传给弹窗的 `banner` |
| `Notice` | 弹窗内的提示或错误，可带一个按钮 |
| `TopicButton` | 画布与稿件的可移除引用，可显示字数。监听所在聊天框的回车与发送按钮，忽略输入法确认、连续按键和禁用的发送按钮。命令菜单中有高亮项时，回车交给菜单 |
| `Button` | 32px 按钮：`primary`、`outline`（默认）、`ghost`、`danger`；`busy` 显示进度 |

自定义控件可用 `useField()` 取得所在 `Field` 的 id 和错误状态。

## 测试

`Select` 是按钮加菜单，不是原生下拉，测试中先点按钮再点选项：

```ts
fireEvent.click(screen.getByLabelText('类型'))
fireEvent.click(screen.getByRole('menuitem', { name: '剧本' }))
```

## 已知限制

`Select` 不支持输入文字跳到选项；选项很多、需要搜索时直接用基线 `Menu` 的 `search`。

## 方法库和提示词包

`LibraryCard` 接收封面、名称、说明、状态标记、统计信息和操作区。使用 `PromptPreview` 在模块列表和只读全文间切换，调用方提供完整文本和当前视图。将 `PromptModuleList` 作为子元素，传入带有稳定 `id`、`name`、`content` 和 `isEnabled` 的数组。只读时省略 `editor`，可编辑时传入 `create`、`onChange` 和可选的数量上限 `limit`。改名、开关、修改正文和调整顺序时保留每项的业务字段。保存由使用方负责。

提示词模块和提示词包编辑使用 `Dialog size="lg"`，高度随内容变化，最多占窗口高度的 90%。仅成片编辑使用 `size="compose"`，上限 1280×860，四边至少留 32px。

`SegmentedControl` 用于时间范围等少量互斥选项。传入 `aria-label`、`options`、`value` 和 `onChange`，支持方向键切换。

## 画布和作品列表

`ProjectGrid` 只在有可见项目时显示最近更新的数量，不计新建和示例。可选提示显示在卡片下方。列表里的 `ProjectCard` 使用 16:10 封面、单行标题和一行辅助信息。`ProjectTime` 按本地日历显示更新时间。`ProjectMenu` 在悬停、键盘聚焦和触屏下提供更多操作。

`useVideoPoster` 在首次失败后的 1、3、10 秒间隔重试同一地址。小尺寸预览用 `VideoPoster` 展示加载状态，重试用尽后使用原件首帧。尾帧和混合媒体的缩略图回退到来源或版本文字。

`AudioPlayer` 供画布、角色声音、配乐与素材库试听使用。它接收原件地址、名称和可选时长，播放时暂停同一窗口内其他试听，点击波形或用方向键可跳转。窄轨道按可用宽度合并相邻采样，保留每段的峰值。

Host 用 `submittedGeneration` 从流程预留输入或已绑定的任务记录中提取参数和按顺序排列的本地素材地址。客户端用 `Submission` 显示和复制，不传递完整的厂商配置。

## 知识库封面

`KnowledgeCover` 接收库的 `cover` 字段和可选宽度，按 300∶380 显示。内置标识见 `knowledgeCovers`，自定义封面使用内嵌 WebP 图片。空值和未知标识使用山谷图案，不请求外部地址。

`reviewFailureText` 供画布、任务列表和备案管理共用，将备案失败类别或任务错误码与图片序号转换为本地化提示，不展示厂商原始响应。

提交详情与复制文本包含实际服务名，未提交的计划不显示服务。
