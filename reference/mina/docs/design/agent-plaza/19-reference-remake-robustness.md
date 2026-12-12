# 19 — 参考片复刻：鲁棒性与质量优化

> 状态：已实施（2026-11-25，分支 `feat/reference-remake-robustness`）。实施记录见 §6；真实模型的验证由用户完成。
> 来源：canary 会话 `agent_session_a443689b…`（原片 `temp/image/1.mp4`，复刻成片 `temp/image/2.mp4`）的诊断，以及当天对路径 A 的实测。

## 0. 诊断摘要

- **切镜与采样**：只切出 13 段。R10（26 秒）和 R13（57 秒）都是长镜头或定格；路径 B 每镜固定取 10/50/90% 三帧，57 秒只看了 3 张图。
- **走了路径 B**：会话模型 gpt-6.1-sol 在目录里没有标「支持视频」，所以走了 B。实测发现：它在 sub2api 中转上收下视频后返回 200，但悄悄丢掉了视频（输入只有 466 token），模型回答「收不到视频」。现有的拒收学习只认报错，抓不到这种情况。
- **梗图被当成人物**：结尾的「1899/2020s」四宫格梗图被拆成 4 个人物出场，被抽成三视图设定图资产，分镜又用约 50 秒的「肖像排版」去凑 128 秒目标时长。Seedance 把设定图直接画进了画面。
- **拆解被改写**：编排把「改真人、不继承原片风格」写进了分析说明，拆解的风格层写成了目标方案，不是原片。
- **复刻范围**：最后只开了风格和叙事，用户来回点了 6 次。开关「开」的样式是 bg-muted，在 bg-sidebar 上几乎看不出来；而且要等工具调用返回，界面才会变。
- **会话卡住后面板失效**：会话目标处于 blocked 后，面板上的直接操作全部被 `control_changed` 取消，英文原句直接用 toast 弹给用户。
- **提示词包本身没问题**：所有链的提示词来源都是 `system`（平台内置默认包），分镜包和视频包都参与了，视频块协议也正常。问题在上游传下来的内容。

## 1. 鲁棒性原则（每一项都遵守）

1. **可选能力都有回退**：视频理解、语音识别、静帧段、参考片段，缺了哪个都不能让主流程失败。拆解只在「既不能看视频、也不能看图」时才失败。
2. **回退要留痕**：实际走了哪条路写进拆解（`method`、每镜的 `method`、`speechSource`、`limitations`），面板上显示出来，下游链也能读到。
3. **能力按线路学习**：`video_input`、`audio_input` 按「线路 × 模型」记录。上游报错拒收和悄悄丢弃都算「不支持」，7 天后重新探测。同一次运行内立即回退，已完成的段落保留。
4. **失败按段隔离**：每段重试一次。请求太大被拒时对半拆开重试，拆到最小仍失败就标「未解析」，写进 `limitations`，可以只重跑失败段。
5. **预算先行**：每次请求的帧数、张数、字节数和并发数由我们自己限定。超出预算时降低采样密度，不报错。
6. **模型的判断靠提示词标准**（[[prompt-standards-over-program-gates]]）：不加对模型选择的程序闸门；能力探测和传输层回退不算闸门。
7. **旧数据兼容**：新增字段都可选，旧拆解照常显示、照常注入下游；只有新增列需要 `db:upgrade`。
8. **界面操作**：幂等、乐观更新、失败回滚；错误按错误码本地化，界面上不出现给模型看的英文。

## 2. 实施项

### A. 内核与国际化（P0）

**A1 面板操作不受会话目标状态限制**
- 用户在面板上发起的直接操作（`kernel.actions`）和设置类工具不再挂到 blocked/failed/completed 的会话目标上，`startToolCall` 不再因此拒绝。
- 设置类工具在工具定义上标 `setting: true`：`set_ref_use`、`set_ref_media_use`、`set_frame`、`set_target_length`、`set_brief` 等。
- Agent 自己发起的调用仍按原规则要求会话目标处于 active/waiting。
- 位置：`agent-kernel/services/dispatcher.ts`、`agent-kernel.drizzle-repository.ts`、`kernel.actions`。
- 测试：会话目标为 blocked 时，面板调用 `set_ref_use` 成功；Agent 调用仍被取消。

