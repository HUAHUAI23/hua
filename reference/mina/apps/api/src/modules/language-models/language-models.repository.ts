import type { LanguageModelEntry } from '@mina/contracts/modules/language-models'

/** A catalogue row as written: everything but its timestamps. */
export type StoredLanguageModel = Omit<LanguageModelEntry, 'updatedAt'>

export interface LanguageModelsRepository {
  list(): Promise<LanguageModelEntry[]>
  /** Writes the rows that do not exist yet; existing rows, edited or not, are left alone. */
  insertMissing(rows: readonly StoredLanguageModel[]): Promise<void>
  /** False when the id is taken. */
  create(row: StoredLanguageModel, actorId: string): Promise<boolean>
  /** Writes these rows' new values together, so moving a relay's default never leaves two. */
  save(rows: readonly StoredLanguageModel[], actorId: string, action: string): Promise<void>
  /** Custom rows only; false when there is no such custom row. */
  delete(id: string, actorId: string): Promise<boolean>
}
