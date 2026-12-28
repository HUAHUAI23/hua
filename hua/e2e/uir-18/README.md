# UIR-18 画布故事资产对照

Linux Electron 桌面应用，使用 mock 模型与独立的本地数据目录。改动前为 `795d10785` 的侧栏资产页，改动后为 `945159888` 的画布内抽屉。侧栏入口仍可使用。每组图片均保留完整窗口。

有内容的画布含角色、场景、道具各 4 条。通过原资产页创建并上传图片，再打开同一画布，验证已有资产能在抽屉内显示。样图取自 [mina 图片墙](../../../reference/mina/apps/web/public/images/mina-cinematic-wall.webp)，各条目使用不同画面。

| 窗口与主题 | 空状态 | 12 条资产 |
| --- | --- | --- |
| 1440×900 亮色 | [改动前](before-empty-1440-light.png) · [改动后](after-empty-1440-light.png) | [改动前](before-full-1440-light.png) · [改动后](after-full-1440-light.png) |
| 1440×900 暗色 | [改动前](before-empty-1440-dark.png) · [改动后](after-empty-1440-dark.png) | [改动前](before-full-1440-dark.png) · [改动后](after-full-1440-dark.png) |
| 1024×700 亮色 | [改动前](before-empty-1024-light.png) · [改动后](after-empty-1024-light.png) | [改动前](before-full-1024-light.png) · [改动后](after-full-1024-light.png) |
| 1920×1080 亮色 | [改动前](before-empty-1920-light.png) · [改动后](after-empty-1920-light.png) | [改动前](before-full-1920-light.png) · [改动后](after-full-1920-light.png) |

[从抽屉打开角色详情](after-detail-1440-light.png) · [桌面回归用例](../canvas-assets.electron.ts)
