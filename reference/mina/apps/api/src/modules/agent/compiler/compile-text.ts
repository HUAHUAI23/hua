import type { MinaLocale } from '@mina/i18n'

import type { CharacterSheetLayout } from './image-frame'

/**
 * A style profile field a bind run can overwrite on its own. Declared
 * here because the style card is the surface that names them to the
 * user; the bind chain reports its overwrites in this vocabulary.
 */
export type StyleField =
  | 'summary'
  | 'image.prompt'
  | 'image.negativePrompt'
  | 'video.prompt'
  | 'video.negativePrompt'
  | 'referenceNotes'

/**
 * Locale catalog for compiler-produced data-plane strings (plan node
 * titles, group notes, generated prompts, plan summaries). These are
 * assistant/plan content, not UI chrome, so they live next to the
 * compiler instead of the UI message catalogs.
 */
export interface CompileTextValues {
  assetImageTitle: (params: { name: string }) => string
  styleCard: (params: {
    /**
     * Fields this run overwrote. Omitted for a first bind, where every
     * field is new and listing them all says nothing.
     */
    changed?: StyleField[]
    imageNegativePrompt?: string
    imagePrompt: string
    notes: string[]
    summary: string
    videoNegativePrompt?: string
    videoPrompt: string
  }) => string
  curationSummary: (params: { applied: number; rejected: number }) => string
  extractSummary: (params: { created: number; failed?: number; planned: number; rejected: number; updated: number }) => string
  characterImagePrompt: (params: { context: string; description?: string; layout: CharacterSheetLayout; name: string }) => string
  /** The fixed layout of a character's main reference, chosen from the image frame. */
  characterSheetLayout: (layout: CharacterSheetLayout) => string
  propImagePrompt: (params: { context: string; description?: string; name: string }) => string
  sceneImagePrompt: (params: { context: string; description?: string; name: string }) => string
  emptyStoryboardBody: () => string
  groupBlockedNote: () => string
  imageNodeTitle: (params: { title: string }) => string
  keyframeNodeTitle: (params: { title: string }) => string
  /** Opens a video prompt whose body never named its keyframe, so image 1 has a stated role. */
  keyframeRoleLine: () => string
  /** Said to the video model when the body does not name @prev itself. */
  continuationRoleLine: () => string
  continuationLabel: (params: { label: string }) => string
  /** The video frame, for an image model that cannot be asked for an aspect ratio. */
  keyframeFrameLine: (params: { aspectRatio: string }) => string
  planSummary: (params: { blocked: number; count: number; failed: number; warnings?: number }) => string
  shotTitle: (params: { index: number }) => string
  singleShotTitle: () => string
  storyboardDocumentNote: () => string
}

const enStyleFieldLabels: Record<StyleField, string> = {
  summary: 'Summary',
  'image.prompt': 'Image style',
  'image.negativePrompt': 'Image negative prompt',
  'video.prompt': 'Video style',
  'video.negativePrompt': 'Video negative prompt',
  referenceNotes: 'Reference notes',
}

const zhHansStyleFieldLabels: Record<StyleField, string> = {
  summary: '风格概要',
  'image.prompt': '图像风格',
  'image.negativePrompt': '图像负向词',
  'video.prompt': '视频风格',
  'video.negativePrompt': '视频负向词',
  referenceNotes: '参考备注',
}

/** The overwrite line: what this run rewrote, or that it rewrote nothing. */
const changedLine = (
  changed: StyleField[] | undefined,
  labels: Record<StyleField, string>,
  none: string,
  prefix: string,
): string[] => {
  if (!changed) {
    return []
  }
  return [`${prefix}${changed.length > 0 ? changed.map((field) => labels[field]).join(' / ') : none}`, '']
}

