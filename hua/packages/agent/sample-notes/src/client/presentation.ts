import { readSampleNotesPresentation } from '../types.ts'
import type { SampleNotesPresentation } from '../types.ts'

/** Read versioned tool metadata for Session replay, or return null for fallback rendering. */
export function readPresentation(value: unknown): SampleNotesPresentation | null {
  return readSampleNotesPresentation(value)
}
