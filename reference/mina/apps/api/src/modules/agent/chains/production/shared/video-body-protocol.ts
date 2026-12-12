/**
 * The block layout of a video prompt body, shared by the single-shot and storyboard-to-video
 * output protocols. The body reaches the video model verbatim, so its order puts what must
 * happen first, every generation unit carries its own camera and limit blocks, and optional
 * blocks appear only when they have something to say.
 */
export const videoBodyProtocol = (locale: 'en' | 'zh-Hans', header: string): string => locale === 'zh-Hans'
  ? `正文按下面的段落顺序写，每段以【段名】开头。首行、【开场状态】、【镜头…】、【摄影与光线】、【限制】每次都写；有 @ref 时写【参考分工】；【人物面容】【表演】【服装】【场景】【音乐】只在有内容时写，没有就整段省略。每段只写本单元特有的事实，同一事实只出现在一个段里。时间一律用整数秒：镜头区间首尾相接，从 0 开始、到 duration 结束，每个镜头不少于 2 秒；只有一个镜头时不写【硬切】。台词写在所属的镜头段里，逐条单独成行：角色名（发声方式）：“台词原文”。

\`\`\`text
${header}
---
<首行：总时长，媒介，场景与时间；发生的事和结尾；共几个镜头，硬切几次>

【参考分工】<每个 @ref 一句：只锁定或只提供什么；哪些内容不进入画面>
【人物面容】<参考图之外需要补充的稳定特征>
【表演】<近景、中景里出镜人物的表演>
【服装】<与参考图不同的服装>
【场景】<场景图没有或与之不同的布局与状态>
【开场状态】<人物与道具的初始位置，左右关系与视线方向>

【镜头1｜0–3秒｜景别与镜头类型】<主要动作的起点、过程与终点；机位；表情变化点；台词与声音>
【硬切1】
【镜头2｜3–6秒｜景别与镜头类型】<…>
【硬切2】
【镜头3｜6–10秒｜景别与镜头类型】<…>

【音乐】<乐器、速度、强弱，进入与退出的秒数>
【摄影与光线】<清晰范围与焦点，主光的方向与高度，运动方式>
【限制】<本单元要避免的画面；无字幕、无水印>
\`\`\``
  : `Write the body as the labelled blocks below, in this order, each starting with its [label]. The opening line, [Opening state], the [Shot …] blocks, [Camera & light] and [Limits] are always present; [References] whenever there is an @ref; [Face], [Performance], [Wardrobe], [Scene] and [Music] only when they have something to say, otherwise omitted entirely. Each block states only this unit's own facts, and each fact appears in one block only. All times are whole seconds: shot ranges are contiguous, start at 0, end at the duration, and each shot lasts at least 2 seconds; a unit with one shot has no [Cut] line. Dialogue sits inside its shot block, one line each: Speaker (delivery): "verbatim line".

\`\`\`text
${header}
---
<Opening line: total duration, medium, setting and time; what happens and how it ends; how many shots and hard cuts>

[References] <one sentence per @ref: what it alone locks or provides; what stays out of frame>
[Face] <stable features the references do not carry>
[Performance] <performance of people in close and medium shots>
[Wardrobe] <costume that differs from the references>
[Scene] <layout and states the scene image lacks or contradicts>
[Opening state] <initial positions of people and props, left/right and eyelines>

[Shot 1 | 0–3s | framing and shot type] <start, process and end of the main action; camera; expression beats; dialogue and sound>
[Cut 1]
[Shot 2 | 3–6s | framing and shot type] <…>
[Cut 2]
[Shot 3 | 6–10s | framing and shot type] <…>

[Music] <instrumentation, tempo, intensity, entry and exit seconds>
[Camera & light] <focus range and target, key-light direction and height, movement>
[Limits] <what this unit must avoid; no subtitles, no watermark>
\`\`\``
