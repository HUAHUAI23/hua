# UF-9 分集自动连写到指定集

截图尺寸均为 1440×900，来自 Linux Electron 完整窗口。点击缩略图可看原图。正文由本地模拟模型逐段给出。

mina 一栏引用仓库的分集工作区界面基准图，展示顶栏集范围进度条与分集工作区的对应位置。hua 展开顶栏集范围选择器即可查看已完成集数、各集状态网格，并在底部选择连写集数、查看覆盖集范围与预计费用上限，直接启动或随时停止分集自动连写；连写过程复用 `#1184`（UF-7）的实时稿件与进度卡。

## 亮色

| 位置 | mina 参考 | hua |
| --- | --- | --- |
| 展开集范围选择器，选择连写终点集并查看预计费用 | [![mina 分集阶段](../../docs/assets/mina-baseline/script-stage-episodes-light.png)](../../docs/assets/mina-baseline/script-stage-episodes-light.png) | [![展开集范围选择器并查看预计费用](auto-write-1-picker-light.png)](auto-write-1-picker-light.png) |
| 连写跨集推进，复用实时稿件显示当前在写哪一集 | [![mina 分集剧本](../../docs/assets/mina-baseline/script-stage-screenplay-light.png)](../../docs/assets/mina-baseline/script-stage-screenplay-light.png) | [![连写跨集推进实时显示](auto-write-2-running-light.png)](auto-write-2-running-light.png) |
| 连写途中展开集选择器，查看已完成集数与停止操作 | [![mina 分集阶段](../../docs/assets/mina-baseline/script-stage-episodes-light.png)](../../docs/assets/mina-baseline/script-stage-episodes-light.png) | [![连写途中展开集选择器](auto-write-3-scope-open-light.png)](auto-write-3-scope-open-light.png) |
| 助手复用同一 Host 连写操作推进至指定集完成 | [![mina 分集阶段](../../docs/assets/mina-baseline/script-stage-episodes-light.png)](../../docs/assets/mina-baseline/script-stage-episodes-light.png) | [![助手连写至指定集完成](auto-write-4-completed-light.png)](auto-write-4-completed-light.png) |

## 暗色

| 位置 | mina 参考 | hua |
| --- | --- | --- |
| 展开集范围选择器，选择连写终点集并查看预计费用 | [![mina 分集阶段](../../docs/assets/mina-baseline/script-stage-episodes-dark.png)](../../docs/assets/mina-baseline/script-stage-episodes-dark.png) | [![展开集范围选择器并查看预计费用](auto-write-1-picker-dark.png)](auto-write-1-picker-dark.png) |
| 连写跨集推进，复用实时稿件显示当前在写哪一集 | [![mina 分集剧本](../../docs/assets/mina-baseline/script-stage-screenplay-dark.png)](../../docs/assets/mina-baseline/script-stage-screenplay-dark.png) | [![连写跨集推进实时显示](auto-write-2-running-dark.png)](auto-write-2-running-dark.png) |
| 连写途中展开集选择器，查看已完成集数与停止操作 | [![mina 分集阶段](../../docs/assets/mina-baseline/script-stage-episodes-dark.png)](../../docs/assets/mina-baseline/script-stage-episodes-dark.png) | [![连写途中展开集选择器](auto-write-3-scope-open-dark.png)](auto-write-3-scope-open-dark.png) |
| 助手复用同一 Host 连写操作推进至指定集完成 | [![mina 分集阶段](../../docs/assets/mina-baseline/script-stage-episodes-dark.png)](../../docs/assets/mina-baseline/script-stage-episodes-dark.png) | [![助手连写至指定集完成](auto-write-4-completed-dark.png)](auto-write-4-completed-dark.png) |

## 重新截图

```sh
source hua/scripts/engineer-env.sh E5 >/dev/null && xvfb-run -a pnpm --filter @hua/e2e exec playwright test playbooks.electron.ts -g '分集自动连写'
```
