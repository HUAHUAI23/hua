# 35 · 旧图是事实、不是"没有图"；中断要说出原因

来源：对灰度会话 `agent_session_90a46471231640af9c78` 的只读诊断（2026-12-05，复刻韩剧夜街对话；任务模式，剪辑师 + 质量观看）。画布 `workflow_9bfad8b8…`。

依据四条核心原则：

1. Agent 有自由度，不用规则去限制它；
2. 用户的语义优先；
3. 事实优先；
4. 信息要保全，不截断事实。

状态：已实施于分支 `fix/outdated-images-and-interruption-facts`（未提交），实施记录见 §7。

## 1. 发生了什么

### 1.1 提新要求后反复失败（20:37–22:03，北京时间）

1. 用户说"店招文字没关系，字幕没有就行"。Agent 写了风格 v2，只删掉了"禁止店招文字"一句。
2. 图像风格的指纹由 image prompt 和 negative 算出，所以从 `style-v1-1yayn3` 变成了 `style-v1-1n1jrsl`。按 `imageMatchesAssetReference` 的规则，所有在 v1 下生成的资产图从这一刻起都"不是当前图"。这包括女主夜间造型（`media_dc120f74`）和街景（`media_44f9e025`），两张都是用户审阅后接受的。男主后来用改图重做了一张，带的是 v2 指纹。
3. 三个地方对"有没有图"的判断不一致：
   - 编译器（`@var_` 经 `assetStateDefaultImage`）看风格：认为没有图。它把女主和街景从图位里拿掉，只留名字，警告"还没有参考图"，并记录 `media: "none"`。
   - 过期判定（`shotCompileStaleness`，`NO_IMAGE_MEDIA` 分支）不看风格：认为状态有图，判"引用图片已变"，镜头过期。
   - 工作区事实（`production.ts`，`images: images.length`）不看风格：显示 `images: 1`，没有任何"旧"的标记。
4. 于是陷入死循环：重新编译 → `none` → 过期 → 再编译。6 次编译结果完全相同。第 1、3 镜的视频节点只挂了男主一张图，生成出来女主一定会漂。
5. 第 2 镜碰巧写的是 `@img_…`，这条路径不比对风格，所以三张图都绑上了。Agent 把差异归因到"镜头组 vs 视频节点"，这是误判。
6. `revise_assets` 规划了两张重画，但通知没有说原因。Agent 以为是在擅自重画已接受的图，就拒绝了，然后两次 `report_blocked`。

### 1.2 早先的中断（17:06–17:33，北京时间）

1. 两次解析参考片都失败，真实错误是 `CHAT_RUN_INTERRUPTED`：执行被打断，模型那边结果未知。同一时间另一个账号的运行也被切断，看起来是实例中断。
2. `tools/reference.ts` 的 `complete` 只读参考片自己的 `error` 字段，没有读运行的错误码，所以 Agent 拿到的是"no reason was recorded"。它因此让用户去补传更短的片段。
3. Agent 自己那一轮也被打断，objective 被标成 failed。17:17 解析结束后的唤醒救不回来，直到用户 17:33 点"继续"。

## 2. 问题出在哪

| 现象 | 违背的原则 |
|---|---|
| 程序替 Agent 和用户判定"这张图不算数"，然后从提示词里拿掉 | 1（规则限制）、3（用文字转述替代了图这个事实）、4（截断了事实） |
| 用户接受过的人物图，因为一句和人物无关的风格改动就被作废 | 2（用户接受这张图就是语义） |
| 编译器写"还没有参考图"，而图明明存在 | 3（说的不是事实） |
| 工作区只给图的数量，不给"为什么旧、旧在哪" | 4 |
| 规划重画却不说原因 | 3、4 |
| 中断原因没有传给 Agent；基础设施故障结束了用户的任务 | 2、3、4 |

## 3. 方案

### A. 旧图是事实，不是"没有图"

