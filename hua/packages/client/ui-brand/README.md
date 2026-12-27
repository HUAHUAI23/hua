# @hua/ui-brand

Shows the installed application version beside the lowercase `hua` wordmark on Desktop and the embedded client version on Web. Provides light and dark four-tile artwork to the sidebar and empty-conversation brand slots. The plugin registers its slot occupants through the Client slot registry and removes them when unloaded. The profile disables `ui-brand-official` so both the brand and empty-conversation mark belong to Hua.

`src/client/theme.css` 随 Hua 品牌插件加载。它沿用底座的 `body[data-ds-dark-theme]`，覆盖亮暗主题变量，供导航、对话和表单共用。引用描边、底色和文字分别使用 `--hua-reference`、`--hua-reference-bg`、`--hua-reference-text`，蓝色不用于普通主按钮。
