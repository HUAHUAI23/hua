/** Applies feature flags, readiness checks, and optimistic updates to platform AI settings. */
import type {
  PlatformAiReadiness,
  PublicAiPlatformSettings,
  UpdatePlatformAiSettings,
} from '@mina/contracts/modules/ai-credentials/platform'

import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import type { RequestClientContext } from '../../lib/http/request-client'
import { credentialError } from './credential-errors'
import type { PlatformSettingsRepository } from './platform-settings.repository'

export interface PlatformSettingsDefaults {
  byokEnabled: boolean
  systemCredentialsEnabled: boolean
}

const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`
const hasReadinessGaps = (readiness: PlatformAiReadiness): boolean =>
  Object.values(readiness.missingByCapability).some((count) => count > 0)
  || Object.values(readiness.invalidByCapability).some((count) => count > 0)
  || readiness.activeSystemTaskCount > 0

export class PlatformSettingsService {
  constructor(
    private readonly repository: PlatformSettingsRepository,
    private readonly defaults: PlatformSettingsDefaults,
  ) {}

  isFeatureEnabled(): boolean {
    return this.defaults.byokEnabled
  }

  assertFeatureEnabled(): void {
    if (!this.isFeatureEnabled()) throw credentialError.featureDisabled()
  }

  async getPublicSettings(): Promise<PublicAiPlatformSettings> {
    const stored = await this.repository.get()
    const systemCredentialsEnabled = stored?.systemCredentialsEnabled
      ?? this.defaults.systemCredentialsEnabled
    return {
      byokEnabled: this.defaults.byokEnabled,
      systemCredentialsEnabled,
      creditBillingEnabled: systemCredentialsEnabled,
      revision: stored?.revision ?? 0,
      source: stored ? 'database' : 'env',
      ...(stored ? { updatedAt: stored.updatedAt } : {}),
    }
  }

  async assertOutboundAllowed(): Promise<void> {
    if (!(await this.getPublicSettings()).systemCredentialsEnabled) {
      throw credentialError.systemDisabled()
    }
  }

  async getReadiness(actor: AuthActor): Promise<PlatformAiReadiness> {
    assertAdmin(actor)
    const [settings, readiness] = await Promise.all([
      this.getPublicSettings(),
      this.repository.readiness(),
    ])
    return { settings, ...readiness }
  }

  async update(
    actor: AuthActor,
    input: UpdatePlatformAiSettings,
    client: RequestClientContext = {},
  ): Promise<PlatformAiReadiness> {
    assertAdmin(actor)
    const readiness = await this.getReadiness(actor)
    if (!input.systemCredentialsEnabled && !input.force && hasReadinessGaps(readiness)) {
      throw credentialError.platformNotReady()
    }
    const now = new Date().toISOString()
    const updated = await this.repository.compareAndSet({
      systemCredentialsEnabled: input.systemCredentialsEnabled,
      expectedRevision: input.expectedRevision,
      updatedByUserId: actor.userId,
      now,
      audit: {
        id: createId('ai_audit'),
        accountId: actor.accountId,
        actorUserId: actor.userId,
        action: 'platform.update',
        outcome: 'succeeded',
        ...(client.ipAddress ? { requestIp: client.ipAddress } : {}),
        ...(client.userAgent ? { userAgent: client.userAgent } : {}),
        metadata: {
          force: input.force,
          systemCredentialsEnabled: input.systemCredentialsEnabled,
        },
        createdAt: now,
      },
    })
    if (!updated) throw credentialError.platformConflict()
    return this.getReadiness(actor)
  }
}
