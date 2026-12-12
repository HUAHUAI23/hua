import type {
  PlatformReadinessCounts,
  PlatformSettingsRepository,
  StoredPlatformSettings,
} from '../../../modules/ai-credentials/platform-settings.repository'
import type { CredentialAuditInput } from '../../../modules/ai-credentials/ai-credentials.repository'

export class FakePlatformSettingsRepository implements PlatformSettingsRepository {
  readonly audits: CredentialAuditInput[] = []
  settings?: StoredPlatformSettings
  readinessValue: PlatformReadinessCounts = {
    missingByCapability: { image: 0, video: 0, llm: 0 },
    invalidByCapability: { image: 0, video: 0, llm: 0 },
    activeSystemTaskCount: 0,
  }

  async compareAndSet(input: {
    systemCredentialsEnabled: boolean
    expectedRevision: number
    updatedByUserId: string
    now: string
    audit: CredentialAuditInput
  }): Promise<StoredPlatformSettings | undefined> {
    if ((this.settings?.revision ?? 0) !== input.expectedRevision) return undefined
    this.settings = {
      systemCredentialsEnabled: input.systemCredentialsEnabled,
      revision: input.expectedRevision + 1,
      updatedAt: input.now,
      updatedByUserId: input.updatedByUserId,
    }
    this.audits.push(structuredClone({
      ...input.audit,
      metadata: { ...input.audit.metadata, revision: this.settings.revision },
    }))
    return structuredClone(this.settings)
  }

  async get(): Promise<StoredPlatformSettings | undefined> {
    return this.settings ? structuredClone(this.settings) : undefined
  }

  async readiness(): Promise<PlatformReadinessCounts> {
    return structuredClone(this.readinessValue)
  }
}
