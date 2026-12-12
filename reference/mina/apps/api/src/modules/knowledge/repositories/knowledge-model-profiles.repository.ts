import type { KnowledgeModelConfig, KnowledgeModelProfile, KnowledgeModelProfileDetail, KnowledgeModelProfileVersion, KnowledgeModelPurposeSchema, KnowledgeRetrievalModelSettings, UpdateKnowledgeRetrievalModelSettings } from '@mina/contracts/modules/knowledge'
import type { SealedSecret } from '../../../lib/crypto/secret-box'
import type { KnowledgeWriteActor } from './knowledge-content.repository'

export interface KnowledgeProfileSecret {
  bindingId: string
  bindingVersionId: string
  encryptedSecret: SealedSecret
  revoked: boolean
  retired: boolean
}
export interface KnowledgePreparedProfile {
  id: string
  versionId: string
  purpose: typeof KnowledgeModelPurposeSchema.options[number]
  config: KnowledgeModelConfig
  bindingId: string
  bindingVersionId: string
  encryptedSecret: SealedSecret
  expectedRevision?: number
}
export interface KnowledgeModelProfilesRepository {
  retrievalSettings(): Promise<KnowledgeRetrievalModelSettings>
  updateRetrievalSettings(input: UpdateKnowledgeRetrievalModelSettings, actor: KnowledgeWriteActor): Promise<KnowledgeRetrievalModelSettings>
  list(): Promise<KnowledgeModelProfile[]>
  get(id: string): Promise<KnowledgeModelProfileDetail | undefined>
  version(id: string): Promise<{ purpose: typeof KnowledgeModelPurposeSchema.options[number]; version: KnowledgeModelProfileVersion } | undefined>
  secret(profileVersionId: string): Promise<KnowledgeProfileSecret | undefined>
  write(input: KnowledgePreparedProfile, actor: KnowledgeWriteActor): Promise<KnowledgeModelProfileDetail>
  revoke(id: string, bindingVersionId: string, expectedRevision: number, reason: string, actor: KnowledgeWriteActor): Promise<void>
}
