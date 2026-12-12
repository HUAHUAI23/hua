import { assetImageIsCurrent, assetImageOutdatedReasons, type AssetImageOutdatedReason, type StoryAsset, type StoryAssetSummary } from '@mina/contracts/modules/story-assets'
import { episodeAssetStateIds, type EpisodeAssetUsage } from '@mina/contracts/modules/series/episode-asset'
import type { MinaLocale } from '@mina/i18n'

import type { CompileUploadReference } from '../../compiler/compiler-types'

export interface AssetManifest {
  assets: StoryAsset[]
  text: string
}

/**
 * The model-facing documentation of the manifest format. It lives in
 * the same file as {@link buildAssetManifest} on purpose: the text that
 * tells the model how to READ the manifest and the code that WRITES it
 * must change together. Chains whose context includes the manifest
 * include this in their own system protocols.
 */
export const manifestFormatPromptForLocale = (locale: MinaLocale): string =>
  locale === 'zh-Hans'
    ? `## 可用资产清单格式
当请求存在项目资产时，提示词会包含如下清单：

\`\`\`text
## 可用资产
character char_lihua (李华) 别名: 华子, 小李: 清瘦，右眉尾小痣
  [school] 高中时期 (默认) @var_lihua-school [本集使用: sh_a1b2, sh_c3d4]: 十七岁，蓝白校服，短发
    - img_a1b2 (状态主图) identity_anchor / turnaround_with_face: 角色设定图：正面、侧面、背面全身三视图与脸部特写
    - img_9f3c side_view / 全身 / 侧面: 右侧全身，背书包
    - img_4e5f [待确认: 描述] back_view / 全身 / 背面: 背面全身，背书包
  [work] 工作时期 @var_lihua-work: 二十八岁，深色西装
    - img_7c8d (状态主图) identity_anchor: 正面全身
  voice: voice_c3d4 (primary)
prop prop_form (志愿表): 泛黄纸质表格
  [base] 默认 (默认) @var_form-base
    - img_b8e1 (状态主图) object_anchor: 特写：志愿表右下角签名与折痕
\`\`\`

- 资产行是跨状态共享的身份；状态行是该身份在某个时期或情况下的外观；以「-」开头的每一行是一张图，冒号后是图片说明。
- \`[本集使用]\` 标出本集实际使用的状态，冒号后列出已登记的镜头或场次；没有标记的状态来自其他集或暂未使用。
- \`(状态主图)\` 是引用 @char 或 @var 时默认绑定的图，不是唯一可用的图。同一状态下的其他图片可能是不同角度、特写细节或候选图，以图片说明为准。资产图只表现资产自身，场景图里没有具名人物。
- \`[待确认: …]\` 表示这张图生成之后，冒号后列出的几项（风格、描述、人物/人群设定、视角）改过，图里与改动有关的部分可能已不符合当前设定。它仍是该状态的图：状态没有当前的图时，@var 绑定的就是它。
- \`[无图]\` 表示该状态还没有参考图：引用它不会带来图片，这一镜靠正文的文字表现它。
- 资产行后的 \`[本镜提到]\` 表示本镜文字写到了它，\`[上一镜]\` 表示上一镜用过而本镜文字没有写到。没有标记的是本集其他资产：本镜文字没写资产名、但按描述指的就是它时，可以引用它。
- 图片说明是文本资料，不代表已检查图像像素。
展示名称保持资产库使用的语言。不要翻译名称或 ref key。`
    : `## Available-assets manifest format
When the request has project assets, the prompt will include a manifest in this shape:

\`\`\`text
## Available assets
character char_lihua (李华) aliases: 华子, 小李: lean build, small mole at the right brow
  [school] High school (default) @var_lihua-school [used in this episode: sh_a1b2, sh_c3d4]: 17 years old, blue-and-white school uniform, short hair
    - img_a1b2 (state primary) identity_anchor / turnaround_with_face: character sheet: front, side and back full-body views with a face close-up
    - img_9f3c side_view / full-body / side: right-side full body, carrying a backpack
    - img_4e5f [needs review: description] back_view / full-body / back: back full body, carrying a backpack
  [work] Working years @var_lihua-work: 28 years old, dark suit
    - img_7c8d (state primary) identity_anchor: front full body
  voice: voice_c3d4 (primary)
prop prop_form (志愿表): yellowed paper form
  [base] Default (default) @var_form-base
    - img_b8e1 (state primary) object_anchor: close-up: signature and crease at the form's lower-right corner
\`\`\`

- The asset line is the identity shared by all states; a state line is how that identity looks in one period or situation; each line starting with "-" is one image, followed by its image description.
- \`[used in this episode]\` marks the states this episode actually uses, followed by any registered shots or segments. Unmarked states come from other episodes or are currently unused.
- \`(state primary)\` is the image @char or @var binds by default, not the state's only usable image. Other images of the same state may be other angles, close-up details or candidates — the image description says which. An asset image shows only its own asset; scene images contain no named characters.
- \`[needs review: …]\` means what follows the colon (style, description, population, view) changed after the image was produced, so the parts of it those changes touch may no longer match. It is still the state's image: when the state has no current image, @var binds this one.
- \`[no image]\` means the state has no reference image yet: referencing it brings no picture, and the shot carries it in words.
- \`[named in this shot]\` after an asset line means the shot's text names it; \`[previous shot]\` means the shot before used it and this shot's text does not name it. Unmarked assets are the episode's others: when the shot's text describes one of them without using its name, it may be referenced.
- Image descriptions are text metadata, not evidence of pixel inspection.
Display names remain in the language used by the asset library. Do not translate names or ref keys.`

