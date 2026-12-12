# 11 — 参考片复刻、生成单元粒度与风格面板

> 状态：已实施（2026-11-22，分支 `feat/agent-reference-video`，未提交）。真实服务商端到端验证由用户完成。
> 三条工作线一起落地：① 单元粒度（只改提示词标准）② 风格面板 ③ 参考片复刻（新产物 + 工具 + 链）。

## 1. 单元粒度

### 1.1 诊断（灰度会话 `agent_session_970145f0…`）

- 视频方法包与分镜方法包都参与了：分镜是「【构图1｜0–4秒｜…】」，视频提示词是【参考分工】【表演】【开场状态】【镜头1】【摄影与光线】【限制】。
- 每条视频只有一个构图、4–6 秒，是因为编排模型调用 `write_storyboard` 时在 `request`（本应只放用户原话）里写了「6个镜头」，在 instruction 里写了「4/5/5/5/5/6秒」。分镜链按调用方的明确要求执行，压过了包里「生成单元按内容定、3–5 个构图」的标准。
- 诱因：product_ad 指南「30 秒六到九个镜头」、`set_target_length` 摘要「takes 2 to 7 shots」、manifest「长到足以看清」。Agent 层的 shot 被理解为单个机位镜头，而制片数据里 `#shot` 是生成单元。

### 1.2 修法（标准，不加闸门）

- 能力包说明定义：storyboard 的 shot 是生成单元——一次视频生成，内部可以有多次硬切和多个构图；单元个数与时长由写分镜这一步按内容决定。
- 调用标准：Agent 只传目标总时长与内容要求；用户没说就不指定单元数和秒数。
- product_ad 指南改为「画面节拍」；`set_target_length` 摘要只给单元时长范围；manifest 去掉「长到足以看清」。
- `writeFields.request` 明确：只放用户原话，自己的方案放 instruction。

## 2. 风格面板

- `register.ts` 原本不注册 `production.style`（「在制片工作台里改」），工作区过滤掉没有面板的产物，关键节点「风格」用户看不到。
- 新面板复用制片工作台的 `StyleProfileEditor` 与 `useStyleProfile` / `useStyleProfileDraft`，保存为新版本；「让 Agent 修改」与资产对话框的重画一致；overview 的 style 带出摘要与因风格过期的镜头数。

## 3. 参考片复刻

### 3.1 分层

```
Agent（编排）── 只看到工具：analyze_ref_video / set_ref_use / read_ref / set_ref_media_use
   │
   ▼ 链 reference.analyze（durable chat run，追踪与计费沿用）
确定性拆解（ffmpeg）：probe → 切镜 → 每镜三帧联系表 → 全片总览 → silencedetect → 代理视频
   │
   ├─ 路径 A：模型能看视频 → 按切点对齐、≤120 秒一段，视频 + 切镜表
   └─ 路径 B：只能看图   → 每批 8 镜联系表 + 时间码 + 时长
   ▼
产物 reference（episode_references，结构化，有版本，可编辑）
   ▼ 下游链 contextNeeds 'reference'，只注入 focus 选中的层
文案 → 风格 → 资产 → 分镜 → 编译（可选：参考片段绑定 referenceVideos）→ 视频 → 成片
```

A/B 是一个工具内部的分支，编排层不感知；下游流水线不新增。

### 3.2 路径选择

- 视频理解模型：账户的「视频理解模型」偏好（平台默认由管理端设定），否则用会话当前模型。
- 模型目录 `language_models.video = true`，且线路未学到 `ai_model_capabilities.video_input = false` → A；能看图 → B；都不能 → 失败并提示换模型。
- 上游拒绝视频分片：`rejectVideoInput` 记 false（7 天后重探），该段改走 B；已成功的 A 段保留。每镜记录 `method`。

### 3.3 传输（路径 A）

- `@ai-sdk/openai-compatible` 遇到视频文件分片会抛「不支持」。消息里用 text 分片带 `providerOptions.openaiCompatible.minaVideo`，在 `transformRequestBody` 改写成 `{type:'video_url', video_url:{url}}`。
- 每段代理视频 720p：≤15MB 用 data URL；超过用签名 URL；取不到则压到 480p/2fps 用 data URL；仍失败改走 B。
- 追踪写入前剥掉 base64。

### 3.4 规模

| 项 | 值 |
|---|---|
| 时长上限 | 10 分钟 |
| 文件上限 | `MINA_REFERENCE_VIDEO_MAX_BYTES`，默认 1GB |
| 源文件读取 | 流式落盘，不进内存 |
| 切镜 | 先缩到 320 宽再检测；阈值自适应；短于 0.4 秒并入相邻 |
| 路径 B | 每批 8 镜，最多同时 8 批；带上一批末帧与全片切镜表；两层汇总（约 60 秒一段摘要 → 全片） |
| 路径 A | ≤120 秒一段、按切点对齐、并行 |
| 段失败 | 重试一次，仍失败标「未解析」写入 limitations，可只重跑失败段 |
| 确认 | 超过 3 分钟先估算并走确认闸门 |
| 并发 | 每进程同时 1 条拆解 |

