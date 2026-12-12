/** An earlier request the author sent to this step, with the episodes it was sent for. */
export interface ScriptStepNote {
  text: string
  cursorFrom?: number | undefined
  cursorTo?: number | undefined
}

/**
 * The author's earlier requests for one call, oldest first and whole. An
 * episode reads only the requests sent while it was being written; a request
 * sent for other episodes is not its business. Nothing is shortened or
 * dropped: the author's words are the context that matters most.
 */
export const priorNotesFor = (notes: readonly ScriptStepNote[], episodeNumber?: number): string[] =>
  notes.filter(note => episodeNumber === undefined || !note.cursorFrom || !note.cursorTo
    || (note.cursorFrom <= episodeNumber && episodeNumber <= note.cursorTo))
    .map(note => note.text.trim()).filter(Boolean)
