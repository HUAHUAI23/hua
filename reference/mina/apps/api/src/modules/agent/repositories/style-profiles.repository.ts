import type { StyleProfile, StylePromptProfile, StyleRevision } from '@mina/contracts/modules/agent/style-profile'
import type { AssetScope } from '@mina/contracts/modules/story-assets'

export interface UpsertStyleProfileRecordInput {
  expectedVersion?: number | undefined
  sourceMessageId?: string
  actor?: StyleRevision['actor']
  accountId: string
  id: string
  image: StylePromptProfile
  referenceNotes: string[]
  scope: AssetScope
  sourceText?: string | undefined
  summary: string
  timestamp: string
  video: StylePromptProfile
  ownership?: { runId: string; attempt: number }
}

export interface StyleProfilesRepository {
  history(input: { accountId: string; scope: AssetScope }): Promise<StyleRevision[]>
  deleteByScope(input: { accountId: string; scope: AssetScope }): Promise<boolean>
  findByScope(input: { accountId: string; scope: AssetScope }): Promise<StyleProfile | undefined>
  upsertByScope(input: UpsertStyleProfileRecordInput): Promise<StyleProfile>
}
