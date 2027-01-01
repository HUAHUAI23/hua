/** Shared dialog and form components for Hua client packages; usage is described in the package README. */

export { shotEn, shotZh, shotLabel, shotReport, shotGuidance } from './shot-report.ts'
export { KnowledgeCover, knowledgeCovers } from './KnowledgeCover.tsx'
export { TopicButton } from './TopicButton.tsx'
export { Submission } from './Submission.tsx'
export { AudioPlayer } from './AudioPlayer.tsx'
export { Button, CloseButton, ToolbarButton, type ButtonProps } from './Button.tsx'
export { Dialog, type DialogProps } from './Dialog.tsx'
export { ConfirmDeleteDialog, FormDialog, type ConfirmDeleteDialogProps, type FormDialogProps } from './FormDialog.tsx'
export { Field, SecretInput, TextArea, TextInput, useField, type FieldProps, type SecretInputProps } from './Field.tsx'
export { PopoverPortal, type PopoverPortalProps } from './PopoverPortal.tsx'
export { Notice, type NoticeProps } from './Notice.tsx'
export { EmptyState, type EmptyStateProps } from './EmptyState.tsx'
export { AdvancedSettings, Steps, type AdvancedSettingsProps, type StepsProps } from './Sections.tsx'
export {
  RadioCards, Select, SegmentedControl, type ChoiceOption, type RadioCardOption, type RadioCardsProps, type SelectProps,
} from './Select.tsx'
export { ProjectCard, ProjectGrid, ProjectMenu, ProjectTime } from './ProjectCard.tsx'
export { LibraryCard, PromptModuleList, PromptPreview, type LibraryCardProps, type EditableModule, type ModuleListProps } from './PromptLibrary.tsx'
export { VideoPoster } from './VideoPoster.tsx'
export { useVideoPoster } from './video-poster.ts'
export { generationEn, generationZh, generationPause, reviewFailureText, kitEn, kitZh, type KitLocaleKey, type KitTranslate } from './copy.ts'

/**
 * @param event - 编辑器收到的原生按键。
 * @returns 是否应拦截 Ctrl/⌘+S。长按时仍阻止浏览器保存网页，编辑器只在首次按下时保存。
 */
export function isSaveShortcut(event: KeyboardEvent): boolean {
  return !event.defaultPrevented && !event.isComposing && !event.shiftKey && !event.altKey
    && (event.ctrlKey || event.metaKey)
    && (event.key.toLowerCase() === 's' || event.code === 'KeyS')
}

/** Client plugin body; other bundles import the components, which need no service. */
export function apply(): void {}