export const manifestFormatPrompt = manifestFormatPromptForLocale('en')

/** Episode facts and the current style that decide which states and images are live for this run. */
export interface AssetManifestOptions {
  /** Keyed by every asset linked to the episode; an empty list means it uses its default state. */
  episodeUsagesByAssetId?: ReadonlyMap<string, readonly EpisodeAssetUsage[]> | undefined
  styleRevision?: string | undefined
  /** Per shot, by asset ref: the shot's text names it, or the shot before used it. */
  shotEvidence?: ReadonlyMap<string, 'named' | 'previous'> | undefined
}

type ManifestImage = StoryAsset['images'][number]
type ManifestVariant = StoryAsset['variants'][number]

/** An image made before its state, view or style last changed must not look as current as one made after. */
export const assetImageNeedsReview = (asset: StoryAsset, variant: ManifestVariant, image: ManifestImage, styleRevision?: string): boolean =>
  !assetImageIsCurrent(asset, variant, image, { styleRevision })

const reasonWords: Record<AssetImageOutdatedReason, { zh: string; en: string }> = {
  style: { zh: '风格', en: 'style' }, description: { zh: '描述', en: 'description' },
  population: { zh: '人物/人群设定', en: 'population' }, view: { zh: '视角', en: 'view' },
}

/** `[needs review: style, description]`: what changed after the image was made, never a bare verdict. */
const outdatedMarker = (asset: StoryAsset, variant: ManifestVariant, image: ManifestImage, styleRevision: string | undefined, zh: boolean): string | undefined => {
  if (!assetImageNeedsReview(asset, variant, image, styleRevision)) return undefined
  const reasons = assetImageOutdatedReasons(asset, variant, image, { styleRevision }).map(reason => reasonWords[reason][zh ? 'zh' : 'en'])
  return zh ? `[待确认${reasons.length ? `: ${reasons.join('、')}` : ''}]` : `[needs review${reasons.length ? `: ${reasons.join(', ')}` : ''}]`
}

/**
 * `[本集使用]` marks exactly what the user's usage list shows: the recorded
 * states with their scenes/shots, or the default state when nothing is recorded.
 */