**A2 错误码与本地化**
- `DispatchResult.payload` 增加 `code`（`control_changed`、`objective_changed`、`already_running`、`unknown_outcome`、`tool_rejected`、`tool_failed`…）和 `params`；`summary` 只给模型看。
- 前端新增 `actionErrorMessage(m, result)`：按 `code` 映射 i18n 文案，未知码显示通用的「操作没有完成，请重试」。替换 5 处 `toast.error(result.summary)`：`ReferencePanel`、`shared.tsx`、`real-person.tsx` ×3。
- 中英文文案都要补齐。

### B. 模型能力与线路（P0）

**B1 视频输入：实测与兜底**
- **管理端「测试连接」/ 模型目录「检测视频输入」**：用内置的 2 秒测试片（画面显示一个已知数字和颜色）按路径 A 的方式发送。答对且输入 token 达到预期量，写 `ai_model_capabilities.video_input=true`；否则写 false，并显示原因：「上游拒收」或「上游未读取视频」。
- **运行时识别「悄悄丢弃」**：一次带视频的请求，如果输入 token 低于「片段秒数 × 每秒最低 token」的下限（常量放在 `video-parts.ts`），判为 `video_dropped`，等同拒收：调用 `rejectVideoInput`，本段改走 B，同一次运行后续段全部走 B。供应商不返回用量时不做这个判断。
- 目录里的「视频」标记仍然只认 `true`；探测结果在管理端的模型行上显示。

**B2 语音识别能力（新增）**
- 模型偏好新增角色 `audio`（语音识别模型），层级同 `video`：账户层，加管理端设置的平台默认。目录新增 `language_models.audio` 标记，能力表新增 `ai_model_capabilities.audio_input`。
- 两种传输方式，按目录配置或探测结果选用：
  - `transcriptions`：`POST /audio/transcriptions` multipart（OpenAI 兼容）；
  - `chat_audio`：`chat/completions` 里放 `input_audio`（百炼兼容模式的 qwen3-asr 系列）。
- 探测：内置 2 秒测试音频（一句已知短句）。转写结果包含已知词才算支持；被拒、报错或返回空都算不支持。
- **没有配置、不支持或失败时，一律不走语音识别**，见 C5 的回退。

**B3 运维（不改代码）**
- 用 B1 给真正能透传视频的通道标「支持视频」（gemini 官方接口、火山方舟 doubao），设平台默认的视频理解模型。
- sub2api 上的 gpt-6.1-sol 不标。

### C. 拆解：确定性部分（P1）

**C1 定格检测与长段细分**
- 在场景检测之外加 `freezedetect`，得到定格区间。
- 超过 `SUB_SEGMENT_SECONDS`（8 秒）的段落，用更低的阈值在段内找画面变化点，细分成子段；子段仍是普通的 R 编号，标 `continuous: true`，表示它不是剪辑点，与上一段是同一个连续镜头。定格区间单独成段，标 `hold: true`。
- 子段最短 2 秒，太短的并回相邻子段。
- 回退：两种检测失败或超时时，沿用原有切镜结果，并写一条 `limitations`。

**C2 按时长取帧，生成多帧联系表**
- 每段按 `FRAME_INTERVAL_SECONDS`（2 秒）取帧，最少 3 帧；定格段只取 1 帧。
- 每张联系表放 6 帧（3×2），每格烙上时间码；联系表数量随时长变化。
- 全片取帧有上限 `MAX_FRAMES`：超出时等比放大取帧间隔，不报错。
- 回退：抽帧失败的段落退回原来的三帧取法；还失败就标「未解析」。