const en: CompileTextValues = {
  assetImageTitle: ({ name }) => `${name} reference image`,
  styleCard: ({ changed, imageNegativePrompt, imagePrompt, notes, summary, videoNegativePrompt, videoPrompt }) => [
    changed && changed.length === 0 ? '## Style profile unchanged' : '## Style profile saved',
    '',
    ...changedLine(changed, enStyleFieldLabels, 'nothing', '**Overwritten:** '),
    `**Summary:** ${summary}`,
    ...(notes.length > 0 ? [`**Notes:** ${notes.join(' / ')}`] : []),
    '',
    '### Image style',
    '```text',
    imagePrompt,
    ...(imageNegativePrompt ? ['', `Avoid: ${imageNegativePrompt}`] : []),
    '```',
    '',
    '### Video style',
    '```text',
    videoPrompt,
    ...(videoNegativePrompt ? ['', `Avoid: ${videoNegativePrompt}`] : []),
    '```',
  ].join('\n'),
  curationSummary: ({ applied, rejected }) =>
    `Asset library updated: ${applied} operation(s) applied, ${rejected} rejected.`,
  extractSummary: ({ created, failed = 0, planned, rejected, updated }) =>
    failed > 0
      ? `Asset results retained: ${created} created, ${updated} updated, ${rejected} rejected. ${planned} image node(s) planned; ${failed} reference plan item(s) failed. See the plan for failure reasons before requesting missing references again.`
      : `Extraction finished: ${created} asset(s) created, ${updated} updated, ${rejected} rejected, ${planned} image node(s) planned.`,
  characterImagePrompt: ({ context, description, layout, name }) => [
    `Create a clean character reference sheet for ${name}.`,
    en.characterSheetLayout(layout),
    description ? `Description: ${description}` : undefined,
    `Use this shot context: ${context}`,
  ].filter(Boolean).join('\n'),
  characterSheetLayout: layout => layout === 'turnaround_with_face'
    ? 'Layout: one landscape character sheet. On the left, the same person in front, side and back full-body standing views (a three-view turnaround with consistent proportions and clothing); on the right, a close-up of the same face (head and shoulders, features clear). Plain light background; the four panels do not overlap.'
    : 'Layout: one character sheet. The same person in a front full-body standing view, beside a close-up of the same face (head and shoulders, features clear). Plain light background; the two panels do not overlap.',
  propImagePrompt: ({ context, description, name }) => [
    `Create a clean isolated reference image for the prop ${name}: one complete object centered with crisp edges on a neutral background, no hands and no room.`,
    description ? `Description: ${description}` : undefined,
    `Use this shot context: ${context}`,
  ].filter(Boolean).join('\n'),
  sceneImagePrompt: ({ context, description, name }) => [
    `Create an establishing reference for the scene ${name}: the space itself with only its established anonymous background population, showing spatial type, layout, scale, entrances, paths, and key-light direction. No named characters.`,
    description ? `Description: ${description}` : undefined,
    `Use this shot context: ${context}`,
  ].filter(Boolean).join('\n'),
  emptyStoryboardBody: () => 'The model returned an empty storyboard.',
  groupBlockedNote: () => 'Manual media completion required.',
  imageNodeTitle: ({ title }) => `${title} image`,
  keyframeNodeTitle: ({ title }) => `Keyframe · ${title}`,
  keyframeRoleLine: () => '@keyframe is this shot\'s opening composition; the action continues from that frame.',
  continuationRoleLine: () => '@prev is the last frame of the previous shot; this video starts from that frame.',
  continuationLabel: ({ label }) => `Last frame of ${label}`,
  keyframeFrameLine: ({ aspectRatio }) => `Frame: ${aspectRatio}.`,
  planSummary: ({ blocked, count, failed, warnings = 0 }) =>
    count > 0 && failed === count
      ? `Plan generation failed: all ${count} items failed, with no nodes available to insert. See each item's failure reason.${warnings ? ` ${warnings} non-blocking warning${warnings === 1 ? '' : 's'} were recorded.` : ''}`
      : `Plan compiled: ${count} item(s), ${blocked} blocked, ${failed} failed.${warnings ? ` ${warnings} non-blocking warning${warnings === 1 ? '' : 's'} were recorded.` : ''}`,
  shotTitle: ({ index }) => `Shot ${index}`,
  singleShotTitle: () => 'Single shot',
  storyboardDocumentNote: () => 'Storyboard document generated.',
}