const episodeUsageMarker = (usages: readonly EpisodeAssetUsage[] | undefined, stateIds: readonly string[], variantId: string, zh: boolean): string | undefined => {
  if (!usages || !stateIds.includes(variantId)) return undefined
  const places = [...new Set(usages.filter(usage => usage.variantId === variantId)
    .flatMap(usage => usage.shotId ? [usage.shotId] : usage.segmentKey ? [usage.segmentKey] : []))]
  const label = zh ? '本集使用' : 'used in this episode'
  return places.length ? `[${label}: ${places.slice(0, 12).join(', ')}${places.length > 12 ? ', ...' : ''}]` : `[${label}]`
}

/**
 * An image caption often restates its asset's and state's descriptions word for word (that is how it
 * was written). Those words already stand, whole, on the lines above, so the caption keeps only what
 * it adds; a text shown shortened above is never taken out here.
 */
const withoutRestated = (caption: string | undefined, shownAbove: readonly (string | undefined)[]): string | undefined => {
  let text = caption?.replace(/\s+/g, ' ').trim()
  if (!text) return undefined
  for (const above of shownAbove) {
    const words = above?.replace(/\s+/g, ' ').trim()
    if (words && words.length >= 12) text = text.split(words).join(' ')
  }
  return text.replace(/\s+/g, ' ').trim() || undefined
}

/** Whether a description appears whole on its line (catalog lines shorten long ones). */
const shownWhole = (description: string | undefined, limit: number | undefined): string | undefined => {
  const words = description?.replace(/\s+/g, ' ').trim()
  return words && (limit === undefined || words.length <= limit) ? words : undefined
}

const imageLine = (asset: StoryAsset, variant: ManifestVariant | undefined, image: ManifestImage, options: AssetManifestOptions,
  zh: boolean, descriptionLimit: number | undefined): string => {
  const profile = image.profile
  const population = profile?.population && profile.population.mode !== 'unknown' ? `population=${JSON.stringify(profile.population)}` : undefined
  const meta = [profile?.renderKey, profile?.framing, profile?.viewAngle, profile?.faceVisibility, population, ...(profile?.tags ?? [])]
    .filter((part, index, parts): part is string => Boolean(part) && parts.indexOf(part) === index)
  const markers = [
    image.isPrimary ? (zh ? '(状态主图)' : '(state primary)') : undefined,
    variant ? outdatedMarker(asset, variant, image, options.styleRevision, zh) : undefined,
  ].filter(Boolean)
  const own = withoutRestated(profile?.description, [
    shownWhole(asset.description, descriptionLimit === undefined ? undefined : CATALOG_IDENTITY_LIMIT),
    shownWhole(variant?.description, descriptionLimit === undefined ? undefined : CATALOG_STATE_LIMIT),
  ])
  const description = descriptionLimit === undefined ? own : compact(own, descriptionLimit)
  return `${[image.refKey, ...markers, meta.join(' / ')].filter(Boolean).join(' ')}${description ? `: ${description}` : ''}`
}

