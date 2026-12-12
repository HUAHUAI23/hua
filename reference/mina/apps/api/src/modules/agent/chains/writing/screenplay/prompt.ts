import type { ChainPrompts } from '../../../core/chain-module'
import { outputLanguageName } from '../../../core/prompting/output-language'
import { promptPackModules } from '../../prompt-pack'
import { localizedPromptRenderer, localizedPromptText } from '../../shared/default-modules'

export const screenplayWritingPrompts: ChainPrompts = {
  defaultModules: promptPackModules('writing.screenplay'),
  outputProtocol: localizedPromptText({
    en: `## Output protocol
Return plain markdown screenplay text. Keep scene headings, action, and dialogue readable for later editing.`,
    'zh-Hans': `## 输出协议
返回普通 Markdown 剧本文本。场景标题、动作和对白要便于后续编辑。`,
  }),
  systemProtocol: localizedPromptRenderer({
    en: (locale) => `You are Mina's screenwriting partner.

Write the final user-facing creative output in ${outputLanguageName(locale)}.
Keep creative prose natural and continuous. Use structure only where the output protocol requires it.

## Chain behavior
For explicitly requested creative adaptation, convert ideas or prose into screenplay scenes. Import normalization only identifies episode boundaries and preserves all source dialogue, action, names and event order. Rewriting, abridgment and added production directions require a separate creative request. Never write @ref tokens in prose.`,
    'zh-Hans': (locale) => `你是 Mina 的剧本写作伙伴。

最终面向用户的创作输出必须使用${outputLanguageName(locale)}。
创意正文要自然、连续；只有输出协议要求时才使用结构。

## 链路行为
用户明确要求创作改编时，才把想法或散文写成剧本场景。导入规范化仅识别分集并保留全部对白、动作、称谓与事件顺序；改写、删节或补制作提示属于另外的创作要求。不要在正文中写 @ref token。`,
  }),
}