const zhHans: CompileTextValues = {
  assetImageTitle: ({ name }) => `${name}·参考图`,
  styleCard: ({ changed, imageNegativePrompt, imagePrompt, notes, summary, videoNegativePrompt, videoPrompt }) => [
    changed && changed.length === 0 ? '## 风格档案未改动' : '## 风格档案已保存',
    '',
    ...changedLine(changed, zhHansStyleFieldLabels, '无，沿用现有档案', '**本次覆盖：** '),
    `**风格概要：** ${summary}`,
    ...(notes.length > 0 ? [`**备注：** ${notes.join(' / ')}`] : []),
    '',
    '### 图像风格',
    '```text',
    imagePrompt,
    ...(imageNegativePrompt ? ['', `规避：${imageNegativePrompt}`] : []),
    '```',
    '',
    '### 视频风格',
    '```text',
    videoPrompt,
    ...(videoNegativePrompt ? ['', `规避：${videoNegativePrompt}`] : []),
    '```',
  ].join('\n'),
  curationSummary: ({ applied, rejected }) =>
    `资产库已更新：成功应用 ${applied} 项操作，拒绝 ${rejected} 项。`,
  extractSummary: ({ created, failed = 0, planned, rejected, updated }) =>
    failed > 0
      ? `资产登记结果已保留：新建 ${created} 个，更新 ${updated} 个，拒绝 ${rejected} 个操作。已规划 ${planned} 个参考图节点，${failed} 个参考图条目规划失败。请查看计划中的失败原因，处理后重新补齐缺图资产。`
      : `抽取完成：新建 ${created} 个资产，更新 ${updated} 个，拒绝 ${rejected} 个操作，规划 ${planned} 个参考图节点。`,
  characterImagePrompt: ({ context, description, layout, name }) => [
    `为角色「${name}」生成干净的角色设定图。`,
    zhHans.characterSheetLayout(layout),
    description ? `角色描述：${description}` : undefined,
    `镜头语境：${context}`,
  ].filter(Boolean).join('\n'),
  characterSheetLayout: layout => layout === 'turnaround_with_face'
    ? '版式：一张横幅角色设定图。左侧依次为同一人物的正面、侧面、背面全身站姿（三视图，比例与服装一致），右侧为同一人物的脸部特写（头肩，五官清楚）。纯净浅色背景，四个画面互不重叠。'
    : '版式：一张角色设定图。同一人物的正面全身站姿，旁边并列同一人物的脸部特写（头肩，五官清楚）。纯净浅色背景，两个画面互不重叠。',
  propImagePrompt: ({ context, description, name }) => [
    `为道具「${name}」生成干净无背景单体参考图：一个完整主体居中、边缘清楚、中性背景，不出现手和房间。`,
    description ? `道具描述：${description}` : undefined,
    `镜头语境：${context}`,
  ].filter(Boolean).join('\n'),
  sceneImagePrompt: ({ context, description, name }) => [
    `为场景「${name}」生成空间参考图：只画空间本身和已建立的匿名背景人群，写清空间类型、布局、尺度、入口路径和主光源方向，不画具名人物。`,
    description ? `场景描述：${description}` : undefined,
    `镜头语境：${context}`,
  ].filter(Boolean).join('\n'),
  emptyStoryboardBody: () => '模型返回了空的分镜表内容。',
  groupBlockedNote: () => '需要手动补齐媒体素材。',
  imageNodeTitle: ({ title }) => `${title}·参考图`,
  keyframeNodeTitle: ({ title }) => `关键帧 · ${title}`,
  keyframeRoleLine: () => '@keyframe 是本镜的起幅构图，后续动作从这一画面出发。',
  continuationRoleLine: () => '@prev 是上一镜的最后一帧，本视频从这一画面开始。',
  continuationLabel: ({ label }) => `${label}的尾帧`,
  keyframeFrameLine: ({ aspectRatio }) => `画幅：${aspectRatio}。`,
  planSummary: ({ blocked, count, failed, warnings = 0 }) =>
    count > 0 && failed === count
      ? `计划生成失败：${count} 个条目全部失败，没有可插入画布的节点。请查看各条目的失败原因。${warnings ? `另有 ${warnings} 个非阻断警告。` : ''}`
      : `计划编译完成：共 ${count} 个条目，${blocked} 个待补素材，${failed} 个失败。${warnings ? `记录了 ${warnings} 个非阻断警告。` : ''}`,
  shotTitle: ({ index }) => `镜头 ${index}`,
  singleShotTitle: () => '单镜头',
  storyboardDocumentNote: () => '分镜表已生成。',
}

const catalogs: Record<MinaLocale, CompileTextValues> = {
  en,
  'zh-Hans': zhHans,
}

export const compileTexts = (locale: MinaLocale): CompileTextValues => catalogs[locale] ?? en