const renderAssets = (assets: StoryAsset[], locale: MinaLocale, options: AssetManifestOptions, detail: 'full' | 'catalog'): string[] => {
  const zh = locale === 'zh-Hans'
  const catalog = detail === 'catalog'
  const lines: string[] = []
  for (const asset of assets) {
    const aliases = asset.aliases.length > 0 ? ` ${zh ? '别名' : 'aliases'}: ${asset.aliases.join(', ')}` : ''
    const identity = catalog ? compact(asset.description, CATALOG_IDENTITY_LIMIT) : asset.description
    const evidence = options.shotEvidence?.get(asset.refKey)
    const evidenceMarker = evidence === 'named' ? (zh ? ' [本镜提到]' : ' [named in this shot]')
      : evidence === 'previous' ? (zh ? ' [上一镜]' : ' [previous shot]') : ''
    lines.push(`${asset.assetType} ${asset.refKey} (${asset.name})${evidenceMarker}${aliases}${identity ? `: ${identity}` : ''}`)
    const usages = options.episodeUsagesByAssetId?.get(asset.id)
    const stateIds = usages ? episodeAssetStateIds(asset, usages) : []
    for (const variant of [...asset.variants].sort((left, right) => left.sortOrder - right.sortOrder)) {
      const marker = episodeUsageMarker(usages, stateIds, variant.id, zh)
      const description = catalog ? compact(variant.description, CATALOG_STATE_LIMIT) : variant.description
      const provenance = variant.originEpisodeId ? ` (${variant.originEpisodeId})` : ''
      const imageless = !asset.images.some(image => image.variantId === variant.id) ? (zh ? ' [无图]' : ' [no image]') : ''
      lines.push(`  [${variant.stateKey}] ${variant.title}${variant.isDefault ? (zh ? ' (默认)' : ' (default)') : ''} @${variant.refKey}${provenance}${marker ? ` ${marker}` : ''}${imageless}${description ? `: ${description}` : ''}`)
      if (!catalog && variant.productionContext) lines.push(`    production requirements: ${JSON.stringify({ population: variant.productionContext.population, references: variant.productionContext.references, evidence: variant.productionContext.evidence?.map(({ documentId, documentVersion, messageId }) => ({ documentId, documentVersion, messageId })) })}`)
      for (const image of asset.images.filter(image => image.variantId === variant.id)) {
        lines.push(`    - ${imageLine(asset, variant, image, options, zh, catalog ? CATALOG_IMAGE_LIMIT : undefined)}`)
      }
    }
    if (asset.variants.length === 0) {
      for (const image of asset.images) lines.push(`  - ${imageLine(asset, undefined, image, options, zh, catalog ? CATALOG_IMAGE_LIMIT : undefined)}`)
    }
    if (asset.voices.length > 0) {
      lines.push(`  voice: ${asset.voices.map((voice) => `${voice.refKey}${voice.isPrimary ? ' (primary)' : ''}`).join(' | ')}`)
    }
  }
  return lines
}

export const buildAssetManifest = (assets: StoryAsset[], locale: MinaLocale = 'en', options: AssetManifestOptions = {}): AssetManifest => ({
  assets,
  text: [locale === 'zh-Hans' ? '## 可用资产' : '## Available assets', ...renderAssets(assets, locale, options, 'full')].join('\n'),
})

const CATALOG_IDENTITY_LIMIT = 160
const CATALOG_STATE_LIMIT = 160
const CATALOG_IMAGE_LIMIT = 160

/**
 * The storyboard author's reading: the manifest without production
 * requirements, with descriptions shortened. Enough to choose the state
 * and the specific image (angle, close-up, detail) a shot should use.
 */
