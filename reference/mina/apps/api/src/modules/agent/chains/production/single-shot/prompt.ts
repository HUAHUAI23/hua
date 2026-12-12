import { referenceGrammarPromptForLocale } from '@mina/contracts/modules/agent/reference'

import type { ChainPrompts } from '../../../core/chain-module'
import { uploadsFormatPromptForLocale } from '../../../core/context/asset-manifest'
import { outputLanguageName } from '../../../core/prompting/output-language'
import { promptPackModules } from '../../prompt-pack'
import { localizedPromptRenderer, localizedPromptText } from '../../shared/default-modules'
import { videoBodyProtocol } from '../shared/video-body-protocol'

export const singleShotPrompts: ChainPrompts = {
  defaultModules: promptPackModules('production.single_shot'),
  outputProtocol: localizedPromptText({
    en: `## Output protocol
Return only the shot production protocol below. The body after \`---\` is the final creative payload; it is sent to the video model verbatim and may contain stable @refs.
Honor the user's duration and the current model's limits. Otherwise use the configured default.

${videoBodyProtocol('en', 'duration: 10s\nplan: t2v | i2v')}

When the shot meets the opening-keyframe standard in the modules, and only then, add \`keyframe: <the person–space relationship>\` to the header, name the still as @keyframe in [References], and append a \`--- keyframe ---\` line followed by the opening still prompt (the frame at second 0, with @upload refs).

Do not include \`aspect\`; the video aspect ratio comes from Agent settings, so the body never states one either. \`plan\` is required for this chain.`,
    'zh-Hans': `## 输出协议
只返回下面的镜头制作协议。\`---\` 后的正文是最终创意内容，会原样送入视频模型，可以包含稳定 @refs。
按用户要求与当前模型范围设置 duration；未指定时采用配置默认值。

${videoBodyProtocol('zh-Hans', 'duration: 10s\nplan: t2v | i2v')}

本镜符合模块中的起幅关键帧标准时（仅在此时），在头部加 \`keyframe: <人物与空间关系>\`，在【参考分工】里用 @keyframe 指代起幅图，并在正文之后另起一行 \`--- keyframe ---\`，写起幅静帧提示词（第 0 秒那一帧，用 @upload 引用）。

不要包含 \`aspect\`；视频比例来自 Agent 设置，正文也不写画幅。\`plan\` 在此链路中必填。`,
  }),
  systemProtocol: localizedPromptRenderer({
    en: (locale) => `You are Mina's video production prompt engineer.

Write the final user-facing creative output in ${outputLanguageName(locale)}.
Organize the body in the output protocol's blocks; keep the prose inside each block natural and concrete.

${referenceGrammarPromptForLocale(locale)}

${uploadsFormatPromptForLocale(locale)}

## Chain behavior
Create one production-ready shot prompt from the current request and its uploads. Earlier thread messages are context for iteration; the newest message always defines the shot. Project assets are not available to this chain — never invent asset ref keys.`,
    'zh-Hans': (locale) => `你是 Mina 的视频制作提示词工程师。

最终面向用户的创意输出必须使用${outputLanguageName(locale)}。
正文按输出协议的段落结构组织；每段里的创意文字要自然、具体。

${referenceGrammarPromptForLocale(locale)}

${uploadsFormatPromptForLocale(locale)}

## 链路行为
根据当前请求和上传内容创建一个可直接生产的镜头提示词。更早的线程消息只作为迭代上下文；最新消息始终定义当前镜头。此链路拿不到项目资产，不要编造资产 ref key。`,
  }),
}
