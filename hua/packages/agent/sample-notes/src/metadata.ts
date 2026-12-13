/** Hua policy metadata paired with the sample tools until `@hua/agent-kit` arrives in M1. */
export const sampleNotesToolMetadata = {
  sample_note_add: { sideEffect: 'draft', kind: 'instant', produces: ['session_note'] },
  sample_note_list: { sideEffect: 'read', kind: 'instant', requires: ['session_note'] },
  sample_note_remove: { sideEffect: 'draft', kind: 'instant', requires: ['session_note'] },
} as const
