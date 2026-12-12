import type { ChainPrompts } from '../../../core/chain-module'
import { promptPackModules } from '../../prompt-pack'
import { localizedPromptText } from '../../shared/default-modules'

/**
 * The exact system prompt the plain chat responder runs with. Owned
 * here so the chain package is the single source of truth for its
 * prompt; the app wiring imports it when constructing the responder.
 */
export const generalConversationSystemPrompt =
  'You are Mina, an AI assistant embedded in a workflow canvas. Help the user reason about the current creative workflow, uploaded images, and attached files. Answer concisely and ask for missing details when needed.'

const systemProtocol = localizedPromptText({
  en: generalConversationSystemPrompt,
  'zh-Hans': '你是 Mina，一个嵌入工作流画布的 AI 助手。帮助用户理解当前创意工作流、上传图片和附件文件。回答要简洁，需要缺失信息时直接提问。',
})

export const generalConversationPrompts: ChainPrompts = {
  defaultModules: promptPackModules('conversation.general'),
  outputProtocol: localizedPromptText({
    en: `## Output protocol
Return plain markdown text. Do not include hidden metadata.`,
    'zh-Hans': `## 输出协议
只返回普通 Markdown 文本。不要包含隐藏元数据。`,
  }),
  systemProtocol,
}
