/** Shared dialog and form components for Hua client packages; usage is described in the package README. */

export { Button, CloseButton, ToolbarButton, type ButtonProps } from './Button.tsx'
export { Dialog, type DialogProps } from './Dialog.tsx'
export { ConfirmDeleteDialog, FormDialog, type ConfirmDeleteDialogProps, type FormDialogProps } from './FormDialog.tsx'
export { Field, SecretInput, TextArea, TextInput, useField, type FieldProps, type SecretInputProps } from './Field.tsx'
export { PopoverPortal, type PopoverPortalProps } from './PopoverPortal.tsx'
export { Notice, type NoticeProps } from './Notice.tsx'
export { AdvancedSettings, Steps, type AdvancedSettingsProps, type StepsProps } from './Sections.tsx'
export {
  RadioCards, Select, SegmentedControl, type ChoiceOption, type RadioCardOption, type RadioCardsProps, type SelectProps,
} from './Select.tsx'
export { LibraryCard, PromptModuleList, PromptPreview, type LibraryCardProps, type EditableModule, type ModuleListProps } from './PromptLibrary.tsx'
export { kitEn, kitZh, type KitLocaleKey, type KitTranslate } from './copy.ts'

/**
 * @param event - 编辑器收到的原生按键。
 * @returns 桌面版使用系统保存键，浏览器版加 Alt，保留浏览器的保存网页操作。
 */
export function isSaveShortcut(event: KeyboardEvent): boolean {
  return !event.defaultPrevented && !event.isComposing && !event.shiftKey && !event.repeat
    && (event.ctrlKey || event.metaKey) && event.altKey === !('dshDesktop' in globalThis)
    && (event.key.toLowerCase() === 's' || event.code === 'KeyS')
}

/** Client plugin body; other bundles import the components, which need no service. */
export function apply(): void {}
