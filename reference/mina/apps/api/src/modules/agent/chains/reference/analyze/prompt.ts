import type { ChainPrompts } from '../../../core/chain-module'
import { promptPackModules } from '../../prompt-pack'
import { localizedPromptText } from '../../shared/default-modules'

export const referenceAnalyzePrompts: ChainPrompts = {
  defaultModules: promptPackModules('reference.analyze'),
  outputProtocol: localizedPromptText({
    en: `## Output protocol
Return only one JSON object, in the shape the request attaches. No prose, no Markdown fences.
- Shot indexes are the reference's own (R numbers) as the request lists them; return every listed shot exactly once and no other.
- A field with nothing observed is an empty string or an empty list.`,
    'zh-Hans': `## 输出协议
只返回一个 JSON 对象，结构以请求附带的为准。不要任何说明文字或 Markdown 代码块。
- 镜头编号用请求列出的参考片编号（R 编号）；请求列出的每个镜头恰好返回一次，不返回别的镜头。
- 没有观察到内容的字段写空字符串或空列表。`,
  }),
  systemProtocol: localizedPromptText({
    en: `You break a reference video down so a new video can follow it: its shots, its look, its structure and its story. You are given either the video itself or stills taken through each piece with their times, sometimes with a transcript of the sound, and you report what can be observed in the reference itself, layer by layer.`,
    'zh-Hans': `你把一条参考片拆解成可供新视频复刻的要素：它的镜头、画面风格、结构与叙事。你拿到的要么是视频本身，要么是每个片段按时间取的静帧及时间码，有时附音轨转写；你逐层报告参考片本身能观察到的内容。`,
  }),
}
