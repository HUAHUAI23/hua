# 帮助文章源文件 / Help article sources

每个文件一篇文章、一种语言：`<语言>/<key>.md`，开头是 frontmatter（key、title、summary、areas）。
`bun --filter @mina/api help:import` 把这里的文章导入为草稿（内容没变的不会生成新版本），然后到后台「帮助发布」检查并发布。

One article per file and language: `<locale>/<key>.md` with frontmatter (key, title, summary, areas).
`bun --filter @mina/api help:import` imports them as drafts (unchanged ones make no new version); publish from 帮助发布 in the admin console.
