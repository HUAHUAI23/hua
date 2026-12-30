# 精简提示词对比

[逐链取舍及导入说明](../../packages/content/prompt-packs/README.md#选用精简版) · [剧本和标注](samples.ts) · [评分规则](score.ts)

## 无密钥结果

用临时库导入试用包，经 Host 预览核对七条链的中英文输入。14 对的系统协议、输出协议逐字相同，启用的中间模块均有变更。六份剧本对应别名、多造型、多人场面、跨类型重名、画外音和四场长文。每份分别送入资产提取与分镜创作的中文提示，使用相同用户 JSON 和空资产清单，两条链相互独立，人工标注不进入请求。

按 o200k_base 计数，12 组输入从 104,538 降到 31,818 个 token，减少 69.6%。其中资产提取从 25,272 降到 9,414，分镜从 79,266 降到 22,404。计数为系统正文与用户 JSON 分开编码之和，未加消息封装。模型和计费口径可能不同。

无真实密钥。两版的真实输出协议通过率、资产遗漏与重复、造型遗漏、分镜覆盖均待测。解析器正反例与模拟响应只验证程序，无法据此决定切换默认包。

| 链 | 语言 | 原系统 | 精简系统 |
| --- | --- | ---: | ---: |
| writing.screenplay | zh-Hans | 3444 | 1224 |
| writing.screenplay | en | 2855 | 938 |
| style.bind | zh-Hans | 2677 | 1326 |
| style.bind | en | 2096 | 1020 |
| assets.extract | zh-Hans | 3816 | 1173 |
| assets.extract | en | 3126 | 1001 |
| writing.storyboard | zh-Hans | 12792 | 3315 |
| writing.storyboard | en | 10646 | 2530 |
| production.storyboard_to_video | zh-Hans | 12985 | 2630 |
| production.storyboard_to_video | en | 10757 | 1963 |
| production.review | zh-Hans | 994 | 495 |
| production.review | en | 874 | 385 |
| production.watch | zh-Hans | 510 | 482 |
| production.watch | en | 385 | 359 |

| 样本 | 链 | 原输入 | 精简输入 |
| --- | --- | ---: | ---: |
| alias | assets.extract | 3863 | 1220 |
| looks | assets.extract | 3911 | 1268 |
| ensemble | assets.extract | 3906 | 1263 |
| namesake | assets.extract | 3875 | 1232 |
| voice | assets.extract | 3886 | 1243 |
| long | assets.extract | 5831 | 3188 |
| alias | writing.storyboard | 12862 | 3385 |
| looks | writing.storyboard | 12910 | 3433 |
| ensemble | writing.storyboard | 12905 | 3428 |
| namesake | writing.storyboard | 12874 | 3397 |
| voice | writing.storyboard | 12885 | 3408 |
| long | writing.storyboard | 14830 | 5353 |

## 复现

从仓库根目录运行。无密钥模式使用 uv 和 tiktoken 0.12.0，首次需下载依赖和词表。实验脚本不会读取用户提示词库。

```sh
source hua/scripts/engineer-env.sh E7 >/dev/null && node --import tsx/esm hua/evals/prompts/run.ts
source hua/scripts/engineer-env.sh E7 >/dev/null && pnpm exec vitest run hua/packages/content/chains/tests/prompt-comparison.spec.ts hua/packages/content/prompt-packs/tests/packages.spec.ts --maxWorkers 1
```

## 产品负责人运行真实对比

在自己的环境中预先设置 `HUA_EVAL_URL`（兼容 Chat Completions 的完整 HTTPS 地址）、`HUA_EVAL_MODEL` 和 `HUA_EVAL_KEY`。模型需支持 temperature 0、max_tokens 8192、至少 24k 上下文和 usage.prompt_tokens。下列命令将直接向该地址发送 24 次可能计费的请求，逐条执行，无工具、无自动修复或重试。先核对地址与预算。

```sh
node --import tsx/esm hua/evals/prompts/run.ts --live "$HOME/mna-2-results"
```

每个样本、链和版本各有 request、response 和 score 三个 JSON 文件。结果目录必须不存在，防止并发、重启或重复执行覆盖结果和再次扣费。网络错误或响应封装异常会停止运行。中断后先核对已有文件和服务方账单，只有请求文件的调用可能已扣费。另指定新目录会重跑整批。

- 按同一样本和链配对 old、compact，核对 inputTokens、finish、protocol 和 issues。protocol 表示通过 hua 首轮解析和语义检查。先单列截断、拒答和协议失败，metrics 为 null 时不可按零遗漏计算。
- 资产以类别和名称或别名匹配人工标注的最低集合，missing 列未命中项。duplicates 统计同类同名或同一别名组重复条数。missingLooks 按状态标题和描述查找多造型标记。格式可读但对账失败时仍列出诊断性指标。
- 分镜的 covered / total 统计正文命中的剧情关键词组，missed 列出未命中组，组内竖线表示任选一词。标题、来源和首帧不计入。逐条对照原文和 response 复核同义改写、别名误合并、证据原句、动作归属及顺序。关键词命中不保证语义完整。