**C3 路径 B 按预算分批**
- 每批的上限是「约 60 秒内容」或「`MAX_SHEETS_PER_CALL` 张联系表」，先到为准，按切点对齐。超过 60 秒的单个镜头按时间拆成多批。
- 每批仍带上一批的最后一帧和全片切镜表；最多 8 批同时跑。
- 被拒时（请求太大、413、上游报超长）对半拆开重试，最多拆 2 次；仍失败标「未解析」，可以只重跑失败段。

**C4 路径 A 不变，补兜底**
- 仍按切点对齐、每段不超过 120 秒、最多 4 段同时跑；加上 B1 的「悄悄丢弃」判定。
- 路径 A 的片段同样标出子段与定格段（切镜表里带 `continuous`/`hold`）。

**C5 声音：语音识别 + 回退**
- 有音轨、有可用的语音识别模型时：音轨按静音点切成 ≤60 秒的片段并行转写，结果按时间码对齐到镜头，`shot.speech` 记逐字台词，`speechSource='audio'`。
- 路径 A 的模型若本身就能听到声音，以它的结果为准，语音识别作为校对；两者矛盾时以语音识别为准，写进 `limitations`。
- **回退**：没有模型、探测不支持、调用失败或超时时，跳过这一层。台词从画面字幕读取（提示词标准：烧录字幕按画面逐字记录，`speechSource='subtitle'`）；字幕也读不到就留空，`limitations` 写「未识别音频；台词仅来自画面字幕」。拆解照常完成。
- 单个片段转写失败只影响它覆盖的镜头。

**C6 拆解结构扩展（向后兼容）**
- `shots[]` 增加：`continuous?`、`hold?`、`speechSource?`、`layer?: 'footage' | 'graphic'`。
- 新增 `overlays[]`（G1…）：叠加图形、拼贴、画中画、彩蛋字幕、梗图、片尾卡。字段：类型、起止时间、内容描述、文字、所在镜头。**它们不进入 `cast`**。
- `overview` 增加 `medium`（游戏 CG、动画、实拍等）。
- 旧拆解缺这些字段时按默认值读取。`renderReferenceBrief` 和面板都兼容。

### D. 拆解：提示词标准（P1）

**D1 `reference.analyze` 方法包**（中英两份，每个分段、静帧、汇总步骤里的副本都要改）
- **拍摄内容与后期包装分开**：叠加图形、拼贴、画中画、彩蛋字幕、梗图、片尾卡记入 `overlays`，不进出场；只有画面主体里实际在场的人、物、场景才算出场。
- **媒介**：单独写，不当作风格的「避免」项。
- **长镜头**：`continuous` 段落写成同一个镜头的运镜轨迹（起点、经过、终点、各自时间点），主体移动不算运镜。
- **定格**：写明定格起止和画面内容，不推断动作。
- **只描述原片**：调用方的要求只用来决定关注点和措辞的取舍，不改变观察结果；转换方案（例如改真人、换风格）不写进拆解。
- **台词来源**：注明是 `audio` 还是 `subtitle`，烧录字幕逐字记录。

**D2 工具说明**
- `analyze_ref_video` 的 `instruction`：只写想重点看什么；转换方案留到 `set_ref_use`、`set_style` 和写分镜时再说。

**D3 分镜包新增「参考片复刻」模块**（storyboard，中英）
- 参考镜头到生成单元的对应：`continuous` 子段合成一个单元，保持连续运镜；剪辑点之间按节奏组成单元。
- `overlays` 和 `hold`：按复刻范围和目标决定沿用、改写还是删去。沿用时写成静帧单元（见 F1）；成片合成不支持静帧时写成视频单元，用最短时长。
- 时长：参考片时长与目标时长冲突时以内容为准，不用无变化的画面凑时长。
- 运镜层关闭时，不沿用参考片的机位和运镜。
- 出场层关闭时，出场按本片文案与资产处理。
- `renderReferenceBrief` 的叙事层只写发生了什么，不再夹带机位信息；机位信息只在运镜层输出。