- **A1 解析：** 一个状态引用解析到它的状态主图。主图是用户接受或选定的那张；没有主图时取最近的一张。图是不是"旧"，不再决定选不选它，只作为这张图附带的事实：
  - 风格：生成时是风格 vN，现在是 vM，改动的字段和改动前后的全文（`style_revisions` 已存 `before`、`after`、`changed`）；
  - 描述：生成时的描述（`profile.description`）和现在的描述；
  - 来源：用户给的 / 用户接受的 / 生成的。
- **A2 编译：** 有图就绑定，记录真实的 media；只有真的没有图时才记 `none`。旧图给一条 warning（`reference_image_outdated`），写明旧在哪里，不移除。`@img_` 和 `@var_` 走同一套事实，不再一条比对风格、一条不比对。
- **A3 写提示词的模型能看到这些事实：** 资产清单里的 `[待确认]` 换成具体原因，例如"风格 v1 下生成；v2 只改了 imageNegative：删去‘店招文字’"。图怎么用（比如"只取面容"）由模型自己判断。

### B. 同一套解析，处处一致

在 `contracts` 里放一个函数 `stateBoundImage(asset, variant, { style }) → { image, outdated[] }`，以下各处都只用它：

- 编译器（`reference-resolver.ts`）；
- 过期判定（`shot-compile-inputs.ts`：记录的 media 和现在绑定的 media 是否相同）；
- Agent 的工作区事实（`production.ts`）；
- 网页的就绪判断（`asset-dependencies.ts`、`episode-asset-readiness.ts`）：旧图显示"旧风格 / 描述已改"，但不算未就绪。

这样死循环就从根上消失了：编译记下 X，现在绑定的也是 X，镜头就不过期。

### C. 把全部事实交给 Agent

- **C1 工作区里的每个状态：** 主图 media、图的数量、旧在哪里（风格改动全文、描述前后对照）、来源（supplied / accepted / chosen）。
- **C2 工作区里的每个镜头：** 每个引用实际绑定的是什么（`{ref, media | none, outdated?}`，来自 `compileInputs`）。有了这一项，"第 1 镜女主 = none，第 2 镜女主 = dc12" 一眼就能看到。
- **C3 `set_style` 完成通知：** 写出改动的字段和前后全文，以及哪些资产图、哪些镜头是在之前的风格下做的。只给事实，不规定动作。
- **C4 资产图规划通知：** 每张规划的图写明原因：没有图 / 指令要求重画 / 旧（附原因）。

### D. 要不要重画，由模型和用户决定

- `target-selection.ts` 不再因为"旧"就自动把一张图选进重画。程序只自动补真的没有图的状态。图已有但旧了，就作为事实交给资产链的模型：它读到用户的原话、指令和这些事实，自己判断哪些状态要重画。
- 默认提示词包（不是固定层）加一条事实标准：一张资产图是否需要重画，看现在的风格、描述和它生成时相比，改动是否落在这张图表现的内容上。

### E. 中断：说出原因，不结束用户的任务

- **E1：** 由链执行的工具在任务结果里带上运行的错误码和含义。例如 `CHAT_RUN_INTERRUPTED`：服务执行中途中断，模型侧结果未知，没有保存任何结果；重新发起会从头执行。这包括 `tools/reference.ts` 和 `tools/shared.ts` 的失败汇总。
- **E2：** Agent 那一轮被基础设施打断时，objective 不判失败。它保持在工作中，下一次唤醒（任务完成、恢复扫描）时继续，并附一条"上一步因服务中断未完成"的通知。下一步怎么做由 Agent 判断，不需要用户点"继续"。
- **E3：** `read_result` 也接受任务号。这属于机械格式，可以确定地归一化。
- **E4（运维，不改代码）：** 查北京时间 17:06 和 17:13 前后的 pod 事件，看是 OOM、驱逐还是发版。两次中断时都在跑参考片解析，要确认解析是否占用了过多内存或临时存储。

## 4. 不做的事

