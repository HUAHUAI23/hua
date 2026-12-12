/** Defines strong-consistency persistence for the global system-credential kill switch. */
import type { AiCapability } from '@mina/contracts/modules/ai-credentials'

import type { CredentialAuditInput } from './ai-credentials.repository'

export interface StoredPlatformSettings {
  systemCredentialsEnabled: boolean
  revision: number
  updatedAt: string
  updatedByUserId?: string
}

export interface PlatformReadinessCounts {
  missingByCapability: Record<AiCapability, number>
  invalidByCapability: Record<AiCapability, number>
  activeSystemTaskCount: number
}

export interface PlatformSettingsRepository {
  compareAndSet(input: {
    systemCredentialsEnabled: boolean
    expectedRevision: number
    updatedByUserId: string
    now: string
    audit: CredentialAuditInput
  }): Promise<StoredPlatformSettings | undefined>
  get(): Promise<StoredPlatformSettings | undefined>
  readiness(): Promise<PlatformReadinessCounts>
}
