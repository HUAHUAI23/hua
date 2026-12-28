/** Localized Chinese and English copy for the free-chat toolbar, pickers, and preset manager. */

import { kitEn, kitZh } from '@hua/ui-kit/client'

/** English dictionary (sentence case). */
export const en = {
  ...kitEn,
  toolbarLabel: 'Free chat tools',

  presetButton: 'Preset',
  presetButtonAria: 'Select prompt preset',
  presetActiveAria: 'Active prompt preset: {name}',
  presetPopoverTitle: 'Prompt presets',
  presetSearchPlaceholder: 'Search presets…',
  presetNoneOption: 'No preset',
  presetNoneDescription: 'Send messages without a prompt preset',
  presetLoading: 'Loading presets…',
  presetErrorTitle: 'Could not load prompt presets',
  presetEmptyTitle: 'No presets available',
  presetEmptyHint: 'Create a custom preset to reuse structured prompts.',
  presetSearchEmpty: 'No matching presets',
  presetBuiltinBadge: 'Built-in',
  presetCustomBadge: 'Custom',
  presetVariablesCount: 'Required fields: {count}',
  presetManageAction: 'Manage custom presets',
  presetVariablesTitle: 'Fill preset variables',
  presetVariablesBack: 'Back',
  presetVariablesPlaceholder: 'Enter {name}…',
  presetVariablesApply: 'Apply preset',
  presetVariablesApplying: 'Applying…',
  presetActiveSummary: 'Active: {name}',

  managerTitle: 'Manage prompt presets',
  managerNewButton: 'New preset',
  managerBuiltinSection: 'Built-in presets',
  managerCustomSection: 'Custom presets',
  managerCustomEmpty: 'No custom presets yet. Create one or duplicate a built-in preset.',
  managerDuplicateAction: 'Duplicate',
  managerEditAction: 'Edit',
  managerDeleteAction: 'Delete',
  managerDeleteTitle: 'Delete preset',
  managerDeleteDescription: 'Delete "{name}"? This cannot be undone.',
  managerDeleteConfirm: 'Delete',
  managerFormCreateTitle: 'New custom preset',
  managerFormEditTitle: 'Edit custom preset',
  managerNameLabel: 'Preset name',
  managerNamePlaceholder: 'e.g. Scene breakdown',
  managerCategoryLabel: 'Category',
  managerCategoryPlaceholder: 'e.g. Script',
  managerTemplateLabel: 'Template',
  managerTemplatePlaceholder: 'Write the prompt…',
  managerVariablesDetected: 'Detected variables:',
  managerVariablesNone: 'Use {{variable}} to leave blanks to fill in.',
  managerSave: 'Save preset',
  managerDuplicateSuffix: ' (Copy)',

  retry: 'Retry',
  validationPresetName: 'Enter a preset name between 1 and 128 characters.',
  validationPresetCategory: 'Enter a category between 1 and 64 characters.',
  validationPresetTemplateRequired: 'Enter a non-empty prompt template.',
  validationPresetTemplateLimit: 'Template must not exceed 64 KiB.',
  validationPresetPlaceholder: 'Use valid {{variable}} placeholders.',
  actionFailed: 'Action failed. Try again.',
} as const

/** Locale key union for the `hua.freeChat` namespace. */
export type FreeChatLocaleKey = keyof typeof en

/** Simplified Chinese dictionary. */
export const zh: Record<FreeChatLocaleKey, string> = {
  ...kitZh,
  toolbarLabel: '自由对话工具',

  presetButton: '预设',
  presetButtonAria: '选择预设提示词',
  presetActiveAria: '已套用预设：{name}',
  presetPopoverTitle: '预设提示词',
  presetSearchPlaceholder: '搜索预设…',
  presetNoneOption: '不使用预设',
  presetNoneDescription: '直接发送消息，不套用预设提示词',
  presetLoading: '正在加载预设…',
  presetErrorTitle: '无法加载预设提示词',
  presetEmptyTitle: '暂无可用预设',
  presetEmptyHint: '创建一个自定义预设，随时一键套用。',
  presetSearchEmpty: '没有匹配的预设',
  presetBuiltinBadge: '内置',
  presetCustomBadge: '自定义',
  presetVariablesCount: '需填 {count} 项',
  presetManageAction: '管理自定义预设',
  presetVariablesTitle: '填写预设内容',
  presetVariablesBack: '返回',
  presetVariablesPlaceholder: '输入 {name}…',
  presetVariablesApply: '应用预设',
  presetVariablesApplying: '应用中…',
  presetActiveSummary: '当前预设：{name}',

  managerTitle: '管理预设提示词',
  managerNewButton: '新建预设',
  managerBuiltinSection: '内置预设',
  managerCustomSection: '自定义预设',
  managerCustomEmpty: '还没有自定义预设，可新建或复制内置预设。',
  managerDuplicateAction: '复制为自定义',
  managerEditAction: '编辑',
  managerDeleteAction: '删除',
  managerDeleteTitle: '删除预设',
  managerDeleteDescription: '删除「{name}」？删除后无法恢复。',
  managerDeleteConfirm: '删除',
  managerFormCreateTitle: '新建自定义预设',
  managerFormEditTitle: '编辑自定义预设',
  managerNameLabel: '预设名称',
  managerNamePlaceholder: '例如：镜头拆解模板',
  managerCategoryLabel: '分类',
  managerCategoryPlaceholder: '例如：剧本',
  managerTemplateLabel: '提示词模板',
  managerTemplatePlaceholder: '写下提示词…',
  managerVariablesDetected: '已识别变量：',
  managerVariablesNone: '用 {{变量名}} 留出要填写的位置。',
  managerSave: '保存预设',
  managerDuplicateSuffix: '（副本）',

  retry: '重试',
  validationPresetName: '请输入 1 到 128 个字符的预设名称。',
  validationPresetCategory: '请输入 1 到 64 个字符的分类名称。',
  validationPresetTemplateRequired: '请输入非空的提示词模板。',
  validationPresetTemplateLimit: '模板不能超过 64 KiB。',
  validationPresetPlaceholder: '请使用合法的 {{变量名}} 占位符格式。',
  actionFailed: '操作失败，请稍后重试。',
}

/**
 * Replace `{key}` tokens in a localized message template.
 * @param template - Localized string template.
 * @param params - Key-value replacements.
 * @returns Interpolated message string.
 */
export function formatMessage(
  template: string,
  params?: Readonly<Record<string, string | number>>,
): string {
  if (!params) return template
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) =>
    Object.hasOwn(params, key) ? String(params[key]) : match)
}
