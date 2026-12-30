# UF-10 写作进度与未完成稿件

Linux Electron 全窗口截图，使用本地模拟模型。改前基线为 `f51049747`。除窄窗为 1000×750 外，窗口均为 1440×900。点击缩略图查看原图。

## 亮色

| 场景 | 改前 | 改后 |
| --- | --- | --- |
| 写作中 | [![改前](before-writing-2-text-light.png)](before-writing-2-text-light.png) | [![改后](writing-2-text-light.png)](writing-2-text-light.png) |
| 没写完 | [![改前](before-writing-unfinished-light.png)](before-writing-unfinished-light.png) | [![改后](writing-unfinished-light.png)](writing-unfinished-light.png) |
| 模型返回空正文 | [![改前](before-failed-light.png)](before-failed-light.png) | [![改后](failed-light.png)](failed-light.png) |
| 放大稿件 | [![改前](before-writing-expanded-light.png)](before-writing-expanded-light.png) | [![改后](writing-expanded-light.png)](writing-expanded-light.png) |
| 梗概阶段 | [![改前](before-synopsis-light.png)](before-synopsis-light.png) | [![改后](synopsis-light.png)](synopsis-light.png) |
| 分集阶段 | [![改前](before-episodes-light.png)](before-episodes-light.png) | [![改后](episodes-light.png)](episodes-light.png) |

[展开过程与材料](writing-1-thinking-light.png)　[收起稿件](collapsed-light.png)　[窄窗](narrow-light.png)

## 暗色

| 场景 | 改前 | 改后 |
| --- | --- | --- |
| 写作中 | [![改前](before-writing-2-text-dark.png)](before-writing-2-text-dark.png) | [![改后](writing-2-text-dark.png)](writing-2-text-dark.png) |
| 没写完 | [![改前](before-writing-unfinished-dark.png)](before-writing-unfinished-dark.png) | [![改后](writing-unfinished-dark.png)](writing-unfinished-dark.png) |
| 模型返回空正文 | [![改前](before-failed-dark.png)](before-failed-dark.png) | [![改后](failed-dark.png)](failed-dark.png) |
| 放大稿件 | [![改前](before-writing-expanded-dark.png)](before-writing-expanded-dark.png) | [![改后](writing-expanded-dark.png)](writing-expanded-dark.png) |
| 梗概阶段 | [![改前](before-synopsis-dark.png)](before-synopsis-dark.png) | [![改后](synopsis-dark.png)](synopsis-dark.png) |
| 分集阶段 | [![改前](before-episodes-dark.png)](before-episodes-dark.png) | [![改后](episodes-dark.png)](episodes-dark.png) |

[展开过程与材料](writing-1-thinking-dark.png)　[收起稿件](collapsed-dark.png)　[窄窗](narrow-dark.png)

## 分集连写

连写第 1–3 集，当前正在写第 2 集。状态条显示当前步骤、集范围、阶段、用时和停止连写按钮。展开「过程」可查看步数进度和材料。

[亮色全窗口](auto-write-2-running-light.png)　[暗色全窗口](auto-write-2-running-dark.png)

## 复现

在仓库根目录使用当前构建的工作台和本地模拟模型执行以下用例。从画布进入作品时，侧栏展开会带动整列移动。亮暗两套均在同一帧内检查状态条与输入框的左右边缘及阴影是否一致。失败用例在两种主题下检查会话与状态条中的原因紧跟步骤名（间距 0 到 12 px）。另检查左侧没有多余的轮次标记，关闭状态后可找回并重试写出正文。写作用例检查 40 px 状态条、停止、续写、改写与采用。

```sh
source hua/scripts/engineer-env.sh E2 >/dev/null && xvfb-run -a pnpm --filter @hua/e2e exec playwright test playbooks.electron.ts --workers 1 -g '助手写作失败只|写作时稿件逐段|助手在画布对话中发起|分集自动连写展示'
```
