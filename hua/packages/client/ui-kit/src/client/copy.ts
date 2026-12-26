/** Copy shared by every kit dialog. Consumers spread these entries into their own locale dictionaries. */

/** English entries (sentence case). */
export const kitEn = {
  kitNoModules: 'No modules yet',
  kitModuleName: 'Module name',
  kitModuleOff: 'Off',
  kitModuleEnabled: 'Enable module',
  kitMoveUp: 'Move up',
  kitMoveDown: 'Move down',
  kitDeleteModule: 'Delete module',
  kitModuleContent: 'Module content',
  kitAddModule: 'Add module',
  kitModules: 'Modules',
  kitFullPreview: 'Full preview',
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
  kitNoModules: '还没有模块',
  kitModuleName: '模块名称',
  kitModuleOff: '已停用',
  kitModuleEnabled: '启用模块',
  kitMoveUp: '上移',
  kitMoveDown: '下移',
  kitDeleteModule: '删除模块',
  kitModuleContent: '模块正文',
  kitAddModule: '添加模块',
  kitModules: '模块',
  kitFullPreview: '完整预览',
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
