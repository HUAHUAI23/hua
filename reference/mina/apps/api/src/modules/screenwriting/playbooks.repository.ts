import type {
PlaybookStage,
ScriptPlaybook,
ScriptPlaybookModule,
ScriptPlaybookChoicesQuery,
} from '@mina/contracts/modules/screenwriting'
import type { MinaLocale } from '@mina/i18n'

/** A market shell's link to its listing, kept off the public contract. */
export interface ScriptPlaybookMarketRef {
  listingId: string
  purchaseId: string | null
  trial: boolean
}

/** A method as stored: the contract view plus, on a market shell, its listing link. */
export type StoredScriptPlaybook = ScriptPlaybook & { marketRef?: ScriptPlaybookMarketRef }

export interface ScreenwritingPlaybooksRepository {
  listChoices(accountId: string, query: ScriptPlaybookChoicesQuery): Promise<{ items: StoredScriptPlaybook[]; nextCursor?: string }>
  clearDefault(accountId: string, playbookId: string, timestamp: string): Promise<void>
  transaction<T>(accountId: string, action: (playbooks: ScreenwritingPlaybooksRepository) => Promise<T>): Promise<T>
  create(input: {
    /** Copied from a public market method; recorded, never a block. */
    origin?: { listingId: string; versionId?: string }
    accountId: string
    description: string
    id: string
    locale: MinaLocale
    name: string
    timestamp: string
  }): Promise<ScriptPlaybook>
  delete(accountId: string, playbookId: string, timestamp: string): Promise<boolean>
  ensureDefault(input: {
    accountId: string
    description: string
    id: string
    locale: MinaLocale
    name: string
    timestamp: string
  }): Promise<StoredScriptPlaybook>
  find(accountId: string, playbookId: string): Promise<StoredScriptPlaybook | undefined>
  isBoundToScript(accountId: string, playbookId: string): Promise<boolean>
  list(accountId: string): Promise<StoredScriptPlaybook[]>
  listModuleOverrides(accountId: string, playbookId: string, locale: MinaLocale): Promise<ScriptPlaybookModule[]>
  listStageOverrides(accountId: string, playbookId: string, locale: MinaLocale): Promise<PlaybookStage[]>
  removeModuleOverride(accountId: string, playbookId: string, locale: MinaLocale, moduleKey: string): Promise<boolean>
  removeStageOverride(accountId: string, playbookId: string, locale: MinaLocale, stage: number): Promise<boolean>
  saveModuleOverride(input: {
    accountId: string
    id: string
    module: ScriptPlaybookModule
    playbookId: string
    timestamp: string
  }): Promise<ScriptPlaybookModule>
  saveStageOverride(input: {
    accountId: string
    id: string
    playbookId: string
    stage: PlaybookStage
    timestamp: string
  }): Promise<PlaybookStage>
  setDefault(accountId: string, playbookId: string, timestamp: string): Promise<ScriptPlaybook | undefined>
  update(input: {
    stageOrder?: number[]
    accountId: string
    description?: string
    name?: string
    playbookId: string
    timestamp: string
  }): Promise<ScriptPlaybook | undefined>
}
