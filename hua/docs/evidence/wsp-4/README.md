# WSP-4 桌面验收

在仓库根目录按[桌面测试说明](../../../e2e/README.md)准备构建产物和 FFmpeg。将命令中的 E7 换成自己的槽位。三条用例覆盖新建工作区、复制资产和重启后发送带节点引用的消息。助手的回复由测试脚本提供。

```sh
source hua/scripts/engineer-env.sh E7 >/dev/null && HUA_FFMPEG_ROOT="$HOME/.cache/hua-e2e-ffmpeg" xvfb-run -a pnpm --filter @hua/e2e test new-film.electron.ts workspace-content.electron.ts agent-video.electron.ts --grep '接到另一部片子|工作区隔离，同域画布|普通对话连续生图' --workers=1
```

| 操作 | 验收点 | 浅色 | 深色 |
| --- | --- | --- | --- |
| 在已有《海边来信》的工作区发送《雪原夜车》 | 助手在对话中询问，未弹窗或创建目录 | [询问](ask-light.png) | [询问](ask-dark.png) |
| 同意新建工作区 | 新目录已创建，新工作区收到完整剧本 | [转交](new-workspace-light.png) | [转交](new-workspace-dark.png) |
| 从全局资产库复制角色 | 只有一个工作区时隐藏入口，新增工作区后在角色卡片上显示入口 | [卡片](copy-asset-light.png) | [卡片](copy-asset-dark.png) |
| 把角色复制到「雪原」 | 目标列表排除来源。重名提示指出「雪原」，改名为「守塔人林岚」后可复制，成功提示也写明去向 | [弹窗](copy-dialog-light.png) | [弹窗](copy-dialog-dark.png) |

[工作区用例](../../../e2e/workspace-content.electron.ts)还会连续重启两次，比对资产 ID、归属、名称、引用键和描述。截图记录改名后的弹窗，重名提示和重启结果由用例断言。

[连续生图用例](../../../e2e/agent-video.electron.ts)重启后从结果卡回到画布。选中「雾港」时，输入框中的草稿是「保留信，加一盏灯」，发送后的气泡全文是「@雾港 保留信，加一盏灯」。用例核对消息只出现一次，且引用和撤销记录都指向原节点。