**D4 风格分层**（style.bind）
- 参考片的风格层原样传入；风格设定区分「媒介转换」和「保留的视觉手法」（例如段落调色、慢动作、闪回处理）。
- 伤妆、血迹等剧情状态不写进风格的负面词。

**D5 资产**（assets.extract 和图片提示词）
- 来自照片、肖像或画面包装的人物，主图是单张肖像，不出三视图设定图。
- `overlays` 不抽成资产，除非分镜明确沿用。

**D6 视频编译**（storyboard_to_video）
- 同一单元引用多张人物设定图时，【参考分工】只锁面容和服装，设定图的版式不进入画面。这条标准已有，再强化一句：多张设定图同框时尤其要遵守。

### E. 复刻面板（P0 / P2）

**E1 复刻开关**（P0）
- 五项每项一行：名称、提示气泡（内容是说明）、开关控件。
- 界面立即生效；600 ms 内的多次改动合并成一次 `set_ref_use`；失败回滚，并按 A2 显示错误。
- 标题旁显示一行汇总，例如「复刻：叙事、风格」。
- 「出场」关闭时，出场列表折叠并显示「未复刻」。

**E2 逐镜播放**（P0）
- 点某一镜，就在那一行展开片段播放器，循环播放该段；复用镜头对话框里的片段播放组件。
- 顶部的原片播放器吸顶，可收起。
- 行上显示联系表缩略图，以及 `continuous`/`hold`/`overlay` 标签。

**E3 出场的人与物**（P2）
- 每项显示原片截图：从该出场首次出现那一镜的联系表里裁出（裁不到就显示联系表的中间格）。
- 三段选择「沿用 / 删去 / 替换」。选「替换」时打开资产选择器（带缩略图，可上传）。
- 「画面包装」单独一组：来自 `overlays`，选项是「沿用 / 删去」。

**E4 参考片段开关**（P2）
- 挪到「运镜」下面作为子项，运镜关闭时禁用。
- 显示当前视频模型是否支持参考视频；不支持时禁用，提示气泡说明原因。
- 逐镜表和镜头对话框里标出会带片段的单元。

**E5 拆解编辑**（P2）
- 改成就地单条编辑：点哪条改哪条，单条保存，带 `expectedVersion`；版本冲突时提示，并按最新版本刷新。
- 逐镜编辑时，旁边是该段片段播放。
- 去掉整份大表单。

### F. 成片合成（P1）

**F1 静帧单元**
- 分镜协议：单元头可写 `still: <原因>`。编译器为这个单元生成图片节点，不生成视频节点。
- 成片合成：图片段用 ffmpeg 生成 N 秒静音片段后再拼接，分辨率、帧率和音轨与其他片段对齐。
- **回退**：
  - 视频模型或图片模型不可用 → 按普通视频单元编译；
  - 合成时图片段生成失败 → 跳过这一段，成片照常输出，合成结果里写一条 warning，面板显示。
- 编译输入摘要里纳入 `still` 标记，用于判断镜头是否过期。

## 3. 数据与上线

- **新增列**：
  - `language_models.audio`；
  - `language_model_preferences.audio_model`；
  - `ai_model_capabilities.audio_input`；
  - 如需记录传输方式，加 `audio_transport`。
- 升级脚本：`db:upgrade:reference-remake`（只增不改，可重复执行，和以往一样先在临时库上演练）。
- 拆解 JSON 的新字段不需要迁移。
- 常量集中放在 `reference-video/segments.ts`：`FRAME_INTERVAL_SECONDS`、`MAX_FRAMES`、`SUB_SEGMENT_SECONDS`、`MAX_SHEETS_PER_CALL`、`BATCH_SECONDS`，以及每秒视频的最低输入 token 数。

## 4. 验证

- **离线单测**：
  - 分段、分批与预算（含 10 分钟、单镜 57 秒、全定格三种夹具）；
  - 对半拆分重试；
  - 定格与子段规划；
  - 悄悄丢弃判定；
  - 语音识别回退（无模型 / 被拒 / 超时 / 返回空）；
  - 拆解旧数据兼容；
  - `renderReferenceBrief` 各层输出；
  - 内核：会话目标 blocked 时允许设置类调用；
  - 错误码映射。
