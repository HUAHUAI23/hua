/** 稿件与故事原文共用文档编辑器的操作名称。 */
import type { DocumentEditorLabels, TranslateFn as DocumentCopy } from '@hua/ui-documents/client'

/** @param t - 文档翻译函数。
 * @returns 格式工具栏与插入菜单的文案。
 */
export function editorLabels(t: DocumentCopy): DocumentEditorLabels {
  return {
    formatting: t('toolbarFormatting'), readOnly: t('toolbarReadOnly'), bold: t('toolbarBold'), italic: t('toolbarItalic'),
    code: t('toolbarCode'), subheading: t('toolbarSubheading'), bulletList: t('toolbarBulletList'),
    orderedList: t('toolbarOrderedList'), quote: t('toolbarQuote'), insert: t('slashInsert'),
    recordCharacter: t('slashRecordChar'), recordSequence: t('slashRecordSeq'), recordEpisode: t('slashRecordEp'),
    recordKindLabels: {
      char: t('recordKindChar'), ep: t('recordKindEp'), seq: t('recordKindSeq'), state: t('recordKindState'), thread: t('recordKindThread'),
    },
  }
}
