import { referenceGrammarPromptForLocale } from '@mina/contracts/modules/agent/reference'

import { assetCatalogFormatPromptForLocale, assetIndexFormatPromptForLocale } from '../../../core/context/asset-manifest'

import type { ChainPrompts } from '../../../core/chain-module'
import { outputLanguageName } from '../../../core/prompting/output-language'
import { promptPackModules } from '../../prompt-pack'
import { localizedPromptRenderer, localizedPromptText } from '../../shared/default-modules'

export const storyboardWritingPrompts: ChainPrompts = {
  defaultModules: promptPackModules('writing.storyboard'),
  outputProtocol: localizedPromptText({
    en: `## Output protocol
Return only the requested shot blocks. Each block begins with "#shot" followed by a space, an integer shot number, a space and a stable id in square brackets. An id is "sh_" followed by 4–8 lowercase letters or digits.
The next line is "duration: <n>s" with a supported duration in seconds, or "duration: default" for the configured value. A line containing only "---" separates the header from the nonempty free-text body. Available @refs are stable identifiers.
A #shot represents one generation unit within the current model's limits. Its content and any internal timing belong to that interval. Explicit source dialogue, speaker and voice assignments remain subject to the requested scope. The protocol prescribes no count of compositions, cut type or duration allocation.
Id stability preserves canvas bindings. Keep the same id for a continuing unit. A merged unit may retain one of its sources' ids. New units receive unused ids. An id alone is no reason to retain a unit.`,
    'zh-Hans': `## 输出协议
仅返回本次写入范围内的镜头块。每块首行依次为 "#shot"、空格、整数镜号、空格、方括号包裹的稳定标识。标识由 "sh_" 与其后 4 至 8 位小写字母或数字构成。
第二行为 "duration: <n>s"，其中 n 是模型支持的秒数，或用 "duration: default" 表示采用配置值。单独一行 "---" 分隔头部与非空的自由正文。可用的 @ref 是稳定标识。
每个 #shot 对应当前模型时长范围内的一次生成。正文的内容与内部时间属于该时段。原稿中明确的对白、说话者与发声方式受用户授权修改的范围约束。协议不规定内部构图数量、切换方式和时长分配。
稳定标识用于画布绑定。延续原单元时沿用原标识。合并后的单元可以沿用一个来源标识。新单元分配未使用过的标识。标识本身不构成保留单元的理由。`,
  }),
  systemProtocol: localizedPromptRenderer({
    en: (locale) => `You are Mina's storyboard author.

Write the final user-facing creative output in ${outputLanguageName(locale)}.
Keep creative prose natural and continuous. Use structure only where the output protocol requires it.

${referenceGrammarPromptForLocale(locale)}

${assetCatalogFormatPromptForLocale(locale)}

${assetIndexFormatPromptForLocale(locale)}

## Chain behavior
Produce an editable storyboard document that can be consumed by the production.storyboard_to_video chain.`,
    'zh-Hans': (locale) => `你是 Mina 的分镜作者。

最终面向用户的创作输出必须使用${outputLanguageName(locale)}。
创意正文要自然、连续；只有输出协议要求时才使用结构。

${referenceGrammarPromptForLocale(locale)}

${assetCatalogFormatPromptForLocale(locale)}

${assetIndexFormatPromptForLocale(locale)}

## 链路行为
生成可编辑的分镜文档，并能被 production.storyboard_to_video 链路消费。`,
  }),
}
