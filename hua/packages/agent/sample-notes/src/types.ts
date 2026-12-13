/** Shared service and presentation types for the sample notes capability. */
import type { Session } from '@deepseek-ai/dsh-session'

/** One note shown in the Agent result and the Client panel. */
export interface SampleNote {
  readonly id: string
  readonly text: string
}

/** Service Definition consumed by Agent tools and Host adapters. */
export interface SampleNotes {
  /** List notes recorded in a Session's successful tool results. */
  list(session: Pick<Session, 'readEvents'>): Promise<readonly SampleNote[]>
  /** Validate one new note before returning it for durable tool-result recording. */
  add(callId: string, text: string): SampleNote
  /** Resolve one current note before its removal is recorded by a tool result. */
  remove(session: Pick<Session, 'readEvents'>, noteId: string): Promise<SampleNote>
}

/** Data saved in tool-result metadata for replayable note cards. */
export interface SampleNotesPresentation {
  readonly version: 1
  readonly action: 'added' | 'listed' | 'removed'
  readonly notes: readonly SampleNote[]
}

/** Parse the versioned result metadata stored with a tool result event. */
export function readSampleNotesPresentation(value: unknown): SampleNotesPresentation | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as { readonly presentationMeta?: unknown }
  const raw = record.presentationMeta ?? value
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const metadata = raw as Partial<SampleNotesPresentation>
  if (metadata.version !== 1 || !['added', 'listed', 'removed'].includes(metadata.action ?? '') || !Array.isArray(metadata.notes)) return null
  if (!metadata.notes.every(isSampleNote)) return null
  return metadata as SampleNotesPresentation
}

function isSampleNote(value: unknown): value is SampleNote {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const note = value as Partial<SampleNote>
  return typeof note.id === 'string' && typeof note.text === 'string'
}