- 不加新的门槛或校验。
- 不因为"旧"就自动重画，也不因为"旧"就从提示词里拿掉图。
- 不替模型写"遇到旧图要做 X"这样的规定动作。

## 5. 本会话怎么恢复

A、B 上线后不需要升级数据库。用户点"继续"或说"重新编译"，第 1、3 镜就会绑上女主和街景图，过期标记消失，Agent 可以申请生成。新版上线前要恢复的话，只能重画这两张图（会花积分）。

## 6. 验证

- 单元测试：
  - `compiler.test.ts`：旧图被绑定，并给出原因 warning；
  - `shot-compile-inputs.test.ts`：编译后不再过期，没有死循环；
  - 工作区事实测试：状态和镜头的绑定事实；
  - `target-selection.test.ts`：旧图不会被自动选中重画；
  - 参考片工具测试：中断错误码传到任务结果。
- 离线回放：用本会话的资产和分镜（只读灰度库，不调用模型）重跑编译，确认第 1、3 镜绑上 `media_dc120f74` 和 `media_44f9e025`，过期为空。

## 7. 实施记录（2026-12-05）

- **B 统一解析：** `contracts/story-assets/asset-production.ts` 新增：
  - `assetImageOutdatedReasons`（style / description / population / view）；
  - `assetStateBinding`（先选当前图、主图优先，否则选状态已有的图并附上原因；只有没有图时才返回空）；
  - `assetStateBindingChanged`。
  - `assetStateDefaultImage` 改为取 binding 的图。
  - `shotCompileStaleness` 增加 `bindingChanged` 判定，API 工作区和网页镜头表都传入它。
- **A 编译：**
  - `reference-resolver` 按 binding 绑定图，`@img_` 和 `@var_` 都带 `imageOutdated`；
  - `compile-shot` 对旧图给 warning `reference_image_outdated`，不再报"还没有参考图"；
  - 资产清单标记改为 `[待确认: 风格、描述]`，提示词中"改用别的图"的指令删去，只保留事实。
- **C 事实：**
  - 状态事实：`bound`、`outdated {reasons, madeUnderStyle, madeFrom, now}`；
  - 镜头事实：`bound [{ref, media|none, outdated}]`，变化提示里写"图比状态旧（仍绑定）"；
  - `set_style` 摘要：改动字段的前后全文、旧风格下的状态图和镜头（新增 `reader.styleChange`）；
  - 资产规划：`report.adjustments` 写入 `image_planned {reason, state, view}`。这里放在 adjustments 而不是 issues，因为下游读 `issues[0]`；计划卡片的"调整"计数不含这一项。原因会写进 extract/revise 的摘要。
- **D：**
  - `target-selection` 中，只有风格旧的图不自动重画（`earlier_style_image_kept`）；描述改过、确实不符的图，仍按原有规则选中，原因写 `existing_image_outdated`；
  - 网页就绪判断中，旧图显示为"需审阅"，但不算缺图；
  - 判断标准写在制片包 domainNote 的"标准"一句里：改动落在图画出的内容上，新图才有意义。
- **E：**
  - `CHAT_RUN_INTERRUPTED` 走 `retryLater`（每次故障只重试一次），并附中断通知；
  - 参考片 `complete` 在没有原因时读运行错误；
  - `runFailureFacts` 解释中断和保存失败；
  - `read_result` 接受作业号。
- **验证：**
  - 单元测试：contracts binding 3 个、compiler、facts、kernel 中断重试、参考片中断原因、target-selection 2 个；
  - 全量离线测试：3928 通过，剩下 9 个在干净工作区同样失败（voucher、protocol upgrade、workflows 资产依赖），属于原有失败；
  - api/web 类型检查和边界检查通过；
  - 只读回放 `temp/replay-35/replay.ts`：第 1、3 镜绑上 `media_dc120f74` 和 `media_44f9e025`（outdated: style）。按记录的 `none` 判断仍会过期一次，因为需要重新编译；重新编译后过期为空，死循环消除。
- **数据库：** 无需升级。
