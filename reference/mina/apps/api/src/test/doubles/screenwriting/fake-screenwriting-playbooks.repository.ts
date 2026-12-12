import type { PlaybookStage,ScriptPlaybook,ScriptPlaybookModule } from '@mina/contracts/modules/screenwriting';

import { isBuiltinScriptModuleKey } from '../../../modules/screenwriting/method-pack/free-creation-modules';
import type { ScreenwritingPlaybooksRepository, StoredScriptPlaybook } from '../../../modules/screenwriting/playbooks.repository';

export class FakeScreenwritingPlaybooksRepository implements ScreenwritingPlaybooksRepository {
  readonly modules: Array<{ playbookId: string; value: ScriptPlaybookModule }> = []
  readonly playbooks = new Map<string, StoredScriptPlaybook>()
  readonly stages: Array<{ playbookId: string; value: PlaybookStage }> = []
  readonly bound = new Set<string>()

  private tail: Promise<unknown> = Promise.resolve()
  async listChoices(accountId: string, query: Parameters<ScreenwritingPlaybooksRepository['listChoices']>[1]) {
    const rows = (await this.list(accountId)).filter(item => !item.marketRef?.trial && (!query.cursor || item.id > query.cursor)
      && (!query.search || `${item.name} ${item.description}`.toLowerCase().includes(query.search.toLowerCase())))
      .sort((a, b) => a.id.localeCompare(b.id))
    const items = rows.slice(0, query.limit)
    return { items, ...(rows.length > query.limit && items.at(-1) ? { nextCursor: items.at(-1)!.id } : {}) }
  }
  transaction<T>(_accountId: string, action: (playbooks: ScreenwritingPlaybooksRepository) => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      const snapshot = structuredClone({ modules: this.modules, stages: this.stages, playbooks: this.playbooks })
      try { return await action(this) } catch (error) {
        this.modules.splice(0, this.modules.length, ...snapshot.modules)
        this.stages.splice(0, this.stages.length, ...snapshot.stages)
        this.playbooks.clear(); for (const [id, value] of snapshot.playbooks) this.playbooks.set(id, value)
        throw error
      }
    })
    this.tail = result.catch(() => undefined)
    return result
  }

  async create(input: Parameters<ScreenwritingPlaybooksRepository['create']>[0]) {
    const item: ScriptPlaybook = {
      revision: 1,
      accountId: input.accountId, createdAt: input.timestamp, description: input.description,
      id: input.id, isDefault: false, isSystem: false, locale: input.locale, name: input.name, updatedAt: input.timestamp,
    }
    this.playbooks.set(item.id, item)
    return item
  }
  async find(accountId: string, playbookId: string) {
    const item = this.playbooks.get(playbookId)
    return item?.accountId === accountId ? item : undefined
  }
  async ensureDefault(input: Parameters<ScreenwritingPlaybooksRepository['ensureDefault']>[0]) {
    const current = (await this.list(input.accountId)).find((item) => item.isDefault)
    if (current) return current
    const system = (await this.list(input.accountId)).find(item => item.isSystem)
    if (system) return (await this.setDefault(input.accountId, system.id, input.timestamp))!
    const created = await this.create(input)
    this.playbooks.set(created.id, { ...created, isSystem: true })
    return (await this.setDefault(input.accountId, created.id, input.timestamp))!
  }
  async list(accountId: string) { return [...this.playbooks.values()].filter((item) => item.accountId === accountId) }
  async update(input: Parameters<ScreenwritingPlaybooksRepository['update']>[0]) {
    const item = await this.find(input.accountId, input.playbookId)
    if (!item) return undefined
    const updated = { ...item, ...(input.stageOrder ? { stageOrder: input.stageOrder } : {}), revision: item.revision + 1, ...(input.name ? { name: input.name } : {}), ...(input.description !== undefined ? { description: input.description } : {}), updatedAt: input.timestamp }
    this.playbooks.set(item.id, updated)
    return updated
  }
  async delete(accountId: string, playbookId: string) { return Boolean(await this.find(accountId, playbookId)) && this.playbooks.delete(playbookId) }
  async clearDefault(accountId: string, playbookId: string, timestamp: string) {
    const item = await this.find(accountId, playbookId)
    if (item) this.playbooks.set(item.id, { ...item, isDefault: false, updatedAt: timestamp })
  }
  async setDefault(accountId: string, playbookId: string, timestamp: string) {
    const target = await this.find(accountId, playbookId)
    if (!target) return undefined
    for (const item of await this.list(accountId)) this.playbooks.set(item.id, { ...item, isDefault: false, updatedAt: timestamp })
    const updated = { ...target, isDefault: true, updatedAt: timestamp }
    this.playbooks.set(target.id, updated)
    return updated
  }
  async isBoundToScript(_accountId: string, playbookId: string) { return this.bound.has(playbookId) }
  async listStageOverrides(accountId: string, playbookId: string, locale: PlaybookStage['locale']) {
    return await this.find(accountId, playbookId) ? this.stages.filter((item) => item.playbookId === playbookId && item.value.locale === locale).map((item) => item.value) : []
  }
  /** Every content write moves the method's revision, as the database repository does. */
  private bump(playbookId: string) {
    const item = this.playbooks.get(playbookId)
    if (item) this.playbooks.set(playbookId, { ...item, revision: item.revision + 1 })
  }
  async saveStageOverride(input: Parameters<ScreenwritingPlaybooksRepository['saveStageOverride']>[0]) {
    this.bump(input.playbookId)
    const index = this.stages.findIndex((item) => item.playbookId === input.playbookId && item.value.locale === input.stage.locale && item.value.stage === input.stage.stage)
    const value = { ...input.stage, source: 'override' as const }
    if (index >= 0) this.stages[index] = { playbookId: input.playbookId, value }
    else this.stages.push({ playbookId: input.playbookId, value })
    return value
  }
  async removeStageOverride(accountId: string, playbookId: string, locale: PlaybookStage['locale'], stage: number) {
    if (!await this.find(accountId, playbookId)) return false
    const index = this.stages.findIndex((item) => item.playbookId === playbookId && item.value.locale === locale && item.value.stage === stage)
    if (index < 0) return false
    this.stages.splice(index, 1)
    return true
  }
  async listModuleOverrides(accountId: string, playbookId: string, locale: ScriptPlaybookModule['locale']) {
    return await this.find(accountId, playbookId) ? this.modules.filter((item) => item.playbookId === playbookId && item.value.locale === locale).map((item) => item.value) : []
  }
  async saveModuleOverride(input: Parameters<ScreenwritingPlaybooksRepository['saveModuleOverride']>[0]) {
    this.bump(input.playbookId)
    const index = this.modules.findIndex((item) => item.playbookId === input.playbookId && item.value.locale === input.module.locale && item.value.key === input.module.key)
    const value = { ...input.module, source: isBuiltinScriptModuleKey(input.module.key) ? 'override' as const : 'custom' as const }
    if (index >= 0) this.modules[index] = { playbookId: input.playbookId, value }
    else this.modules.push({ playbookId: input.playbookId, value })
    return value
  }
  async removeModuleOverride(accountId: string, playbookId: string, locale: ScriptPlaybookModule['locale'], moduleKey: string) {
    if (!await this.find(accountId, playbookId)) return false
    const index = this.modules.findIndex((item) => item.playbookId === playbookId && item.value.locale === locale && item.value.key === moduleKey)
    if (index < 0) return false
    this.modules.splice(index, 1)
    return true
  }
}
