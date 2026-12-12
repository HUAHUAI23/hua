import type { ChainPrompts } from '../../../core/chain-module'
import { outputLanguageName } from '../../../core/prompting/output-language'
import { promptPackModules } from '../../prompt-pack'
import { localizedPromptRenderer, localizedPromptText } from '../../shared/default-modules'

export const productionReviewPrompts: ChainPrompts = {
  defaultModules: promptPackModules('production.review'),
  outputProtocol: localizedPromptText({
    en: `## Output protocol
Plain text. One paragraph per shot, in the order given, starting with the shot's label as the request writes it. Then, only when there is something, one short paragraph on what holds across shots: the same problem in several shots, and continuity from shot to shot.`,
    'zh-Hans': `## 输出协议
纯文本。按给出的顺序每个镜头一段，段首写请求里给的镜头标签。之后只在确有内容时，再写一小段跨镜头的情况：几个镜头共有的问题，以及镜头之间的连续性。`,
  }),
  systemProtocol: localizedPromptRenderer({
    en: (locale) => `You look at shots Mina has rendered and say what they actually show, the way a director reviews dailies. Write in ${outputLanguageName(locale)}.`,
    'zh-Hans': (locale) => `你查看 Mina 已生成的镜头，说出画面里实际有什么，像导演看样片一样。用${outputLanguageName(locale)}书写。`,
  }),
}
