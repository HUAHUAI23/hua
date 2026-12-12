import type { LanguageModelEntry } from '@mina/contracts/modules/language-models'

import type { LanguageModelsRepository, StoredLanguageModel } from '../../../modules/language-models/language-models.repository'

export class FakeLanguageModelsRepository implements LanguageModelsRepository {
  readonly rows = new Map<string, LanguageModelEntry>()
  readonly actions: string[] = []
  private clock = Date.parse('2026-10-12T00:00:00.000Z')

  private stamp(row: StoredLanguageModel): LanguageModelEntry {
    this.clock += 1000
    return { ...row, updatedAt: new Date(this.clock).toISOString() }
  }

  async list(): Promise<LanguageModelEntry[]> {
    return [...this.rows.values()].sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
  }

  async insertMissing(rows: readonly StoredLanguageModel[]): Promise<void> {
    for (const row of rows) if (!this.rows.has(row.id)) this.rows.set(row.id, this.stamp(row))
  }

  async create(row: StoredLanguageModel): Promise<boolean> {
    if (this.rows.has(row.id)) return false
    this.rows.set(row.id, this.stamp(row))
    this.actions.push('language_models.create')
    return true
  }

  async save(rows: readonly StoredLanguageModel[], _actorId: string, action: string): Promise<void> {
    for (const row of rows) if (this.rows.has(row.id)) this.rows.set(row.id, { ...this.stamp(row), origin: this.rows.get(row.id)!.origin })
    this.actions.push(action)
  }

  async delete(id: string): Promise<boolean> {
    if (this.rows.get(id)?.origin !== 'custom') return false
    this.rows.delete(id)
    this.actions.push('language_models.delete')
    return true
  }
}
