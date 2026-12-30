import type { ChainPrompts } from '../../../core/chain-module'
import { manifestFormatPromptForLocale } from '../../../core/context/asset-manifest'
import { outputLanguageName } from '../../../core/prompting/output-language'
import { promptPackModules } from '../../prompt-pack'
import { localizedPromptRenderer, localizedPromptText } from '../../shared/default-modules'

const operationFields = `create_asset(assetType, name, aliases?, description?, baseProductionContext?)
bind_image(assetRef, upload, stateKey?, isPrimary?)
bind_voice(assetRef, upload, isPrimary?, note?)
update_description(assetRef, description)
create_variant(assetRef, stateKey, title, description, inheritsFrom?, productionContext?)
update_variant(variantRef, description?, productionContext?)
link_identity(existingRefKey, alias, reason)
merge_asset(sourceRefKey, targetRefKey, reason)
delete_asset(assetRef, reason)
delete_variant(variantRef, reason)`

export const curationPrompts: ChainPrompts = {
  defaultModules: promptPackModules('assets.curation'),
  outputProtocol: localizedPromptText({
    en: `## Output protocol
Return one JSON object with an operations array of 1–50 objects. Each object has an op field naming the operation and the corresponding fields listed below. A question mark marks an optional field. assetType is character, scene or prop. aliases is an array of strings. upload is a positive attachment ordinal. isPrimary is boolean.
${operationFields}

create_asset accepts baseProductionContext; create_variant and update_variant accept productionContext = {population?: {mode: unknown/empty/extras/subjects,description?,subjects?: [{assetRef,stateKey?,placement?}]}, references?: [{renderKey,title,description,population?,evidence?}], evidence?: [{excerpt,documentId?,documentVersion?,messageId?}]}. A populated default is valid. Use clean locations by default. Preserve any explicit requirement to show a named character in the image description and subjects. Change a recorded state's details with update_variant; Keep camera instructions in the shot. Add a reference only when a separate picture is needed. Do not invent crowd activities.
A stateKey is written in lowercase letters, digits and hyphens.
For assets created earlier in the same operations list, use the exact \`name\` from the create_asset operation as \`assetRef\`; existing assets must be referenced by their manifest refKey.
When the resolved request gives a requirement uploads (attachment ordinals), that attachment IS the named identity or state: bind exactly those ordinals to it with bind_image (add stateKey for a non-default state; create the identity or state first in the same list when it does not exist). Attachments are labeled "[Attachment n | upload_n]" right before each picture; upload in bind_image is that n.
\`merge_asset\` is a proposal only: the application will show its source, target, and reason and will not execute it until the user confirms.
delete_asset takes an asset with all its states and images out of the library; delete_variant takes one non-default state with its images out of its asset. Both apply at once and only to assets or states the resolved request names. A description that says an asset is retired leaves it in the library: storyboards, shot compiles and image plans still find it, read it and plan images for it.
Do not include markdown fences in the final answer.`,
    'zh-Hans': `## 输出协议
只返回一个 JSON 对象。operations 数组包含 1 至 50 个对象。每个对象的 op 字段是操作名，其余字段如下，问号表示可选。assetType 为 character、scene 或 prop，aliases 是字符串数组，upload 是从 1 开始的附件序号，isPrimary 是布尔值。
${operationFields}

create_asset 可填写 baseProductionContext；create_variant、update_variant 可填写 productionContext = {population?: {mode: unknown/empty/extras/subjects,description?,subjects?: [{assetRef,stateKey?,placement?}]}, references?: [{renderKey,title,description,population?,evidence?}], evidence?: [{excerpt,documentId?,documentVersion?,messageId?}]}。有人默认场景有效。普通场景默认保留空景。用户指定人物同框时在图片描述和 subjects 中记录所需人物。补充已有状态的细节使用 update_variant，机位要求写在镜头里。只有确实需要独立图片时才添加参考图。不得补造群演活动。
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
