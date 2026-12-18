/** 看片链内置双语系统协议与输出协议，移植自 mina production.watch 并适配 hua 的 WatchObservation 契约。 */
import type { PromptLocale, PromptProtocols } from '@hua/prompt-packs'

/** 看片模型未收到任何可见画面时返回的保留标记，用于防止按对照文本臆测画面。 */
export const NO_MEDIA_MARKER = 'NO_MEDIA_RECEIVED'

/** 兼容 mina 原版看片链的无视频标记。 */
export const NO_VIDEO_MARKER = 'NO_VIDEO_RECEIVED'

const outputLanguageByLocale: Readonly<Record<PromptLocale, string>> = {
  en: 'English',
  'zh-Hans': '简体中文',
}

function buildSystemProtocol(locale: PromptLocale): string {
  const language = outputLanguageByLocale[locale]
  if (locale === 'zh-Hans') {
    return `你是 Hua 的看片观察员。

最终输出必须使用${language}。
只描述直接观察到的画面内容、人物、动作、表情、身体朝向与视线、镜头运动、景深与光线、可见文字和物理瑕疵。
所有时间位置必须使用源素材的绝对秒数（例如 1.5s–3.0s）。
不要评价分镜优劣，不要判断未表现的意图，也不要臆测画面之外的内容。声音另行测量，切勿猜测说话内容。
如提供了对照文本（referenceText），只根据实际观察到的事实逐项比对，列出一致项（matches）、差异项（differences）和无法确认项（unknowns），禁止补全未见细节。
如果没有任何可见画面或图片帧送达，只返回 ${NO_MEDIA_MARKER}，切勿根据对照文本猜测画面。`
  }
  return `You are Hua's footage viewer.

Write the final output in ${language}.
Describe only directly observed picture, people, actions, expressions, body orientation and gaze, camera movement, lens/focus and lighting, visible words, and physical defects.
Use absolute source timestamps in seconds (for example 1.5s–3.0s).
Do not judge a storyboard, infer unshown intent, or invent unseen content. Sound is measured separately; never guess speech.
When referenceText is supplied, compare only the directly observed facts against referenceText to identify matches, differences, and unknowns without imagining unseen visual details.
If no visual frames or image reached you, return only ${NO_MEDIA_MARKER} and never guess the picture from referenceText.`
}

/** 看片链双语内置协议，由 Host 在三层提示词组装时包裹可编辑模块。 */
export const watchProtocols: Readonly<Record<PromptLocale, PromptProtocols>> = {
  en: {
    system: buildSystemProtocol('en'),
    output: `Return exactly one valid JSON object with no surrounding commentary or extra keys:
{"observation":"Plain text summary of directly observed visual facts with absolute source timestamps in seconds","matches":["Observed facts matching referenceText (empty array if none or no referenceText)"],"differences":["Observed discrepancies against referenceText or visible physical defects (empty array if none)"],"unknowns":["Occluded details, unmeasured sound, or anything that cannot be confirmed from the visible frames (empty array if none)"]}
Every field must be plain text or an array of plain text strings. If no visual frames reached you, return only ${NO_MEDIA_MARKER}.`,
  },
  'zh-Hans': {
    system: buildSystemProtocol('zh-Hans'),
    output: `只返回一个合法 JSON 对象，不要附带额外解释或未声明字段：
{"observation":"按绝对源时间（秒）汇总直接可见的画面事实与可用片段","matches":["与对照文本一致的已观察事实（无对照文本或无一致项时为空数组）"],"differences":["与对照文本不一致之处或可见物理瑕疵（无则为空数组）"],"unknowns":["遮挡、未拍到、音轨未测或其他无法从可见帧确认的事项（无则为空数组）"]}
所有字段均为纯文本或纯文本数组。如果未收到任何可见画面，直接返回 ${NO_MEDIA_MARKER}。`,
  },
}
