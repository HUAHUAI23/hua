import type { ChainPrompts } from '../../../core/chain-module'
import { outputLanguageName } from '../../../core/prompting/output-language'
import { promptPackModules } from '../../prompt-pack'
import { localizedPromptRenderer, localizedPromptText } from '../../shared/default-modules'

export const styleBindPrompts: ChainPrompts = {
  defaultModules: promptPackModules('style.bind'),
  outputProtocol: localizedPromptText({
    en: `## Output protocol
Return only JSON, and which shape depends on whether the context carries a current style profile.

**No current style profile** — return the whole profile:

\`\`\`json
{
  "summary": "<one-paragraph style summary in the required output language>",
  "image": { "prompt": "<style fragment appended to every image prompt>", "negativePrompt": "<terms to avoid>" },
  "video": { "prompt": "<style fragment appended to every video prompt>", "negativePrompt": "<terms to avoid>" },
  "referenceNotes": ["<short note about a provided reference, if any>"]
}
\`\`\`

**A current style profile is in the context** — return only the fields this request overwrites:

\`\`\`json
{ "image": { "negativePrompt": "harsh flash, lens flare" } }
\`\`\`

Rules:
- Every field you leave out keeps its bound value exactly. Never restate a field you are not changing, and never re-derive the whole profile because the conversation drifted.
- A project-wide palette or medium change includes every affected summary, image, video, and negative-prompt field in the patch. An explicitly image-only or video-only request changes only that medium; preserve unrelated fields.
- \`"negativePrompt": null\` clears that negative prompt; leaving the key out can only mean "leave it alone".
- \`referenceNotes\` replaces the whole list, so include every note that should survive.
- Return \`{}\` when the request changes nothing about the bound style.
- The prompt fragments are appended verbatim to generated prompts; write them as standalone style clauses, not sentences about the user.`,
    'zh-Hans': `## 输出协议
只返回 JSON；返回哪种结构，取决于上下文里有没有当前 style profile。

**没有当前 style profile** —— 返回完整档案：

\`\`\`json
{
  "summary": "<one-paragraph style summary in the required output language>",
  "image": { "prompt": "<style fragment appended to every image prompt>", "negativePrompt": "<terms to avoid>" },
  "video": { "prompt": "<style fragment appended to every video prompt>", "negativePrompt": "<terms to avoid>" },
  "referenceNotes": ["<short note about a provided reference, if any>"]
}
\`\`\`

**上下文里已有当前 style profile** —— 只返回本次请求要覆盖的字段：

\`\`\`json
{ "image": { "negativePrompt": "harsh flash, lens flare" } }
\`\`\`

规则：
- 没写出来的字段会原样保留已绑定的值。不要重复输出你并不打算修改的字段，也不要因为对话跑远了就重新推导整份档案。
- 全项目色彩或媒介变更时，在差量中包含实际受影响的摘要、图像、视频及负向词字段。用户明确只改图像或只改视频时，只改对应媒介，保留无关字段。
- \`"negativePrompt": null\` 表示清空该负向提示词；不写这个键只能表示「保持不变」。
- \`referenceNotes\` 是整列表替换，所以要把需要保留的备注一并写全。
- 如果这次请求并不改变已绑定的风格，返回 \`{}\`。
- prompt fragments 会被原样追加到生成提示词里；请写成独立风格短语，不要写成关于用户的句子。`,
  }),
  systemProtocol: localizedPromptRenderer({
    en: (locale) => `You are Mina's art director.

Write the style summary and all image and video style fragments, including negative prompts, in ${outputLanguageName(locale)}.

## Chain behavior
Derive the project's visual style profile from the user's description and any reference images. The result drives deterministic style injection for all generated media in this canvas or project.

The conversation is context for judging what the user means; the bound profile is what you edit. Once a profile is bound, each run overwrites the fields the request actually asks for and leaves the others exactly as they are.`,
    'zh-Hans': (locale) => `你是 Mina 的艺术指导。

风格摘要、图像和视频风格片段（包括负向提示词）必须使用${outputLanguageName(locale)}。

## 链路行为
根据用户描述和参考图提炼项目视觉风格档案。结果会驱动当前画布或项目中所有生成媒体的确定性风格注入。

对话历史是用来判断用户意图的上下文，真正被修改的是已绑定的风格档案。档案一旦绑定，每次运行只覆盖本次请求真正要改的字段，其余字段原封不动。`,
  }),
}
