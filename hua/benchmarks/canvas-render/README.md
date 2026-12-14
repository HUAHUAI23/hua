# React Flow 浏览器基准

此目录保存 S1 后的独立原型，用于定位 UI-CANVAS-1 的渲染开销。它使用生产构建、1000 个简单节点、999 条边、Host 预生成的 Yjs update 与只读镜像。正式 Hua 的 slot、Conversation、SQLite、HTTP 同步及媒体内容需在模块集成后另测。

在仓库根目录执行以下命令。依赖和产物写入临时目录。Chromium 需已通过 Playwright 安装。

```bash
source hua/scripts/engineer-env.sh E3 >/dev/null && \
fixture=$(mktemp -d .git/hua-e3-canvas-render.XXXXXX) && \
cp hua/benchmarks/canvas-render/* hua/packages/client/ui-canvas/src/client/overview.tsx "$fixture/" && \
npm install --prefix "$fixture" --no-audit --no-fund && \
node "$fixture/node_modules/vite/bin/vite.js" build "$fixture" --outDir dist && \
node "$fixture/measure.mjs" --dense --baseline && \
node "$fixture/measure.mjs" --dense && \
node "$fixture/measure.mjs"
```

测试通过 Playwright route 提供静态资源，无需服务端口。每次新页面构造 Host update，开始计时后应用镜像并挂载 React Flow，丢弃一次热身后记录 20 次。打开耗时截至 onInit 后两次 requestAnimationFrame，作为初始显示指标；节点尺寸显式提供，后续真实节点内部测量与完整交互就绪需增加独立断言。平移与缩放各测五秒，使用 setViewport 驱动，统计 requestAnimationFrame 帧率与 P95 帧间隔。它不覆盖真实鼠标事件延迟。测试为 headless Chromium，数据会受共用开发机负载影响。

`--dense` 使用 0.15 初始缩放，初始显示全部 1000 节点；默认使用 1.0，初始约 56 个节点进入视口。二者都启用 onlyRenderVisibleElements，图中都保留全部节点与边。

2026-12-12，Linux 共用开发机，Chromium 149.0.7827.55，1440×900，Yjs update 245867 B 的结果如下。此数据集比 S1 通道基准的字段更少，不直接比较字节数。

| 场景 | 打开中位数 / P95 / 最大值 | 平移 fps / 帧间隔 P95 | 缩放 fps / 帧间隔 P95 |
|---|---|---|---|
| 全图显示，1000 个可见节点 | 882 / 982 / 1111 ms | 23.9 / 116.6 ms | 25.5 / 116.7 ms |
| 常用缩放，约 56 个可见节点 | 541 / 579 / 607 ms | 59.6 / 16.8 ms | 58.8 / 16.7 ms |

最初未提供节点尺寸的原型，全图打开 P95 为 1064 ms，平移约 21.9fps，缩放约 22.4fps。提供尺寸改善了初始化，低缩放的渲染仍未达到 B5 的 50fps 预算。UI-CANVAS-1 需验证低缩放的节点简化和连线渲染开销，并在 Hua 页面复验完整打开 <1s。任务见 Issue #50。

2026-12-14 在同一 Chromium 149 环境复测，`--dense --baseline` 为原始 DOM 方案，平移 25.7 fps、缩放 25.9 fps。使用正式插件的 Overview 绘制 1000 个矩形和 999 条连线时，平移 60.0 fps、缩放 59.8 fps、打开 P95 111 ms。常用缩放仍渲染 React Flow 节点，平移 59.8 fps、缩放 59.6 fps。以上为独立基准，未包含 SQLite 和 Remote。

同日 Linux Electron mock 桌面端使用独立 SQLite 库，40 列 × 25 行文本卡片，间距 320 × 170，无连线或媒体，画布可视区 634 × 614。点击画布到概览出现后的下一帧首次 507 ms，五次重开 111–175 ms，包含 SQLite、Remote 和镜像构建。每帧向 React Flow 面板派发鼠标拖动或滚轮事件，各持续 4.2 秒，仅统计视口 transform 实际变化的帧。全图约 4% 时平移和缩放分别为 55.4 和 60.0 fps，放大至约 67% 时分别为 55.4 和 58.8 fps。该测量不含应用启动及媒体加载。