export const assetCatalogFormatPromptForLocale = (locale: MinaLocale): string =>
  locale === 'zh-Hans'
    ? `## 可用资产目录格式
当项目存在资产时，提示词会包含如下目录（描述已截短）：

\`\`\`text
## 可用资产目录
character char_lihua (李华): 清瘦，右眉尾小痣
  [school] 高中时期 (默认) @var_lihua-school [本集使用: 场次1]: 十七岁，蓝白校服
    - img_a1b2 (状态主图) identity_anchor: 角色设定图：三视图与脸部特写
    - img_4e5f back_view: 背面全身，背书包
scene scene_classroom (教室): 三排课桌，黑板在前
  [full] 上课中 (默认) @var_classroom-full [本集使用]: 学生坐满
    - img_77ab (状态主图) space_anchor: 后排望向黑板的全景
\`\`\`

- 资产行是共享身份，状态行是该身份在某时期或情况下的外观，以「-」开头的是该状态下的一张图，冒号后是图片说明。
- \`[本集使用]\` 是本集实际使用的状态；\`(状态主图)\` 是默认图；\`[待确认: …]\` 的图在冒号后所列各项改动前生成，仍是该状态的图；\`[无图]\` 的状态还没有参考图，引用照常写。
- 图片说明是文本资料，不代表已检查图像像素。只引用目录中存在的 ref，不要翻译名称或 ref key。`
    : `## Available-assets catalog format
When the project has assets, the prompt will include a catalog in this shape (descriptions shortened):

\`\`\`text
## Available assets catalog
character char_lihua (李华): lean build, small mole at the right brow
  [school] High school (default) @var_lihua-school [used in this episode: segment 1]: 17, blue-and-white school uniform
    - img_a1b2 (state primary) identity_anchor: character sheet: three views with a face close-up
    - img_4e5f back_view: back full body, carrying a backpack
scene scene_classroom (教室): three rows of desks, blackboard at the front
  [full] In class (default) @var_classroom-full [used in this episode]: every seat taken
    - img_77ab (state primary) space_anchor: wide view from the back row toward the blackboard
\`\`\`

- The asset line is the shared identity, a state line is that identity's look in one period or situation, and each line starting with "-" is one image of that state followed by its image description.
- \`[used in this episode]\` marks the states this episode uses; \`(state primary)\` is the default image; a \`[needs review: …]\` image was made before the listed changes and is still the state's image; a \`[no image]\` state has no reference image yet, and its ref is written all the same.
- Image descriptions are text metadata, not evidence of pixel inspection. Reference only refs present in the catalog; never translate names or ref keys.`

export const buildAssetCatalog = (assets: StoryAsset[], locale: MinaLocale = 'en', options: AssetManifestOptions = {}): string =>
  [locale === 'zh-Hans' ? '## 可用资产目录' : '## Available assets catalog', ...renderAssets(assets, locale, options, 'catalog')].join('\n')

/**
 * The model-facing documentation of the compact index. It lives with
 * {@link buildAssetIndex} for the same reason the manifest format does:
 * the text that teaches the model to READ the index and the code that
 * WRITES it are two ends of one protocol.
 */
export const assetIndexFormatPromptForLocale = (locale: MinaLocale): string =>
  locale === 'zh-Hans'
    ? `## 可用资产索引格式
当项目存在资产时，提示词会包含如下紧凑索引：

\`\`\`text
## 可用资产索引
character char_lihua 李华
scene scene_livingroom 客厅
prop prop_beanbag 蚕豆袋
\`\`\`

索引只给出类型、ref key 和展示名，不含视觉描述。它的用途是让你知道有哪些稳定 ref 可以引用；需要外观细节时依据正文，不要臆造。`
    : `## Available-assets index format
When the project has assets, the prompt will include a compact index in this shape:

\`\`\`text
## Available assets index
character char_lihua 李华
scene scene_livingroom 客厅
prop prop_beanbag 蚕豆袋
\`\`\`

The index carries type, ref key, and display name only — no visual descriptions. Its purpose is to tell you which stable refs exist; rely on the source text for appearance detail and never invent it.`

export const assetIndexFormatPrompt = assetIndexFormatPromptForLocale('en')

