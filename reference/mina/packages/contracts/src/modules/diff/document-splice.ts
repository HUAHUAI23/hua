export interface VersionedDocumentSelection {
  end: number
  start: number
  version: number
}

export type DocumentSpliceResult =
  | { outcome: 'replaced'; content: string }
  | { outcome: 'stale_selection' }
  | { outcome: 'out_of_range' }

export const spliceDocumentSelection = (input: {
  currentContent: string
  currentVersion: number
  replacement: string
  selection: VersionedDocumentSelection
}): DocumentSpliceResult => {
  if (input.selection.version !== input.currentVersion) return { outcome: 'stale_selection' }
  if (input.selection.start < 0 || input.selection.end > input.currentContent.length || input.selection.start >= input.selection.end) return { outcome: 'out_of_range' }
  return {
    content: input.currentContent.slice(0, input.selection.start) + input.replacement + input.currentContent.slice(input.selection.end),
    outcome: 'replaced',
  }
}

export const documentSelectionText = (content: string, selection: Pick<VersionedDocumentSelection, 'end' | 'start'>): string =>
  content.slice(selection.start, selection.end)
