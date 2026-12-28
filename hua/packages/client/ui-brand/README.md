# @hua/ui-brand

Shows the lowercase `hua` wordmark. General settings display the Desktop or Web version. Provides light and dark four-tile artwork to the sidebar and empty-conversation brand slots. The plugin registers its slot occupants through the Client slot registry and removes them when unloaded. The profile disables `ui-brand-official` so both the brand and empty-conversation mark belong to Hua.

`src/client/theme.css` 随 Hua 品牌插件加载。它沿用底座的 `body[data-ds-dark-theme]`，覆盖亮暗主题变量，供导航、对话和表单共用。引用描边、底色和文字分别使用 `--hua-reference`、`--hua-reference-bg`、`--hua-reference-text`，蓝色不用于普通主按钮。

菜单、弹层、工具栏和提示（含顶部提示条）使用 `--dsw-alias-bg-overlay`（亮色白、暗色暖深灰），圆角为 `--dsw-radius-lg`。设置 `border: 0`，将 `--dsw-elevation-stroke-color` 绑定到 `--dsw-alias-border-l3`，由 `--dsw-elevation-prominent` 一并绘制细描边和柔光。顶部提示条的操作链接用正文色和下划线，图标保留警告或成功色。照片遮罩只用于媒体背景。