export const assetIdentityIndexFormatPromptForLocale = (locale: MinaLocale): string =>
  locale === 'zh-Hans'
    ? `## 可用资产身份卡片格式
抽取链路会收到如下身份卡片；名称、别名、身份描述和状态共同决定文本提及是否属于已有资产：

\`\`\`text
## 可用资产身份卡片
character char_1 (容黛) | 别名: 皇后, 娘娘 | 身份: 清瘦成年女性，凤眼，左眉尾小痣
  - base 默认造型 (默认) @var_1-base [已出图] [本集使用: 1-1, 1-3]: 层叠广袖宫装，发髻高挽配细簪
  - hospital-gown 现代病号服 @var_1-hospital [未出图] [他集建立]: 脱去宫装，换浅色现代病号服
\`\`\`

每个状态一行，写明 stateKey、标题、稳定 ref，以及三类事实：
- \`[已出图]\` / \`[未出图]\`：该状态是否已经有成图。
- \`[本集使用]\`：本集使用记录里的状态，冒号后是登记的场次或镜头；本集还没有使用记录时标在默认状态上。一个资产可以有多个状态标记。
- \`[本集建立]\` / \`[他集建立]\`：该状态由哪一集产生。
状态后面的文字是这个状态的实际外观描述，不是剧情说明；判断本集是否需要新状态时以它为准。

新称谓属于已有身份时输出 identityLinks；确实原样沿用某个已有状态时才在 stateChanges 中引用同一个 stateKey。`
    : `## Available-asset identity-card format
The extraction chain receives identity cards in this shape. Names, aliases, identity descriptions, and states jointly decide whether a mention is an existing asset:

\`\`\`text
## Available asset identity cards
character char_1 (容黛) | aliases: 皇后, 娘娘 | identity: slender adult woman, phoenix eyes, mole at left eyebrow
  - base 默认造型 (default) @var_1-base [has image] [used in this episode: 1-1, 1-3]: layered wide-sleeve palace robe, high bun with a slim hairpin
  - hospital-gown 现代病号服 @var_1-hospital [no image] [from another episode]: palace robe replaced by a pale modern hospital gown
\`\`\`

One line per state, carrying its stateKey, title, stable ref, and three facts:
- \`[has image]\` / \`[no image]\`: whether the state has been produced yet.
- \`[used in this episode]\`: a state in this episode's usage records, followed by its registered scenes or shots; with no records yet it marks the default state. One asset can have several such states.
- \`[from this episode]\` / \`[from another episode]\`: which episode established the state.
The text after a state is what that look actually is, not what happens in the plot; judge whether this episode needs a new state against it.

When a new wording names an existing identity, emit identityLinks. Reference an existing stateKey in stateChanges only when this episode genuinely reuses that look unchanged.`

/**
 * Identity text is what an extraction reasons against, so the budget is
 * generous enough to keep the visual facts that decide whether a
 * mention is an existing asset and whether this episode's look differs
 * from a recorded one. A tighter cap used to sever exactly the clothing
 * and era detail the decision needs.
 */
const IDENTITY_DESCRIPTION_LIMIT = 400
const STATE_DESCRIPTION_LIMIT = 200

const compact = (description: string | undefined, limit: number): string | undefined => {
  if (!description) return undefined
  const normalized = description.replace(/\s+/g, ' ').trim()
  if (!normalized) return undefined
  return normalized.length > limit ? `${normalized.slice(0, limit - 3)}...` : normalized
}

const compactIdentityDescription = (description: string | undefined): string =>
  compact(description, IDENTITY_DESCRIPTION_LIMIT) ?? '-'

export interface AssetIdentityIndexEpisodeContext {
  /** Distinguishes a state this episode established from an inherited one. */
  currentEpisodeId?: string | undefined
  /** Usage records of every asset linked to the episode (see `episodeAssetStateIds`). */
  usagesByAssetId?: ReadonlyMap<string, readonly EpisodeAssetUsage[]> | undefined
}

/**
 * The extraction chain's reading of the scope.
 *
 * A state line carries what the state looks like, whether it has been
 * produced, which episode established it, and whether this episode is
 * currently using it. Without those, an extraction can only see that
 * some state named `base` exists, which is how a modern-day episode
 * ends up "reusing" a costume state it has never been shown.
 */
