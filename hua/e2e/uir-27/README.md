# UIR-27 首页文案与界面细节

完整 Electron 窗口，中文，默认侧栏。除标出的 1920 × 1080 外均为 1440 × 900。使用本地模型和 River 示例厂商。

| 场景 | 亮色改前 | 亮色改后 | 暗色改前 | 暗色改后 |
| --- | --- | --- | --- | --- |
| 新会话 | [改前](before-home-light.png) | [改后](after-home-light.png) | [改前](before-home-dark.png) | [改后](after-home-dark.png) |
| 不支持测试的连接 | [改前](before-river-light.png) | [改后](after-river-light.png) | [改前](before-river-dark.png) | [改后](after-river-dark.png) |
| 搜索 River | [改前](before-ext-2-catalog-light.png) | [改后](after-ext-2-catalog-light.png) | [改前](before-ext-2-catalog-dark.png) | [改后](after-ext-2-catalog-dark.png) |
| 画布价格未知 | [改前](before-ext-2-price-light.png) | [改后](after-ext-2-price-light.png) | [改前](before-ext-2-price-dark.png) | [改后](after-ext-2-price-dark.png) |
| 文字创作 | [改前](before-works-1440-light.png) | [改后](after-works-1440-light.png) | [改前](before-works-1440-dark.png) | [改后](after-works-1440-dark.png) |
| 文字创作 1920 × 1080 | [改前](before-works-1920-light.png) | [改后](after-works-1920-light.png) | [改前](before-works-1920-dark.png) | [改后](after-works-1920-dark.png) |

- `refresh.electron.ts` 在新会话从英文切换到中文，检查两种语言的标题、输入提示和预览标记。
- `plugins.electron.ts` 保存 River 连接，搜索并清除模型名，打开图片节点后检查价格间距。长金额检查仅临时替换页面中的价格文本，随后恢复，不发起生成。重启后再次检查连接状态。
- `playbooks.electron.ts` 新建七部作品，分别测量卡片最右端与顶栏新建按钮的右边缘，允许 1 px 的取整误差。
