import type { CreateStudioOperation, StudioOperation } from '@mina/contracts/modules/series/studio'
import type { MinaLocale } from '@mina/i18n'
import type { ChatAssistantRun } from '../chat/chat.repository'

/** Keep actionable application failures when chat wraps them in its generic error code. */
export const studioRunErrorCode = (run: Pick<ChatAssistantRun, 'errorCode' | 'errorParams'>): string | undefined =>
  typeof run.errorParams?.domainCode === 'string' ? run.errorParams.domainCode : run.errorCode

/** Immutable source and intent survive reloads; UI responses omit source payloads. */
export interface StudioOperationRecord extends StudioOperation {
  accountId: string
  userId: string
  locale: MinaLocale
  input: CreateStudioOperation
  revision: number
  leaseUntil?: string
  cancellationPending?: boolean
}
