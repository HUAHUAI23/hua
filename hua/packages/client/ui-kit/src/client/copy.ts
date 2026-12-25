/** Copy shared by every kit dialog. Consumers spread these entries into their own locale dictionaries. */

/** English entries (sentence case). */
export const kitEn = {
  kitClose: 'Close',
  kitCancel: 'Cancel',
  kitDiscardQuestion: 'Discard unsaved changes?',
  kitDiscardConfirm: 'Discard',
  kitDiscardKeep: 'Keep editing',
  kitAdvanced: 'Advanced settings',
  kitCustomized: 'Changed',
  kitShowSecret: 'Show key',
  kitHideSecret: 'Hide key',
  kitStepDone: 'Done',
} as const

/** Keys a consumer dictionary gains by spreading the kit entries. */
export type KitLocaleKey = keyof typeof kitEn

/** Simplified Chinese entries. */
export const kitZh: Record<KitLocaleKey, string> = {
  kitClose: '关闭',
  kitCancel: '取消',
  kitDiscardQuestion: '放弃未保存的内容？',
  kitDiscardConfirm: '放弃',
  kitDiscardKeep: '继续编辑',
  kitAdvanced: '高级设置',
  kitCustomized: '已修改',
  kitShowSecret: '显示密钥',
  kitHideSecret: '隐藏密钥',
  kitStepDone: '已完成',
}

/** Translator of any consumer namespace that spreads the kit entries. */
export type KitTranslate = (key: KitLocaleKey) => string
