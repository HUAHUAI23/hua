import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import type { AgentPromptPackage } from '@mina/contracts/modules/agent/prompt-package'
import type {
  AgentPromptModule,
  PromptModuleInput,
} from '@mina/contracts/modules/agent/prompt-module'
import type { MinaLocale } from '@mina/i18n'

/** A market shell's link to its listing, kept off the public contract. */
export interface PromptPackageMarketRef {
  listingId: string
  purchaseId: string | null
  trial: boolean
}

/** A package as stored: the contract view plus, on a market shell, its listing link. */
export type StoredPromptPackage = AgentPromptPackage & { marketRef?: PromptPackageMarketRef }

export interface CreatePromptPackageRecordInput {
  /** Copied from a public market package; recorded, never a block. */
  origin?: { listingId: string; versionId: string }
  accountId: string
  description: string
  id: string
  isSystem?: boolean
  isActive: boolean
  name: string
  timestamp: string
}

export interface UpdatePromptPackageRecordInput {
  accountId: string
  description?: string
  name?: string
  packageId: string
  timestamp: string
}

export interface ReplacePromptModulesRecordInput {
  accountId: string
  chainKey: ChainKey
  items: PromptModuleInput[]
  locale: MinaLocale
  packageId: string
  timestamp: string
}

export interface PromptModuleScopeInput {
  chainKey: ChainKey
  items: PromptModuleInput[]
  locale: MinaLocale
}

export interface CreatePromptPackageWithModulesRecordInput extends CreatePromptPackageRecordInput {
  modules: PromptModuleScopeInput[]
}

export type PromptPackageWithModuleCount = StoredPromptPackage & {
  moduleCount: number
}

export interface PromptModulesRepository {
  deactivatePackage(input: { accountId: string; packageId: string; timestamp: string }): Promise<void>
  activatePackage(input: { accountId: string; packageId: string; timestamp: string }): Promise<StoredPromptPackage | undefined>
  createActivePackageIfMissing(input: CreatePromptPackageRecordInput): Promise<AgentPromptPackage>
  createPackage(input: CreatePromptPackageRecordInput): Promise<AgentPromptPackage>
  createPackageWithModules(input: CreatePromptPackageWithModulesRecordInput): Promise<AgentPromptPackage>
  deletePackage(input: { accountId: string; packageId: string; timestamp: string }): Promise<boolean>
  findActivePackage(accountId: string): Promise<StoredPromptPackage | undefined>
  findPackage(input: { accountId: string; packageId: string }): Promise<StoredPromptPackage | undefined>
  listModules(input: { accountId: string; chainKey: ChainKey; locale: MinaLocale; packageId: string }): Promise<AgentPromptModule[]>
  listModulesForPackage(input: { accountId: string; packageId: string }): Promise<AgentPromptModule[]>
  listPackages(accountId: string): Promise<PromptPackageWithModuleCount[]>
  replaceModules(input: ReplacePromptModulesRecordInput): Promise<AgentPromptModule[]>
  updatePackage(input: UpdatePromptPackageRecordInput): Promise<AgentPromptPackage | undefined>
}
