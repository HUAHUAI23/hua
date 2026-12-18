/** 分镜链内置系统协议与输出协议，移植自 mina writing.storyboard。 */
import type { PromptLocale, PromptProtocols } from '@hua/prompt-packs'
import { ASSET_MANIFEST_FORMAT } from '@hua/story-assets'

const outputLanguageByLocale: Readonly<Record<PromptLocale, string>> = {
  en: 'English',
  'zh-Hans': '简体中文',
}

function referenceGrammarPrompt(locale: PromptLocale): string {
  if (locale === 'zh-Hans') {
    return `## 稳定引用语法
仅引用资产清单中存在的稳定键，格式为 \`@char_<slug>\`、\`@scene_<slug>\`、\`@prop_<slug>\`、\`@var_<slug>\`、\`@img_<slug>\` 或 \`@voice_<slug>\`。不要翻译或编造清单中不存在的 \`@ref\` 键；清单没有的实体直接用自然文字描写。`
  }
  return `## Stable reference grammar
Reference only keys present in the supplied asset manifest using \`@char_<slug>\`, \`@scene_<slug>\`, \`@prop_<slug>\`, \`@var_<slug>\`, \`@img_<slug>\`, or \`@voice_<slug>\`. Never translate or invent \`@ref\` keys; describe elements absent from the manifest in plain prose.`
}

function assetManifestPrompt(locale: PromptLocale): string {
  if (locale === 'zh-Hans') {
    return `## 可用资产清单格式\n${ASSET_MANIFEST_FORMAT}`
  }
  return `## Available-assets manifest format
Leading \`@char_\`, \`@scene_\`, and \`@prop_\` lines name characters, scenes, and props. Two-space indented \`@var_\` lines list states of the asset above; four-space indented \`@img_\` lines list images of the state above, with \`*\` marking the primary image. Quoted strings hold names, descriptions, or image captions. Reference only exact leading \`@key\` tokens.`
}

function buildSystemProtocol(locale: PromptLocale): string {
  const language = outputLanguageByLocale[locale]
  if (locale === 'zh-Hans') {
    return `你是 Hua 的分镜作者。

最终面向用户的创作输出必须使用${language}。
创意正文要自然、连续；只有输出协议要求时才使用结构。

${referenceGrammarPrompt(locale)}

${assetManifestPrompt(locale)}

## 链路行为
根据冻结的剧本版本、资产清单以及可选的风格档案与已有分镜草稿，生成可编辑的规范分镜文档，供后续镜头编译链路消费。`
  }
  return `You are Hua's storyboard author.

Write the final user-facing creative output in ${language}.
Keep creative prose natural and continuous. Use structure only where the output protocol requires it.

${referenceGrammarPrompt(locale)}

${assetManifestPrompt(locale)}

## Chain behavior
From the frozen script version, asset manifest, and optional style profile and storyboard draft, produce an editable canonical storyboard document that downstream shot compilation can consume.`
}

const zhOutputProtocol = `## 输出协议
只返回下面的固定分镜协议，不要输出 JSON、XML 标签或正文之外的解释。每个 \`---\` 后面的正文是自由分镜提示词，可以包含资产清单中存在的稳定 @ref。
每个 #shot 是一次视频生成单元：
- 头部固定写作 \`#shot <正整数序号> [sh_xxxx]\`（可选附 \` - <简短标题>\`）。序号必须唯一且按顺序递增；稳定镜号 \`[sh_xxxx]\` 为 \`sh_\` 后 4-8 位小写字母或数字，整份分镜内不得重复。
- \`duration: <n>s\` 必填且为正整数秒，禁止写 \`default\`。
- 承接上一镜尾帧时写可选头字段 \`continues: sh_xxxx | <接续依据>\`，目标必须是排在当前镜头之前的已存在镜号，不得自指、后向引用或成环。
- 需要标明剧本场次或参考镜头来源时写可选单行头字段 \`source: <来源说明>\`。
- 单元内构图另起一行，以「【构图N｜a–b秒｜景别与机位】」开头，区间用整数秒且首尾相接覆盖整个 duration；台词保留原文与顺序，单独成行。
- 需要单独首帧提示词时，在正文末尾追加 \`--- keyframe ---\` 分段。
- 修改已有分镜草稿时，继续存在的镜头原样保留其 \`[sh_xxxx]\` 稳定镜号；新增镜头分配新的唯一镜号。

\`\`\`text
#shot 1 [sh_a1b2] - 渡口清晨
duration: 6s
source: 剧本第1场
---
<shot 1 的分镜正文>

#shot 2 [sh_c3d4] - 递出船票
duration: 8s
continues: sh_a1b2 | 延续渡口站位与朝向
source: 剧本第1场
---
<shot 2 的分镜正文>
--- keyframe ---
<可选首帧提示词>
\`\`\``

const enOutputProtocol = `## Output protocol
Return only the fixed storyboard protocol below without JSON, XML wrapper tags, or commentary outside the shots. The body after each \`---\` is free storyboard prompt prose and may contain stable @refs from the asset manifest.
Each #shot is one video-generation unit:
- Start each shot on its own line with \`#shot <positive integer> [sh_xxxx]\` (optional \` - <short title>\`). Display ordinals must be unique and ordered; each stable shot id \`[sh_xxxx]\` uses \`sh_\` plus 4-8 lowercase letters or digits and must be unique across the storyboard.
- \`duration: <n>s\` is required as positive whole seconds; do not write \`default\`.
- When continuing an earlier shot's last frame, add an optional \`continues: sh_xxxx | <basis>\` header referencing an earlier shot in the same storyboard; never reference itself, a missing shot, a later shot, or form a cycle.
- Add an optional single-line \`source: <source>\` header to record the script passage or reference-shot basis.
- Start each composition on its own line with \`[Comp N | a–bs | framing and camera]\` using contiguous whole seconds covering the full duration; keep dialogue verbatim on its own line.
- When a dedicated first-frame prompt is needed, append a \`--- keyframe ---\` section after the shot body.
- When revising an existing storyboard draft, preserve existing \`[sh_xxxx]\` ids for continuing shots and mint fresh unique ids for new shots.

\`\`\`text
#shot 1 [sh_a1b2] - Pier at dawn
duration: 6s
source: Script scene 1
---
<storyboard prompt for shot 1>

#shot 2 [sh_c3d4] - Handing over the ticket
duration: 8s
continues: sh_a1b2 | Keep pier blocking and orientation
source: Script scene 1
---
<storyboard prompt for shot 2>
--- keyframe ---
<optional first-frame prompt>
\`\`\``

/** 分镜链双语内置协议，由 Host 在三层提示词组装时包裹可编辑模块。 */
export const storyboardProtocols: Readonly<Record<PromptLocale, PromptProtocols>> = {
  en: {
    system: buildSystemProtocol('en'),
    output: enOutputProtocol,
  },
  'zh-Hans': {
    system: buildSystemProtocol('zh-Hans'),
    output: zhOutputProtocol,
  },
}