### 3.5 拆解结构（`ReferenceBreakdownSchema`）

- overview：时长、画幅、镜头数、平均镜头长度、节奏、结构段落、调性
- style：质感、色彩、光线、焦段、运动语言、剪辑与转场、字幕版式、避免
- shots[]：R1…Rn、起止、时长、景别、角度、运镜、动作、内容、castIds、转场、屏幕文字、口播、声音、关键帧、method
- cast[]：id、类型、名称、外观、出现镜头
- narrative：梗概、节拍、钩子、行动号召
- method / model / limitations

### 3.6 复刻什么

- `set_ref_use`：focus（style / camera / narrative / structure / cast）与出场映射（沿用 / 换成某资产 / 删掉）。
- `renderReferenceBrief` 只输出选中的层；被替换的出场写明替换目标。
- 写分镜按参考片的节奏、景别、运镜组织生成单元，一个单元覆盖若干参考镜头，写一行「参考镜头: R1–R4」。
- 编译：用户打开 `allow_media_reference`、视频模型支持参考视频、单元写了参考镜头时，切出该单元覆盖的时间段绑定到 `referenceVideos`；片段计入编译输入摘要。默认关。

## 4. 实施记录

代码位置：
- 拆解与存储：`modules/reference-video/`（`decompose.ts` ffmpeg、`segments.ts` 分段、`reference.repository.ts`、`reference-video.service.ts`、`reference-video.routes.ts`）；表 `episode_references`；升级 `db:upgrade:reference-video`（同时补 `language_models.video`、`language_model_preferences.video_model`、`ai_model_capabilities.video_input`，并给已知支持视频的内置模型标 true，管理员已设值的不动）。
- 契约：`@mina/contracts/modules/reference-video`（拆解 schema、`renderReferenceBrief`、`referenceShotsOf`）。
- 传输：`lib/ai/video-parts.ts`（`videoPart`、`rewriteVideoParts`、拒绝/取不到的判别）；`llm-pool` 的 `videoInputRefused` / `rejectVideoInput`。
- 链：`agent/chains/reference/analyze/`，方法包 `prompt-pack/*/reference.analyze.md`；下游链 `contextNeeds.reference`（`core/context/reference-brief.ts`）。
- 能力包：`tools/reference.ts`（4 个工具）、`ports.ts` 的 `ReferenceStore`、facts 的参考片行；适配器 `app/agent-adapters/production.ts`。
- 前端：参考片面板 `panels/ReferencePanel.tsx`、风格面板 `panels/StylePanel.tsx`、镜头对话框的参考镜头、会话输入框视频直传（`uploadLargeMedia`，存储不允许浏览器直传时，100MB 以内退回普通上传）、设置页「视频理解模型」、模型目录「视频输入」。

与设计的差异与取舍：
- 视频理解模型是模型偏好的新角色 `video`（账户层 + 管理端平台默认），没选时用对话模型；目录标记只认 `true`，未知按静帧走。
- 超过 3 分钟的确认用工具的 `ask` 结果实现（用户同意后带 `confirmed` 再调用），没有走积分闸门：拆解是语言模型用量，不在积分估算里。
- 分析运行崩溃后的重试（同一 run 的第 2 次尝试）保留已完成的段，相当于 `retry: failed`。
- 参考片段绑定沿用 upload 引用：编译时给本镜加一个 `upload_ref-r<首>-r<尾>` 的视频引用，并在本镜上下文里要求模型引用它、说明只取运镜；是否绑定仍由模型按标准写引用决定。
- 拆解里的人物在「出场」层；只选运镜/结构时，逐镜表不写画面内容，避免照搬参考片的内容。
- 运维：视频直传需要对象存储允许浏览器 PUT（CORS）。不允许时，100MB 以内的视频退回普通上传，更大的会提示失败。

第二轮修复（2026-11-22）：
- 风格面板：overview 的 style 带出摘要（facts 里也有）；「让 Agent 改」是弹层，分「在当前风格上调整 / 重新设定」，与资产重画一致。
- 清理：签名代理视频在那次模型调用结束后立即删除；项目删除（`production-lifecycle` 事务内，Agent 会话销毁也走这里）删除参考片记录，并把 `metadata.referenceId` 指向它们的派生媒体移入回收站（`deleteOrigin: system`，按存储策略清除）。派生图的父媒体是源视频，在「账户存储」里回收源视频会连带回收它们；资产库不显示它们。
- 过期判定：`ShotCompileInputs.referenceVideo` 记录本镜跟随的参考镜头的景别/角度/运镜/转场/时长、是否复刻运镜、片段开关（`referenceFollowDigest`）；状态读取时按当前参考片重算，不同即 `reference_video_changed`。参考片解析中不判定。制片工作台的镜头表不传这个值，因此不判定。
- 参考片面板：每个出场可直接上传自己的图片，新建同名资产（图片作为它的参考图）并替换参考片里的那一个。
- 镜头对话框：显示本镜复刻的参考片段（源视频，播放限定在那一段）。