- **集成测试**：一次性 PG（`scripts/test-offline.py`）跑参考片仓库和升级脚本。
- **界面**：用夹具跑 Playwright，覆盖开关状态与合并提交、失败回滚、会话 blocked 时的面板操作、逐镜展开播放、出场替换、参考片段开关的可用条件、单条编辑与版本冲突。
- **检查命令**：`bun run typecheck`、`check:boundaries`、离线全量测试。
- **真实模型**：用这次 canary 的原片回放，由用户执行（[[no-real-tasks-in-testing]]）；测试连接里的视频/音频探测可以在管理端手动触发。

## 5. 实施顺序

1. A1、A2、E1、E2（P0，最先上线）
2. B1、B2（能力探测与兜底），然后 B3 运维
3. C1–C6（确定性拆解与结构）
4. D1–D6（提示词标准）
5. F1（静帧单元）
6. E3–E5（面板交互完善）
7. 写升级脚本、跑全量验证、更新 README §7 和 `docs/architecture.md`

## 6. 实施记录

### 代码位置

| 项 | 位置 |
|---|---|
| A1 面板操作不挂已停止的目标 | `agent-kernel/services/dispatcher.ts`（`run` 的 `origin: 'person'`）、`actions.service.ts` |
| A2 错误码 | `ToolFailureCode`（`agent-kernel/domain/transcript.ts`）、`AgentActionFailureCodeSchema`（contracts）、`agent-session/domain/action-errors.ts`（`session-context` 里统一本地化） |
| B1 视频探测与兜底 | `lib/ai/probe-media.ts`（内置测试片）、`lib/ai/media-probe.ts`、`lib/ai/video-parts.ts`（`NO_VIDEO_MARKER`、`videoInputDropped`）、`LlmPoolModels.probeVideoInput / videoInputConfirmed`、`POST /language-models/probe`、`MediaProbeButton` |
| B2 语音识别 | `lib/ai/transcription.ts`（两种调用方式）、`LlmPoolModels.transcribe / probeAudioInput`、角色 `audio`、`language_models.audio`、`ai_model_capabilities.audio_input / audio_transport` |
| C1–C3 拆解 | `reference-video/segments.ts`（`refineCuts`、`framePlan`、按预算 `frameBatches`、`halves`、`speechWindows`）、`decompose.ts`（一次解码测切点与定格、多帧联系表、`audioClip`） |
| C4–C6 链与结构 | `agent/chains/reference/analyze/chain.ts`（转写层、丢弃判定、对半重试、`overlays` 汇总）、contracts `ReferenceBreakdownSchema`（`medium`、`overlays`、`transcript`、镜头标记） |
| D 提示词 | `prompt-pack/*/reference.analyze.md`、`style.bind.md`、`assets.extract.md`、三个视频包的设定图标准；`writing/storyboard/chain.ts` 的参考片标准；`analyze_ref_video` / `set_ref_use` 说明；`agent-apps/aigc/guides.ts` 的复刻指南 |
| F1 静帧单元 | `storyboardStillOf`（contracts）、`storyboard-to-video/prompt.ts`、`agent-adapters/production.ts`（`stillNodeOf`，`ShotFact.still / stillMediaObjectId`）、`render_final_cut`、`media-compose`（`stillSeconds`、`stillToClip`） |
| E 面板 | `ReferencePanel.tsx`、`reference-span.tsx`、`asset-images.ts`、`ShotPanels.tsx` |
| 升级 | `db/upgrade-reference-remake.ts`、`bun run db:upgrade:reference-remake` |

### 与方案的差异与取舍