export const buildAssetIdentityIndex = (
  assets: StoryAssetSummary[],
  locale: MinaLocale = 'en',
  episode: AssetIdentityIndexEpisodeContext = {},
): { text: string } => {
  const zh = locale === 'zh-Hans'
  const stateLine = (
    asset: StoryAssetSummary,
    variant: StoryAssetSummary['variantSummaries'][number],
  ): string => {
    const usages = episode.usagesByAssetId?.get(asset.id)
    const markers = [
      `[${variant.hasImage ? (zh ? '已出图' : 'has image') : (zh ? '未出图' : 'no image')}]`,
      episodeUsageMarker(usages, usages ? episodeAssetStateIds({ variants: asset.variantSummaries }, usages) : [], variant.id, zh),
      variant.originEpisodeId
        ? `[${variant.originEpisodeId === episode.currentEpisodeId
          ? (zh ? '本集建立' : 'from this episode')
          : (zh ? '他集建立' : 'from another episode')}]`
        : undefined,
    ].filter(Boolean).join(' ')
    const description = compact(variant.description, STATE_DESCRIPTION_LIMIT)
    return [
      `  - ${variant.stateKey} ${variant.title}${variant.isDefault ? (zh ? ' (默认)' : ' (default)') : ''} @${variant.refKey}`,
      markers ? ` ${markers}` : '',
      description ? `: ${description}` : '',
      variant.productionContext ? ` | ${zh ? '制作要求' : 'Production requirements'}: ${JSON.stringify({ population: variant.productionContext.population, references: variant.productionContext.references, evidence: variant.productionContext.evidence?.map(({ documentId, documentVersion, messageId }) => ({ documentId, documentVersion, messageId })) })}` : '',
    ].join('')
  }
  return {
    text: [
      zh ? '## 可用资产身份卡片' : '## Available asset identity cards',
      ...assets.flatMap((asset) => {
        const aliases = asset.aliases.length > 0 ? asset.aliases.join(', ') : '-'
        return [
          `${asset.assetType} ${asset.refKey} (${asset.name}) | ${zh ? '别名' : 'aliases'}: ${aliases} | ${zh ? '身份' : 'identity'}: ${compactIdentityDescription(asset.description)}`,
          ...asset.variantSummaries.map((variant) => stateLine(asset, variant)),
        ]
      }),
    ].join('\n'),
  }
}

/**
 * The breadth-first rendering: enough for a chain to know which refs
 * exist and whether a mention is already an asset, at roughly a
 * quarter the cost of the full manifest.
 */
export const buildAssetIndex = (
  assets: Pick<StoryAsset, 'assetType' | 'name' | 'refKey'>[],
  locale: MinaLocale = 'en',
): { text: string } => ({
  text: [
    locale === 'zh-Hans' ? '## 可用资产索引' : '## Available assets index',
    ...assets.map((asset) => `${asset.assetType} ${asset.refKey} ${asset.name}`),
  ].join('\n'),
})

/**
 * Model-facing documentation of the current-uploads listing. Lives
 * next to {@link buildUploadsListing}, which writes that listing; for
 * chains that see uploads but no project assets this is the only
 * manifest documentation they need.
 */
export const uploadsFormatPromptForLocale = (locale: MinaLocale): string =>
  locale === 'zh-Hans'
    ? `## 当前上传列表格式
当用户消息包含上传素材时，提示词会包含如下列表：

\`\`\`text
## 当前上传
img_1: image (street photo.jpg)
aud_1: audio
\`\`\`

只能通过稳定 ref key 引用上传素材。`
    : `## Current-uploads listing format
When the user's message carries uploads, the prompt will include a listing in this shape:

\`\`\`text
## Current uploads
img_1: image (street photo.jpg)
aud_1: audio
\`\`\`

Reference uploads only through their stable ref keys.`

export const uploadsFormatPrompt = uploadsFormatPromptForLocale('en')

/** The current-message upload listing, or undefined when there is none. */
export const buildUploadsListing = (
  uploads: CompileUploadReference[],
  locale: MinaLocale = 'en',
): string | undefined =>
  uploads.length > 0
    ? [
        locale === 'zh-Hans' ? '## 当前上传' : '## Current uploads',
        ...uploads.map((upload) => `${upload.refKey}: ${upload.kind}${upload.label ? ` (${upload.label})` : ''}`),
      ].join('\n')
    : undefined
