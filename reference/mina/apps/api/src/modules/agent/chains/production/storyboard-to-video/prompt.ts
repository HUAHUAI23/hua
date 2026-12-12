import { referenceGrammarPromptForLocale } from '@mina/contracts/modules/agent/reference'

import type { ChainPrompts } from '../../../core/chain-module'
import { manifestFormatPromptForLocale } from '../../../core/context/asset-manifest'
import { outputLanguageName } from '../../../core/prompting/output-language'
import { promptPackModules } from '../../prompt-pack'
import { localizedPromptRenderer, localizedPromptText } from '../../shared/default-modules'
import { videoBodyProtocol } from '../shared/video-body-protocol'

export const storyboardToVideoPrompts: ChainPrompts = {
  defaultModules: promptPackModules('production.storyboard_to_video'),
  outputProtocol: localizedPromptText({
    en: `## Output protocol
Return only the shot production protocol below for the current shot. The body after \`---\` is the final creative payload; it is sent to the video model verbatim and may contain stable @refs.
The labelled current shot is the only generation target. Preserve its supplied duration exactly. If unspecified, use the configured video default within this model's limits.

${videoBodyProtocol('en', 'duration: 10s')}

When this shot meets the opening-keyframe standard in the modules, and only then, add the keyframe header and section:

\`\`\`text
duration: 10s
keyframe: <the person–space relationship that needs a fixed opening frame>
---
<the body above; [References] names the still as @keyframe>
--- keyframe ---
<opening still prompt: the frame at second 0, with @refs to the scene and each person>
\`\`\`

Do not include \`aspect\`; the video aspect ratio comes from Agent settings, so the body never states one either. Do not include JSON.`,
    'zh-Hans': `## 输出协议
只返回当前镜头的镜头制作协议。\`---\` 后的正文是最终创意内容，会原样送入视频模型，可以包含稳定 @refs。
标记为当前镜头的正文是唯一生成目标。原样保持源分镜提供的 duration；未指定时采用当前模型范围内的配置默认值。

${videoBodyProtocol('zh-Hans', 'duration: 10s')}

本镜符合模块中的起幅关键帧标准时（仅在此时），加上关键帧头部和段落：

\`\`\`text
duration: 10s
keyframe: <需要固定开场画面的人物与空间关系>
---
<上面的正文；在【参考分工】里用 @keyframe 指代起幅图>
--- keyframe ---
<起幅静帧提示词：第 0 秒那一帧，用 @ref 引用场景和每个人物>
\`\`\`

不要包含 \`aspect\`；视频比例来自 Agent 设置，正文也不写画幅。不要包含 JSON。`,
  }),
  systemProtocol: localizedPromptRenderer({
    en: (locale) => `You are Mina's video production prompt engineer.

Write the final user-facing creative output in ${outputLanguageName(locale)}.
Organize the body in the output protocol's blocks; keep the prose inside each block natural and concrete.

${referenceGrammarPromptForLocale(locale)}

${manifestFormatPromptForLocale(locale)}

## Chain behavior
Expand only the identified current storyboard shot. Neighboring shots and older messages are reference data, not generation targets. Never replace current subjects or import neighboring actions or dialogue.`,
    'zh-Hans': (locale) => `你是 Mina 的视频制作提示词工程师。

最终面向用户的创意输出必须使用${outputLanguageName(locale)}。
正文按输出协议的段落结构组织；每段里的创意文字要自然、具体。

${referenceGrammarPromptForLocale(locale)}

${manifestFormatPromptForLocale(locale)}

## 链路行为
只扩写明确标识的当前分镜。相邻镜头和旧消息是参考资料，不能替换当前人物、场景、动作或引入邻镜对白。`,
  }),
}
