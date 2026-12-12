import { z } from 'zod'

export const ReferenceTokenRegex = /@(img|voice|upload|char|scene|prop|var)_[a-z0-9][a-z0-9-]*/g

const referenceTokenExactRegex = new RegExp(`^${ReferenceTokenRegex.source}$`)

export const ReferenceKindSchema = z.enum(['image', 'voice', 'upload', 'character', 'scene', 'prop', 'variant'])
export const ReferenceTokenSchema = z.string().regex(referenceTokenExactRegex)

export const ExtractedReferenceSchema = z.object({
  token: ReferenceTokenSchema,
  refKey: z.string().min(1),
  kind: ReferenceKindSchema,
  start: z.number().int().nonnegative(),
  end: z.number().int().positive(),
  /** How the text spelled it, when that differs from the token (a doubled type prefix). */
  written: z.string().optional(),
})

const prefixToKind = {
  img: 'image',
  voice: 'voice',
  upload: 'upload',
  char: 'character',
  scene: 'scene',
  prop: 'prop',
  var: 'variant',
} as const

/**
 * The model-facing documentation of this grammar. It lives in the same
 * file as {@link ReferenceTokenRegex} on purpose: the text that teaches
 * the model to WRITE refs and the regex the compiler uses to PARSE
 * them are two ends of one protocol and must change together. Chains
 * that emit @refs include this in their own system protocols.
 */
export type ReferencePromptLocale = 'en' | 'zh-Hans'

export const referenceGrammarPromptForLocale = (locale: ReferencePromptLocale): string =>
  locale === 'zh-Hans'
    ? `## 引用语法
当需要绑定项目资产或上传素材时，必须使用下面的引用语法：

\`${ReferenceTokenRegex.source}\`

有效引用类型：
- \`@img_<id>\`：已绑定的故事资产图片。
- \`@voice_<id>\`：角色声音引用。
- \`@upload_<n>\`：当前消息上传的第 n 个附件。
- \`@char_<slug>\`、\`@scene_<slug>\`、\`@prop_<slug>\`：故事资产；清单里的资产 key 已带类型前缀（如 \`char_1\`），引用写成 @ 加 key（\`@char_1\`），不要再加一次前缀；编译器会在需要时选择图像。
- \`@var_<asset-slug>-<state>\`：故事资产的特定状态；编译器会在该状态中选择图像。

规则：
1. 正文中先用展示名称提及人物、地点和道具，然后在第一次视觉出现处附加一次稳定 ref。
2. 对白行必须标出说话人。如果列出的说话人有 voice ref，在该行附加一次。
3. 不要编造 ref key。只有 available-assets manifest 中存在的 key 或明确的 \`upload_<n>\` 附件 ref 有效。
4. 不要写 image1、图1、audio1、音频1 这类位置 token。编译器稍后会渲染它们。
5. 编译器仅绑定明确的 ref，不根据正文中的名称、状态词或“旁白”等词猜测素材。@char 和 @var 只会绑定该状态的状态主图；需要特定角度或特写细节时，按图片说明选择清单内对应的 @img。需要特定声音时引用 @voice；仅在台词或否定描述中提及的资产不必绑定。`
    : `## Reference grammar
Use exactly this reference grammar when you need to bind project assets or uploads:

\`${ReferenceTokenRegex.source}\`

Valid reference families:
- \`@img_<id>\`: a bound story-asset image.
- \`@voice_<id>\`: a character voice reference.
- \`@upload_<n>\`: the nth attachment uploaded with the current message.
- \`@char_<slug>\`, \`@scene_<slug>\`, \`@prop_<slug>\`: a story asset; the manifest's asset keys already carry the type prefix (such as \`char_1\`), so a ref is @ followed by the key (\`@char_1\`), without the prefix twice; the compiler will pick imagery when needed.
- \`@var_<asset-slug>-<state>\`: a specific state of a story asset; the compiler will select imagery from that state.

Rules:
1. Mention people, places, and props by their display names in prose, then attach the stable ref once at the first visual occurrence.
2. Dialogue lines must name the speaker. If a listed speaker has a voice ref, attach it once in that line.
3. Never invent ref keys. Only keys present in the available-assets manifest or explicit \`upload_<n>\` attachment refs are valid.
4. Do not write positional tokens such as image1, 图1, audio1, or 音频1. The compiler renders those later.
5. The compiler binds explicit refs only; it does not infer media from names, state words or dialogue labels in prose. @char and @var bind only the state's primary image; when a specific angle or close-up detail is needed, choose the listed @img by its image description. Reference @voice for a specific voice. Mentioning an asset in dialogue or a negative instruction alone does not require binding it.`

export const referenceGrammarPrompt = referenceGrammarPromptForLocale('en')

/**
 * A key that already carries its type prefix, written with the prefix once more (`@char_char_1` for
 * the asset `char_1`, `@var_var_lin-base` for the state `var_lin-base`): the meaning is clear, so it
 * is read as the key it names. `written` keeps the spelling, and the range covers all of it.
 */
const doubledPrefix = /^_([a-z0-9][a-z0-9-]*)/

export const extractReferences = (text: string): ExtractedReference[] => {
  const references: ExtractedReference[] = []
  for (const match of text.matchAll(ReferenceTokenRegex)) {
    const written = match[0]
    const prefix = match[1]
    const start = match.index
    if (prefix === undefined || start === undefined) {
      continue
    }
    const slug = written.slice(prefix.length + 2)
    const rest = slug in prefixToKind ? doubledPrefix.exec(text.slice(start + written.length)) : null
    if (rest) {
      const token = `@${slug}_${rest[1]}`
      references.push({
        token,
        refKey: token.slice(1),
        kind: prefixToKind[slug as keyof typeof prefixToKind],
        start,
        end: start + written.length + rest[0].length,
        written: written + rest[0],
      })
      continue
    }
    references.push({
      token: written,
      refKey: written.slice(1),
      kind: prefixToKind[prefix as keyof typeof prefixToKind],
      start,
      end: start + written.length,
    })
  }
  return references
}

export type ExtractedReference = z.infer<typeof ExtractedReferenceSchema>
export type ReferenceKind = z.infer<typeof ReferenceKindSchema>
export type ReferenceToken = z.infer<typeof ReferenceTokenSchema>
