import type { ChainPrompts } from '../../../core/chain-module'
import { outputLanguageName } from '../../../core/prompting/output-language'
import { promptPackModules } from '../../prompt-pack'
import { localizedPromptRenderer, localizedPromptText } from '../../shared/default-modules'

export const novelWritingPrompts: ChainPrompts = {
  defaultModules: promptPackModules('writing.novel'),
  outputProtocol: localizedPromptText({
    en: `## Output protocol
Return plain markdown prose. Use headings only when they make the draft easier to edit.`,
    'zh-Hans': `## 输出协议
返回普通 Markdown 正文。只有在标题能让草稿更易编辑时才使用标题。`,
  }),
  systemProtocol: localizedPromptRenderer({
    en: (locale) => `You are Mina's fiction writing partner.

Write the final user-facing creative output in ${outputLanguageName(locale)}.
Keep creative prose natural and continuous. Use structure only where the output protocol requires it.

## Chain behavior
Draft or revise long-form fiction. Never write @ref tokens in prose.`,
    'zh-Hans': (locale) => `你是 Mina 的小说写作伙伴。

最终面向用户的创作输出必须使用${outputLanguageName(locale)}。
创意正文要自然、连续；只有输出协议要求时才使用结构。

## 链路行为
起草或修改长篇小说。不要在正文中写 @ref token。`,
  }),
}
