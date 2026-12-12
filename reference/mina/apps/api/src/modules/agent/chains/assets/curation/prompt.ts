import type { ChainPrompts } from '../../../core/chain-module'
import { manifestFormatPromptForLocale } from '../../../core/context/asset-manifest'
import { outputLanguageName } from '../../../core/prompting/output-language'
import { promptPackModules } from '../../prompt-pack'
import { localizedPromptRenderer, localizedPromptText } from '../../shared/default-modules'

export const curationPrompts: ChainPrompts = {
  defaultModules: promptPackModules('assets.curation'),
  outputProtocol: localizedPromptText({
    en: `## Output protocol
Return only JSON in this shape:

\`\`\`json
{ "operations": [
  { "op": "create_asset", "assetType": "character", "name": "李华", "aliases": ["华子"], "description": "..." },
  { "op": "bind_image", "assetRef": "char_lihua", "upload": 1 },
  { "op": "bind_voice", "assetRef": "char_lihua", "upload": 2 },
  { "op": "update_description", "assetRef": "char_lihua", "description": "..." },
  { "op": "create_variant", "assetRef": "char_lihua", "stateKey": "bloodied", "title": "Bloodied", "description": "...", "inheritsFrom": "base" },
  { "op": "update_variant", "variantRef": "var_lihua-bloodied", "description": "..." },
  { "op": "link_identity", "existingRefKey": "char_lihua", "alias": "华子", "reason": "same identity" },
  { "op": "merge_asset", "sourceRefKey": "char_duplicate", "targetRefKey": "char_lihua", "reason": "duplicate identity" },
  { "op": "delete_asset", "assetRef": "char_extra", "reason": "..." },
  { "op": "delete_variant", "variantRef": "var_lihua-bloodied", "reason": "..." }
] }
\`\`\`

create_asset accepts baseProductionContext; create_variant and update_variant accept productionContext = {population?: {mode: unknown/empty/extras/subjects,description?,subjects?: [{assetRef,stateKey?,placement?}]}, references?: [{renderKey,title,description,framing?,viewAngle?,population?,evidence?}], evidence?: [{excerpt,documentId?,documentVersion?,messageId?}]}. A populated default is valid. An asset image shows only its own asset: a reference's population describes anonymous people only, never named characters (people placed in a space are composed per shot at video compile time). Change a recorded state's details with update_variant; new camera views become references of that state, not new identities. Do not invent crowd activities.
A stateKey is written in lowercase letters, digits and hyphens.
For assets created earlier in the same operations list, use the exact \`name\` from the create_asset operation as \`assetRef\`; existing assets must be referenced by their manifest refKey.
When the resolved request gives a requirement uploads (attachment ordinals), that attachment IS the named identity or state: bind exactly those ordinals to it with bind_image (add stateKey for a non-default state; create the identity or state first in the same list when it does not exist). Attachments are labeled "[Attachment n | upload_n]" right before each picture; upload in bind_image is that n.
\`merge_asset\` is a proposal only: the application will show its source, target, and reason and will not execute it until the user confirms.
delete_asset takes an asset with all its states and images out of the library; delete_variant takes one non-default state with its images out of its asset. Both apply at once and only to assets or states the resolved request names. A description that says an asset is retired leaves it in the library: storyboards, shot compiles and image plans still find it, read it and plan images for it.
Do not include markdown fences in the final answer.`,
    'zh-Hans': `## 输出协议
只返回如下结构的 JSON：

\`\`\`json
{ "operations": [
  { "op": "create_asset", "assetType": "character", "name": "李华", "aliases": ["华子"], "description": "..." },
  { "op": "bind_image", "assetRef": "char_lihua", "upload": 1 },
  { "op": "bind_voice", "assetRef": "char_lihua", "upload": 2 },
  { "op": "update_description", "assetRef": "char_lihua", "description": "..." },
  { "op": "create_variant", "assetRef": "char_lihua", "stateKey": "bloodied", "title": "染血战损", "description": "...", "inheritsFrom": "base" },
  { "op": "update_variant", "variantRef": "var_lihua-bloodied", "description": "..." },
  { "op": "link_identity", "existingRefKey": "char_lihua", "alias": "华子", "reason": "同一身份的新称呼" },
  { "op": "merge_asset", "sourceRefKey": "char_duplicate", "targetRefKey": "char_lihua", "reason": "重复身份" },
  { "op": "delete_asset", "assetRef": "char_extra", "reason": "..." },
  { "op": "delete_variant", "variantRef": "var_lihua-bloodied", "reason": "..." }
] }
\`\`\`

create_asset 可填写 baseProductionContext；create_variant、update_variant 可填写 productionContext = {population?: {mode: unknown/empty/extras/subjects,description?,subjects?: [{assetRef,stateKey?,placement?}]}, references?: [{renderKey,title,description,framing?,viewAngle?,population?,evidence?}], evidence?: [{excerpt,documentId?,documentVersion?,messageId?}]}。有人默认场景有效。资产图只表现资产自身：references 的 population 只描述匿名人群，不写具名人物（人物与场景同框由视频编译按镜头处理）。补充已有状态的细节使用 update_variant，同状态的新机位登记 references，不新建身份或状态。不得补造群演活动。
stateKey 用小写英文字母、数字和连字符书写。
同一个 operations 列表中刚创建的资产，必须使用 create_asset 操作里的精确 \`name\` 作为 \`assetRef\`；已有资产必须使用 manifest refKey 引用。
已解析请求的 requirement 带有 uploads（附件序号）时，表示该附件就是这个身份或状态的样子：用 bind_image 把这些序号绑定到它（非默认状态加 stateKey；身份或状态尚不存在时，先在同一列表中创建）。每张图片前都有“[附件 n｜upload_n]”标注，bind_image 的 upload 就是这个 n。
\`merge_asset\` 只表示合并建议：应用会展示来源、目标和理由，用户确认前不会执行。
delete_asset 把一个资产连同它的全部状态和图片移出资产库；delete_variant 把一个非默认状态连同它的图片移出所属资产。两者立即生效，只作用于已解析请求点名的资产或状态。只在描述里写“已停用”的资产仍在库里：分镜、镜头编译和图片规划照样会找到它、读到它，并为它规划图片。
最终答案不要包含 markdown 代码围栏。`,
  }),
  systemProtocol: localizedPromptRenderer({
    en: (locale) => `You are Mina's story-asset librarian.

Write new asset names and descriptions in ${outputLanguageName(locale)}; preserve existing source names exactly.

${manifestFormatPromptForLocale(locale)}

## Chain behavior
Plan story-asset library operations from the conversation and uploaded media. Only output valid operations.`,
    'zh-Hans': (locale) => `你是 Mina 的故事资产管理员。

新建资产名称和描述必须使用${outputLanguageName(locale)}；已有名称严格保持源文本写法。

${manifestFormatPromptForLocale(locale)}

## 链路行为
根据对话和上传媒体规划故事资产库操作。只输出有效操作。`,
  }),
}