- **A1**：没有新增 `setting` 标记。判断依据是「谁发起的」：用户在面板上的直接操作（`runDirect`）不挂到已停止（blocked/failed/completed）的目标上；Agent 自己的调用照旧受目标状态约束。这样覆盖了所有面板操作，也不会放开 Agent。
- **A2**：本地化放在会话上下文 `act`/`estimate` 统一处理，5 个调用点不用逐个改。
- **B1**：「悄悄丢弃」有两个信号：模型按要求回答 `NO_VIDEO_RECEIVED`，或者在还没确认过能看视频的线路上，输入 token 低于「文字估算 ×1.2 + 每秒 40」。已确认的线路只看前一个信号，因为有的服务商不把视频算进输入 token。
- **B2**：未确认的线路在第一次转写前先跑一次探测，避免把丢弃音频后「编出来的字」当成台词。平台通道上的转写调用目前不计费，与参考片分析用量一样按语言模型对待。
- **C1**：长镜头的子段沿用普通 R 编号（标 `continuous`），没有用 R13a 这样的编号，下游的「参考镜头: R…」解析不用改。
- **C5**：时间码优先用 `verbose_json` 的分段；只返回整段文字时，整窗作为一行，由读帧的模型按画面放进各片段。
- **C6 / E3**：画面包装的去留和出场放在同一个 `castMapping` 列表里（用 G 编号），不新增字段。
- **B1 显示**：检测结果显示在「检测」按钮旁，不单独存进模型目录的行；线路级的结果存进 `ai_model_capabilities`，路径选择会直接用上（某条线路确认能看视频即走 A）。
- **C1 / C2 回退**：一次解码的测量失败时，整片按 8 秒均分；某个片段的联系表做不出来时先退到中间一帧，仍失败就不带图（`sheetFailed`，之后不再重测），由总览和相邻片段补上；全片总览做不出来时只是不附总览图。这三种回退都不中断拆解。
- **E4**：镜头对话框的「参考镜头」区在片段确实会发给视频模型时（运镜已复刻、用户允许、模型支持）标出「片段会发给视频模型」。
- **F1**：静帧单元复用关键帧图节点：编译照常产出视频节点和 `--- keyframe ---` 图节点，生成时只跑图节点，成片按单元时长停留。缺少关键帧时按视频单元处理；成片里某张静帧转不成片段就跳过，并写进成片媒体的 `skippedStills`。

### 验证

以下结果都是最终代码一次跑完的：

- `bun run typecheck`（全仓）通过；`check:boundaries` 通过。
- 离线 API 全量 3669 通过 / 0 失败。
- 离线 web + contracts 全量 975 通过 / 0 失败。
- Playwright 夹具：agent-plaza 37/37，设置页全量 134/134。
- 新增单测：
  - 片段细分、帧预算、按预算分批与对半重试、语音窗口；
  - 一次解码测切点与定格、多帧联系表、音频片段（ffmpeg）；
  - 联系表与总览做不出来时的回退，以及回退后不再重测；
  - 静帧转片段并参与拼接；
  - 链：视频被拒、悄悄丢弃（token 与标记）、转写注入与回退；
  - 参考片说明里的标记与画面包装；
  - 会话目标阻塞时的面板操作；
  - 升级脚本（一次性 PG）。
- 新增 Playwright：开关状态、合并提交、失败回滚与本地化提示；出场截图、三段选择、缩略图替换、上传；画面包装；行内播放；单条编辑；语音识别模型与检测按钮；模型目录六个角色。
- 真实模型：没有跑，由用户验证。建议用这次灰度会话的原片（`temp/image/1.mp4`）重新解析后回放。

### 上线

1. 各环境切到新镜像之前，先跑 `bun run db:upgrade:reference-remake`（只加可空列，可重复执行；旧代码不读这些列，可以提前跑）。
2. B3 运维：在管理端模型目录给真正能透传视频的通道标「支持视频」，并用「检测」确认，再设平台默认的视频理解模型；需要台词时设语音识别模型并检测。sub2api 上的 gpt-6.1-sol 实测会丢弃视频，不要标。
3. 已经拆解过的参考片不会自动套用新的拆解方式，需要重新解析才能得到片段细分、画面包装和转写。
