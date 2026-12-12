import type { ScriptEditorLabels } from '@mina/editor'

import type { WebMessages } from './i18n-messages'

/** `@mina/editor` 不持有产品语料：浮层文案由应用按当前语言传进去。 */
export const editorLabels = (m: WebMessages): ScriptEditorLabels => ({
  formatting: m.editor_formatting_toolbar(),
  readOnly: m.editor_read_only(),
  assistant: m.script_workbench_change_selection(),
  bold: m.editor_mark_bold(),
  code: m.editor_mark_code(),
  insert: m.editor_insert(),
  italic: m.editor_mark_italic(),
  list: m.editor_block_list(),
  orderedList: m.editor_block_ordered_list(),
  quote: m.editor_block_quote(),
  recordCharacter: m.editor_record_character(),
  recordEpisode: m.editor_record_episode(),
  recordSequence: m.editor_record_sequence(),
  subheading: m.editor_block_subheading(),
})
