/** Implements versioned BYOK lifecycle, masked read models, verification, and status updates. */
import type {
  AiCapability,
  AiCapabilitySelection,
  AiCapabilitySetting,
  AiCredential,
  AiCredentialPublicProviderConfig,
  AiCredentialVersionInput,
  AiCredentialVersionUpdate,
  CreateAiCredentialInput,
  UpdateAiCredentialInput,
} from '@mina/contracts/modules/ai-credentials'
import {
  AiCredentialPublicProviderConfigSchema,
  AiCredentialVersionInputSchema,
  CreateAiCredentialBundleSchema,
  CreateAiCredentialSchema,
  DiscoverUpstreamModelsSchema,
  UpdateAiCredentialBundleSchema,
  UpdateAiCredentialSchema,
  type AiCredentialBundleLlm,
  type CreateAiCredentialBundleInput,
  type DiscoverUpstreamModels,
  type UpdateAiCredentialBundle,
} from '@mina/contracts/modules/ai-credentials'
import { AI_UPSTREAM_DEFINITIONS, bundleMemberOf, type AiUpstream, type BundleUse } from '@mina/contracts/schemas/ai-upstreams'
import { bundleLlmAddress, bundlePlan, type BundleMemberPlan } from './bundle-plan'
import { listUpstreamModels } from './connection-probe'
import type { AiCredentialOverviewResponseSchema } from '@mina/contracts/modules/ai-credentials/platform'
import type { z } from 'zod'

import { credentialSecretAad, type SecretBox } from '../../lib/crypto/secret-box'
import type { RequestClientContext } from '../../lib/http/request-client'
import type { AuthActor } from '../accounts/auth-context'
import type {
  AiCredentialsRepository,
  CredentialAuditInput,
  StoredAiCredential,
  StoredAiCredentialVersion,
} from './ai-credentials.repository'
import type { CredentialHttpTransport } from './credential-http-transport'
import { mediaProbeAddresses, probeConnection, probeMediaAddresses } from './connection-probe'
import { resolveCredentialEndpoint } from './credential-endpoint'
import { credentialError } from './credential-errors'
import type { PlatformSettingsService } from './platform-settings.service'
import type { ChannelHealth } from '../ai-routing/channel-health'
import type { ModelCapabilityRegistry } from '../ai-routing/model-capabilities'
import { accountRouteId, healthView } from '../ai-routing/route-ids'
import { DEFAULT_ROUTE_WEIGHT } from '@mina/contracts/schemas/ai-routing'
import { endpointsForCapability } from '@mina/contracts/schemas/provider-endpoints'
import { apiFormatOf, effectiveUpstream, upstreamAllowsCustomPaths, upstreamBaseUrl, upstreamSites } from '@mina/contracts/schemas/ai-upstreams'
import { integratedMediaModels } from '@mina/contracts/modules/tasks/model-display-names'

type AiCredentialOverview = z.infer<typeof AiCredentialOverviewResponseSchema>
type EndpointValidator = (url: string) => Promise<void>

const capabilities: AiCapability[] = ['image', 'video', 'llm']
const VERIFICATION_ATTEMPT_LIMIT = 5
const VERIFICATION_WINDOW_MS = 10 * 60 * 1000
// A healthy key reports success on every model call; one write a minute keeps last-used fresh.
const SUCCESS_REPORT_INTERVAL_MS = 60 * 1000
const SUCCESS_REPORT_MAX_TRACKED = 10_000
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`
const nowIso = (): string => new Date().toISOString()

type MediaVersionInput = Exclude<AiCredentialVersionInput, { provider: 'openai_compatible' }>

/** Only a relay's overrides for this connection's capability are kept, and none at all is no field. */
const endpointsField = (input: MediaVersionInput) => {
  const format = apiFormatOf(input.upstream, input.provider)
  if (!format || !upstreamAllowsCustomPaths(input.upstream, input.provider)) return {}
  const endpoints = endpointsForCapability(format, input.endpoints, input.capability)
  return Object.keys(endpoints).length ? { endpoints } : {}
}

/**
 * Only the site addresses someone changed: one equal to the relay's own is dropped, so the
 * connection keeps following the relay if it moves.
 */
const siteUrlsField = (input: MediaVersionInput) => {
  const defaults = new Map(upstreamSites(input.upstream, input.provider).map(site => [site.id, site.baseUrl]))
  const siteUrls: Record<string, string> = Object.fromEntries(Object.entries(input.siteUrls ?? {}).map(([id, url]) => [id, url.trim().replace(/\/+$/, '')] as const)
    .filter(([id, url]) => url && url !== defaults.get(id)))
  return Object.keys(siteUrls).length ? { siteUrls } : {}
}

const publicConfigFromInput = (input: AiCredentialVersionInput): AiCredentialPublicProviderConfig => {
  if (input.provider === 'google') return {
    capability: input.capability,
    provider: input.provider,
    upstream: input.upstream,
    allowedModels: input.allowedModels,
    ...(input.modelAliases && Object.keys(input.modelAliases).length ? { modelAliases: input.modelAliases } : {}),
    ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
    ...siteUrlsField(input),
    ...endpointsField(input),
  }
  if (input.provider === 'volcengine') return {
    capability: input.capability,
    provider: input.provider,
    upstream: input.upstream,
    allowedModels: input.allowedModels,
    modelAliases: input.modelAliases,
    ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
    ...siteUrlsField(input),
    ...endpointsField(input),
  }
  if (input.provider === 'openai') return {
    capability: input.capability,
    provider: input.provider,
    upstream: input.upstream,
    allowedModels: input.allowedModels,
    modelAliases: input.modelAliases,
    ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
    ...siteUrlsField(input),
    ...endpointsField(input),
  }
  return {
    capability: input.capability,
    provider: input.provider,
    ...(input.upstream ? { upstream: input.upstream } : {}),
    baseUrl: input.baseUrl,
    ...(input.mainModel ? { mainModel: input.mainModel } : {}),
    ...(input.fastModel ? { fastModel: input.fastModel } : {}),
    ...(input.judgeModel ? { judgeModel: input.judgeModel } : {}),
    ...(input.chatModel && input.chatModel !== input.mainModel ? { chatModel: input.chatModel } : {}),
    ...(input.allowedModels ? { allowedModels: input.allowedModels } : {}),
    supportsStructuredOutputs: input.supportsStructuredOutputs,
  }
}

const HEALTHY = { state: 'healthy' as const, failures: 0 }

const toPublic = (credential: StoredAiCredential, health?: ChannelHealth, capabilities?: ModelCapabilityRegistry): AiCredential => ({
  id: credential.id,
  capability: credential.capability,
  provider: credential.provider,
  label: credential.label,
  state: credential.state,
  keyPreview: credential.currentVersion.keyPreview,
  verificationStatus: credential.currentVersion.verificationStatus,
  ...(credential.currentVersion.lastVerifiedAt ? { lastVerifiedAt: credential.currentVersion.lastVerifiedAt } : {}),
  ...(credential.currentVersion.lastErrorCode ? { lastErrorCode: credential.currentVersion.lastErrorCode } : {}),
  ...(credential.currentVersion.lastUsedAt ? { lastUsedAt: credential.currentVersion.lastUsedAt } : {}),
  providerConfig: credential.currentVersion.providerConfig,
  ...(credential.bundleId ? { bundleId: credential.bundleId } : {}),
  weight: credential.weight,
  health: health ? healthView(health.snapshot(accountRouteId(credential.id))) : HEALTHY,
  ...(credential.currentVersion.revokedAt ? { revoked: true } : {}),
  limits: credential.capability === 'llm' ? credential.limits ?? {} : {},
  detected: credential.capability === 'llm' ? capabilities?.list(accountRouteId(credential.id)).slice(0, 16) ?? [] : [],
  createdAt: credential.createdAt,
  updatedAt: credential.updatedAt,
})

const toSetting = (capability: AiCapability, stored?: { source: 'system' | 'user'; revision: number }): AiCapabilitySetting =>
  ({ capability, source: stored?.source ?? 'system', revision: stored?.revision ?? 0 })

export class AiCredentialsService {
  readonly #reportedSuccessAt = new Map<string, number>()

  constructor(
    private readonly repository: AiCredentialsRepository,
    private readonly secretBox: SecretBox,
    private readonly platformSettings: PlatformSettingsService,
    private readonly transport: CredentialHttpTransport,
    private readonly validateEndpoint: EndpointValidator = async (url) => {
      await resolveCredentialEndpoint(url)
    },
    /** The router's live view, shown beside each connection; absent in tests that do not route. */
    private readonly health?: ChannelHealth,
    /** What each connection's upstream proved about its models. */
    private readonly capabilities?: ModelCapabilityRegistry,
  ) {}

  async overview(actor: AuthActor): Promise<AiCredentialOverview> {
    this.platformSettings.assertFeatureEnabled()
    const [credentials, storedSettings, platform] = await Promise.all([
      this.repository.list(actor.accountId),
      this.repository.listSettings(actor.accountId),
      this.platformSettings.getPublicSettings(),
    ])
    const settingsByCapability = new Map(storedSettings.map((setting) => [setting.capability, setting]))
    await this.capabilities?.preload(credentials.filter(item => item.capability === 'llm').map(item => accountRouteId(item.id)))
    return {
      items: credentials.map((credential) => toPublic(credential, this.health, this.capabilities)),
      settings: capabilities.map((capability) => toSetting(capability, settingsByCapability.get(capability))),
      platform,
    }
  }

  async create(actor: AuthActor, raw: CreateAiCredentialInput, client: RequestClientContext = {}): Promise<AiCredential> {
    this.platformSettings.assertFeatureEnabled()
    const input = CreateAiCredentialSchema.parse(raw)
    await this.validateVersionInput(input)
    const credentialId = createId('ai_credential')
    const versionId = createId('ai_credential_version')
    const now = nowIso()
    const version = this.createVersion(actor.accountId, credentialId, versionId, input, now)
    const audit = this.audit(actor, client, {
      action: 'credential.create',
      credentialId,
      credentialVersionId: versionId,
      metadata: { activate: input.activate, capability: input.capability, provider: input.provider },
      now,
    })
    const created = await this.repository.create({
      credential: {
        id: credentialId,
        accountId: actor.accountId,
        capability: input.capability,
        provider: input.provider,
        label: input.label,
        currentVersionId: versionId,
        state: 'active',
        weight: input.weight ?? DEFAULT_ROUTE_WEIGHT,
        limits: input.capability === 'llm' ? input.limits ?? {} : {},
        createdAt: now,
        updatedAt: now,
      },
      version,
      activate: input.activate,
      audit,
    })
    return toPublic(created, this.health, this.capabilities)
  }

  async update(
    actor: AuthActor,
    credentialId: string,
    raw: UpdateAiCredentialInput,
    client: RequestClientContext = {},
  ): Promise<AiCredential> {
    this.platformSettings.assertFeatureEnabled()
    const input = UpdateAiCredentialSchema.parse(raw)
    const current = await this.requireCredential(actor.accountId, credentialId)
    let version: StoredAiCredentialVersion | undefined
    if (input.newVersion) {
      const config = current.currentVersion.providerConfig
      // A connection belongs to one upstream for life, like a platform channel: another one is another connection.
      const upstream = config.provider === 'openai_compatible' ? undefined : effectiveUpstream(config.provider, config.upstream, current.currentVersion.baseUrl)
      const nextUpstream = input.newVersion.provider === 'openai_compatible' ? undefined : input.newVersion.upstream
      if (input.newVersion.capability !== current.capability || input.newVersion.provider !== current.provider || upstream !== nextUpstream) {
        throw credentialError.providerMismatch()
      }
      const next = await this.withKey(actor.accountId, current, input.newVersion)
      await this.validateVersionInput(next)
      const versionId = createId('ai_credential_version')
      version = this.createVersion(actor.accountId, credentialId, versionId, next, nowIso())
    }
    const now = nowIso()
    const updated = await this.repository.rotate({
      accountId: actor.accountId,
      credentialId,
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.weight !== undefined ? { weight: input.weight } : {}),
      ...(input.limits !== undefined && current.capability === 'llm' ? { limits: input.limits ?? {} } : {}),
      ...(version ? { version } : {}),
      audit: this.audit(actor, client, {
        action: version ? 'credential.rotate' : input.label !== undefined ? 'credential.label_update'
          : input.limits !== undefined || input.resetDetected ? 'credential.limits_update' : 'credential.split_update',
        credentialId,
        ...(version ? { credentialVersionId: version.id } : {}),
        metadata: { capability: current.capability, provider: current.provider },
        now,
      }),
    })
    if (!updated) throw credentialError.notFound()
    // A new address or model may accept more than the old one proved; so may an explicit reset.
    if (input.resetDetected || version) await this.capabilities?.forget(accountRouteId(credentialId))
    return toPublic(updated, this.health, this.capabilities)
  }

  /**
   * Chooses the platform or the account's own connections for a capability, optionally
   * re-balancing those connections in the same save.
   */
  async updateSetting(
    actor: AuthActor,
    capability: AiCapability,
    selection: AiCapabilitySelection & { weights?: Record<string, number> },
    expectedRevision: number,
    client: RequestClientContext = {},
  ): Promise<AiCapabilitySetting> {
    this.platformSettings.assertFeatureEnabled()
    if (selection.source === 'system') await this.platformSettings.assertOutboundAllowed()
    const now = nowIso()
    const result = await this.repository.updateSetting({
      accountId: actor.accountId,
      capability,
      source: selection.source,
      ...(selection.weights ? { weights: selection.weights } : {}),
      expectedRevision,
      audit: this.audit(actor, client, {
        action: selection.weights ? 'credential.split_update' : 'credential.activate',
        metadata: { capability, source: selection.source, ...(selection.weights ? { weights: selection.weights } : {}) },
        now,
      }),
    })
    if (result.status === 'conflict') throw credentialError.settingConflict()
    if (result.status === 'empty_pool') throw credentialError.missing()
    if (result.status === 'unknown_credential') throw credentialError.notFound()
    return toSetting(capability, result.setting)
  }

  /**
   * Pauses a connection: it leaves its capability's pool and keeps its key, so enabling it again
   * is one click. The last usable connection may be paused too; its capability then has none
   * until one is enabled, unless `replacement: { source: 'system' }` switches it to the platform.
   */
  async retire(
    actor: AuthActor,
    credentialId: string,
    replacement: AiCapabilitySelection | undefined,
    client: RequestClientContext = {},
  ): Promise<AiCredential> {
    this.platformSettings.assertFeatureEnabled()
    const current = await this.requireCredential(actor.accountId, credentialId)
    const switchToSystem = replacement?.source === 'system'
    if (switchToSystem) await this.platformSettings.assertOutboundAllowed()
    const now = nowIso()
    const retired = await this.repository.retire({
      accountId: actor.accountId,
      capability: current.capability,
      credentialId,
      switchToSystem,
      audit: this.audit(actor, client, {
        action: 'credential.retire',
        credentialId,
        metadata: { capability: current.capability, replacementSource: replacement?.source ?? 'none' },
        now,
      }),
    })
    if (!retired) throw credentialError.notFound()
    return toPublic(retired, this.health, this.capabilities)
  }

  /** Brings a retired connection back into its capability's pool. */
  async restore(actor: AuthActor, credentialId: string, client: RequestClientContext = {}): Promise<AiCredential> {
    this.platformSettings.assertFeatureEnabled()
    const current = await this.requireCredential(actor.accountId, credentialId)
    const restored = await this.repository.restore({
      accountId: actor.accountId,
      credentialId,
      audit: this.audit(actor, client, {
        action: 'credential.restore',
        credentialId,
        metadata: { capability: current.capability },
        now: nowIso(),
      }),
    })
    if (!restored) throw credentialError.notFound()
    return toPublic(restored, this.health, this.capabilities)
  }

  async delete(actor: AuthActor, credentialId: string, client: RequestClientContext = {}): Promise<void> {
    this.platformSettings.assertFeatureEnabled()
    const current = await this.requireCredential(actor.accountId, credentialId)
    const result = await this.repository.delete({
      accountId: actor.accountId, capability: current.capability, credentialId,
      audit: this.audit(actor, client, {
        action: 'credential.delete', credentialId,
        metadata: { capability: current.capability, provider: current.provider }, now: nowIso(),
      }),
    })
    if (result === 'selected') throw credentialError.activeDelete()
    if (result === 'not_found') throw credentialError.notFound()
  }

  async revoke(actor: AuthActor, credentialId: string, reason?: string, client: RequestClientContext = {}): Promise<AiCredential> {
    this.platformSettings.assertFeatureEnabled()
    const current = await this.requireCredential(actor.accountId, credentialId)
    const now = nowIso()
    const revoked = await this.repository.revokeCurrent({
      accountId: actor.accountId,
      credentialId,
      credentialVersionId: current.currentVersionId,
      now,
      audit: this.audit(actor, client, {
        action: 'credential.revoke',
        credentialId,
        credentialVersionId: current.currentVersionId,
        metadata: { capability: current.capability, hasReason: Boolean(reason) },
        now,
      }),
    })
    if (!revoked) throw credentialError.settingConflict()
    return toPublic(revoked, this.health, this.capabilities)
  }

  async verify(actor: AuthActor, credentialId: string, client: RequestClientContext = {}): Promise<{
    credential: AiCredential
    discoveredModels: string[]
  }> {
    this.platformSettings.assertFeatureEnabled()
    const current = await this.requireCredential(actor.accountId, credentialId)
    // A revoked key is void whatever its upstream says: testing it asks for nothing and says so.
    if (current.currentVersion.revokedAt) throw credentialError.revokedKey()
    const now = nowIso()
    const auditId = createId('ai_audit')
    const reserved = await this.repository.reserveVerificationAttempt({
      audit: {
        ...this.audit(actor, client, {
          action: 'credential.verify',
          credentialId,
          credentialVersionId: current.currentVersionId,
          outcome: 'failed',
          metadata: {
            capability: current.capability,
            errorCode: 'AI_PROVIDER_VERIFICATION_INTERRUPTED',
            provider: current.provider,
          },
          now,
        }),
        id: auditId,
      },
      limit: VERIFICATION_ATTEMPT_LIMIT,
      since: new Date(Date.now() - VERIFICATION_WINDOW_MS).toISOString(),
    })
    if (!reserved) {
      throw credentialError.verificationRateLimited()
    }
    const config = current.currentVersion.providerConfig
    // Verify against the endpoint the credential will actually use: a relay that rejects the key
    // must fail here, and a credential proven against the official API says nothing about it.
    const apiKey = this.secretBox.open(
      current.currentVersion.sealedSecret,
      credentialSecretAad(actor.accountId, credentialId, current.currentVersion.id),
    )
    const upstream = config.provider === 'openai_compatible' ? undefined : effectiveUpstream(config.provider, config.upstream, current.currentVersion.baseUrl)
    const format = upstream ? apiFormatOf(upstream, config.provider) : undefined
    const probe = config.provider === 'openai_compatible'
      ? await probeConnection(this.transport, { format: 'openai_compatible', apiKey, ...(current.currentVersion.baseUrl ? { baseUrl: current.currentVersion.baseUrl } : {}) })
      : upstream && format
        ? await probeMediaAddresses(this.transport, {
            format, apiKey, capability: config.capability, ...(config.endpoints ? { endpoints: config.endpoints } : {}),
            // Only the sites this connection's models use: an image key is not tested on a video host.
            addresses: mediaProbeAddresses(upstream, config.provider, {
              baseUrl: current.currentVersion.baseUrl, siteUrls: config.siteUrls,
              models: config.allowedModels.length ? config.allowedModels : integratedMediaModels(config.provider, config.capability).map(item => item.model),
            }),
          })
        : { ok: false, errorCode: 'AI_CREDENTIAL_PROVIDER_MISMATCH', discoveredModels: [], latencyMs: 0 }
    const succeeded = probe.ok
    const errorCode = probe.errorCode
    const discoveredModels = probe.discoveredModels
    if (succeeded) await this.repository.markVersionSuccess(current.currentVersionId, now)
    // Only a rejected key locks the credential. A 403 can mean an unpaid account or a regional
    // restriction that the provider-side fix clears, so it is reported without blocking use.
    else if (errorCode === 'AI_PROVIDER_AUTH_FAILED') {
      await this.repository.markVersionAuthFailure(current.currentVersionId, errorCode, now)
    } else {
      // Also keeps AI_PROVIDER_MODELS_UNLISTED as a note, which the first successful call clears.
      await this.repository.markVersionVerificationFailure(
        current.currentVersionId,
        errorCode ?? 'AI_PROVIDER_UNAVAILABLE',
        now,
      )
    }
    await this.repository.completeVerificationAttempt({
      accountId: actor.accountId,
      auditId,
      outcome: succeeded ? 'succeeded' : 'failed',
      metadata: {
        capability: current.capability, errorCode: errorCode ?? null, provider: current.provider,
        probe: { latencyMs: probe.latencyMs, ...('diagnostics' in probe ? probe.diagnostics : {}) },
      },
    })
    // A passing test is a success the router should hear about at once, not after its cooldown.
    if (succeeded) this.health?.reportSuccess(accountRouteId(credentialId))
    return {
      credential: toPublic(await this.requireCredential(actor.accountId, credentialId), this.health, this.capabilities),
      discoveredModels,
    }
  }

  reportSuccess(versionId: string): Promise<void> {
    const now = Date.now()
    const reportedAt = this.#reportedSuccessAt.get(versionId)
    if (reportedAt !== undefined && now - reportedAt < SUCCESS_REPORT_INTERVAL_MS) return Promise.resolve()
    if (this.#reportedSuccessAt.size >= SUCCESS_REPORT_MAX_TRACKED) this.#reportedSuccessAt.clear()
    this.#reportedSuccessAt.set(versionId, now)
    return this.repository.markVersionSuccess(versionId, nowIso()).catch((error: unknown) => {
      this.#reportedSuccessAt.delete(versionId)
      throw error
    })
  }

  reportAuthFailure(versionId: string, errorCode: string): Promise<void> {
    // The next success must restore the verified state at once.
    this.#reportedSuccessAt.delete(versionId)
    return this.repository.markVersionAuthFailure(versionId, errorCode, nowIso())
  }

  /**
   * Shows the failure on the connection without retiring the key: the next real success clears
   * it. Used for a wrong address, which the author fixes in place.
   */
  reportFailure(versionId: string, errorCode: string): Promise<void> {
    this.#reportedSuccessAt.delete(versionId)
    return this.repository.markVersionVerificationFailure(versionId, errorCode, nowIso())
  }

  /**
   * A version sent without its key keeps the saved one, but only to the addresses it already went
   * to: changing models, names or helpers needs no key, pointing it at a new server does.
   */
  private async withKey(accountId: string, current: StoredAiCredential, next: AiCredentialVersionUpdate): Promise<AiCredentialVersionInput> {
    if (next.apiKey) return next as AiCredentialVersionInput
    const saved = current.currentVersion
    const addressOf = (config: AiCredentialPublicProviderConfig, baseUrl: string | undefined) => JSON.stringify({
      baseUrl: (baseUrl ?? config.baseUrl ?? '').replace(/\/+$/, ''),
      ...(config.provider === 'openai_compatible' ? {} : { siteUrls: config.siteUrls ?? {}, endpoints: config.endpoints ?? {} }),
    })
    const proposed = { ...next, apiKey: '' } as AiCredentialVersionInput
    if (addressOf(publicConfigFromInput(proposed), proposed.baseUrl) !== addressOf(saved.providerConfig, saved.baseUrl)) throw credentialError.keyRequired()
    return { ...next, apiKey: this.secretBox.open(saved.sealedSecret, credentialSecretAad(accountId, current.id, saved.id)) } as AiCredentialVersionInput
  }

  private createVersion(
    accountId: string,
    credentialId: string,
    versionId: string,
    input: AiCredentialVersionInput,
    now: string,
  ): StoredAiCredentialVersion {
    const sealedSecret = this.secretBox.seal(input.apiKey, credentialSecretAad(accountId, credentialId, versionId))
    return {
      id: versionId,
      accountId,
      credentialId,
      ...(input.baseUrl ? { baseUrl: input.baseUrl } : {}),
      sealedSecret,
      keyPreview: `…${input.apiKey.slice(-4)}`,
      providerConfig: publicConfigFromInput(input),
      verificationStatus: 'unverified',
      createdAt: now,
    }
  }

  private async validateVersionInput(input: AiCredentialVersionInput): Promise<void> {
    // A media credential may name a relay instead of the official endpoint; it goes through the
    // same public-address check as a custom LLM endpoint, and the request path pins the addresses.
    if (input.baseUrl) await this.validateEndpoint(input.baseUrl)
    if (input.provider === 'openai_compatible') return
    // A changed site address is typed by a person too: the same check, and requests pin it.
    for (const url of Object.values(siteUrlsField(input).siteUrls ?? {})) await this.validateEndpoint(url)
    // Custom paths only redirect requests on a relay's own host; the official API needs none.
    if (Object.keys(endpointsField(input)).length && !upstreamBaseUrl(input.upstream, input.provider, input.baseUrl)) {
      throw credentialError.endpointPathsWithoutAddress()
    }
  }

  /**
   * One all-in-one relay key (蘑菇云) opening a connection per chosen use and model family, all at
   * once. They share a bundle id and are shown and managed as one.
   */
  async createBundle(actor: AuthActor, raw: CreateAiCredentialBundleInput, client: RequestClientContext = {}): Promise<AiCredential[]> {
    this.platformSettings.assertFeatureEnabled()
    const input = CreateAiCredentialBundleSchema.parse(raw)
    const bundleId = createId('ai_bundle')
    const now = nowIso()
    const plans = bundlePlan(input.upstream, input.uses, input.siteUrls, input.llm?.baseUrl)
    await this.validateBundleAddresses(input.upstream, plans, input.llm?.baseUrl)
    const created = await this.repository.createMany(plans.map((plan) => {
      const credentialId = createId('ai_credential')
      const versionId = createId('ai_credential_version')
      const version = this.bundleVersionInput(input.upstream, plan, input.apiKey, plan.modelAliases, input.llm)
      return {
        credential: {
          id: credentialId, accountId: actor.accountId, capability: version.capability, provider: version.provider, bundleId,
          label: input.label ?? AI_UPSTREAM_DEFINITIONS[input.upstream].id, currentVersionId: versionId, state: 'active' as const,
          weight: DEFAULT_ROUTE_WEIGHT, limits: {}, createdAt: now, updatedAt: now,
        },
        version: this.createVersion(actor.accountId, credentialId, versionId, version, now),
        activate: input.activate,
        audit: this.audit(actor, client, {
          action: 'credential.create', credentialId, credentialVersionId: versionId, now,
          metadata: { activate: input.activate, capability: version.capability, provider: version.provider, upstream: input.upstream, bundleId },
        }),
      }
    }))
    return created.map((credential) => toPublic(credential, this.health, this.capabilities))
  }

  /**
   * Changes a bundle. A saved key is reused wherever the connection keeps the relay's own
   * addresses; an address someone typed needs the key again, so a saved key never follows a new
   * address unasked. A use left out is archived, a new one opened.
   */
  async updateBundle(actor: AuthActor, bundleId: string, raw: UpdateAiCredentialBundle, client: RequestClientContext = {}): Promise<AiCredential[]> {
    this.platformSettings.assertFeatureEnabled()
    const input = UpdateAiCredentialBundleSchema.parse(raw)
    const current = (await this.repository.list(actor.accountId)).filter((credential) => credential.bundleId === bundleId && credential.state !== 'deleted')
    const upstream = current.map((credential) => credential.currentVersion.providerConfig.upstream).find((value): value is AiUpstream => Boolean(value))
    if (!current.length || !upstream) throw credentialError.notFound()
    const memberOf = (credential: StoredAiCredential) => {
      const config = credential.currentVersion.providerConfig
      return bundleMemberOf(upstream, config.provider === 'openai_compatible' ? 'llm' : config.provider, credential.capability)
    }
    const active = current.filter((credential) => credential.state === 'active')
    const uses = input.uses ?? [...new Set(active.map((credential) => memberOf(credential)?.use).filter((use): use is BundleUse => Boolean(use)))]
    const savedLlm = active.map((credential) => credential.currentVersion.providerConfig).find((config) => config.provider === 'openai_compatible')
    const llm: AiCredentialBundleLlm | undefined = input.llm ?? (savedLlm?.provider === 'openai_compatible' ? {
      baseUrl: savedLlm.baseUrl, mainModel: savedLlm.mainModel,
      ...(savedLlm.fastModel ? { fastModel: savedLlm.fastModel } : {}), ...(savedLlm.judgeModel ? { judgeModel: savedLlm.judgeModel } : {}),
      chatModel: savedLlm.chatModel,
      ...(savedLlm.allowedModels ? { allowedModels: savedLlm.allowedModels } : {}),
    } : undefined)
    const savedSites = Object.assign({}, ...active.map((credential) => {
      const config = credential.currentVersion.providerConfig
      return config.provider === 'openai_compatible' ? {} : config.siteUrls ?? {}
    }))
    const plans = bundlePlan(upstream, uses, input.siteUrls ?? savedSites, llm?.baseUrl)
    await this.validateBundleAddresses(upstream, plans, llm?.baseUrl)
    const now = nowIso()
    const label = input.label ?? current[0]!.label
    const rotations = []
    const creations = []
    for (const plan of plans) {
      const existing = current.find((credential) => {
        const member = memberOf(credential)
        return member?.family === plan.member.family && member.capability === plan.member.capability
      })
      const given = input.apiKey
      const config = existing?.currentVersion.providerConfig
      const aliases = config && config.provider !== 'openai_compatible' ? config.modelAliases ?? {} : plan.modelAliases
      const next = (key: string) => this.bundleVersionInput(upstream, plan, key, aliases, llm)
      const changed = !existing || Boolean(given) || JSON.stringify(this.publicOf(next('placeholder-key'))) !== JSON.stringify(this.comparable(config!))
      if (!changed && existing && existing.state === 'active') {
        if (label !== existing.label) rotations.push({ accountId: actor.accountId, credentialId: existing.id, label, audit: this.audit(actor, client, { action: 'credential.label_update', credentialId: existing.id, now, metadata: { bundleId } }) })
        continue
      }
      // A typed address takes the key from the person; the relay's own may keep the saved one.
      const key = given ?? (plan.typedAddress ? undefined : this.savedBundleKey(actor.accountId, plan, current, memberOf))
      if (!key) throw credentialError.keyRequired()
      const version = next(key)
      if (existing) {
        const versionId = createId('ai_credential_version')
        rotations.push({
          accountId: actor.accountId, credentialId: existing.id, label,
          version: this.createVersion(actor.accountId, existing.id, versionId, version, now),
          audit: this.audit(actor, client, { action: 'credential.rotate', credentialId: existing.id, credentialVersionId: versionId, now, metadata: { bundleId, upstream } }),
        })
      } else {
        const credentialId = createId('ai_credential')
        const versionId = createId('ai_credential_version')
        creations.push({
          credential: {
            id: credentialId, accountId: actor.accountId, capability: version.capability, provider: version.provider, bundleId,
            label, currentVersionId: versionId, state: 'active' as const, weight: DEFAULT_ROUTE_WEIGHT, limits: {}, createdAt: now, updatedAt: now,
          },
          version: this.createVersion(actor.accountId, credentialId, versionId, version, now),
          activate: false,
          audit: this.audit(actor, client, { action: 'credential.create', credentialId, credentialVersionId: versionId, now, metadata: { bundleId, upstream, capability: version.capability, provider: version.provider } }),
        })
      }
    }
    if (rotations.length) await this.repository.rotateMany(rotations)
    if (creations.length) await this.repository.createMany(creations)
    // Uses left out are archived, never deleted: their keys and history stay restorable. The last
    // connection of a use the account relies on hands that use back to the platform, when the
    // platform serves; otherwise the use is left without a connection, as pausing one would.
    const handBack = await this.platformSettings.assertOutboundAllowed().then(() => true, () => false)
    for (const credential of active) {
      const member = memberOf(credential)
      if (!member || uses.includes(member.use)) continue
      await this.retire(actor, credential.id, handBack ? { source: 'system' } : undefined, client)
    }
    return (await this.repository.list(actor.accountId))
      .filter((credential) => credential.bundleId === bundleId && credential.state !== 'deleted')
      .map((credential) => toPublic(credential, this.health, this.capabilities))
  }

  /** The models a relay lists for a key, to pick a bundle's language model from. */
  async discoverModels(actor: AuthActor, raw: DiscoverUpstreamModels): Promise<{ models: string[]; errorCode?: string }> {
    this.platformSettings.assertFeatureEnabled()
    const input = DiscoverUpstreamModelsSchema.parse(raw)
    const address = bundleLlmAddress(input.upstream, input.baseUrl)
    if (!address.baseUrl) return { models: [], errorCode: 'AI_PROVIDER_MODELS_UNLISTED' }
    if (address.typed) await this.validateEndpoint(address.baseUrl)
    let apiKey = input.apiKey
    if (!apiKey && input.bundleId) {
      const saved = (await this.repository.list(actor.accountId)).filter((credential) => credential.bundleId === input.bundleId && credential.state === 'active')
      const source = saved.find((credential) => credential.capability === 'llm') ?? saved[0]
      // A saved key only goes to the relay's own address.
      if (source && !address.typed) apiKey = this.openSecret(actor.accountId, source)
    }
    if (!apiKey) throw credentialError.keyRequired()
    return listUpstreamModels(this.transport, address.baseUrl, apiKey)
  }

  private bundleVersionInput(upstream: AiUpstream, plan: BundleMemberPlan, apiKey: string, modelAliases: Record<string, string>, llm: AiCredentialBundleLlm | undefined): AiCredentialVersionInput {
    if (plan.member.family === 'llm') {
      return AiCredentialVersionInputSchema.parse({
        provider: 'openai_compatible', capability: 'llm', upstream, apiKey,
        baseUrl: bundleLlmAddress(upstream, llm?.baseUrl).baseUrl,
        ...(llm?.mainModel ? { mainModel: llm.mainModel } : {}),
        ...(llm?.chatModel ? { chatModel: llm.chatModel } : {}),
        ...(llm?.fastModel ? { fastModel: llm.fastModel } : {}), ...(llm?.judgeModel ? { judgeModel: llm.judgeModel } : {}),
        ...(llm?.allowedModels ? { allowedModels: llm.allowedModels } : {}),
        supportsStructuredOutputs: true,
      })
    }
    return AiCredentialVersionInputSchema.parse({
      provider: plan.member.family, capability: plan.member.capability, upstream, apiKey,
      allowedModels: [], modelAliases, ...(Object.keys(plan.siteUrls).length ? { siteUrls: plan.siteUrls } : {}),
    })
  }

  /** A version input as its saved public config reads, for comparison. */
  private publicOf(input: AiCredentialVersionInput): AiCredentialPublicProviderConfig {
    return this.comparable(publicConfigFromInput(input))
  }

  private comparable(config: AiCredentialPublicProviderConfig): AiCredentialPublicProviderConfig {
    return AiCredentialPublicProviderConfigSchema.parse(config)
  }

  /** The bundle's saved key, from the same use where one was ever given its own. */
  private savedBundleKey(accountId: string, plan: BundleMemberPlan, current: StoredAiCredential[], memberOf: (credential: StoredAiCredential) => { use: BundleUse } | undefined): string | undefined {
    const source = current.find((credential) => credential.state === 'active' && memberOf(credential)?.use === plan.member.use)
      ?? current.find((credential) => credential.state === 'active')
    return source ? this.openSecret(accountId, source) : undefined
  }

  private openSecret(accountId: string, credential: StoredAiCredential): string {
    return this.secretBox.open(credential.currentVersion.sealedSecret, credentialSecretAad(accountId, credential.id, credential.currentVersion.id))
  }

  /** Every address a person typed passes the same public-address check as any personal endpoint. */
  private async validateBundleAddresses(upstream: AiUpstream, plans: BundleMemberPlan[], llmBaseUrl: string | undefined): Promise<void> {
    for (const plan of plans) for (const url of Object.values(plan.siteUrls)) await this.validateEndpoint(url)
    const llm = bundleLlmAddress(upstream, llmBaseUrl)
    if (llm.typed && plans.some((plan) => plan.member.family === 'llm')) await this.validateEndpoint(llm.baseUrl)
  }

  private async requireCredential(accountId: string, credentialId: string): Promise<StoredAiCredential> {
    const credential = await this.repository.findById(accountId, credentialId)
    if (!credential) throw credentialError.notFound()
    return credential
  }

  private audit(
    actor: AuthActor,
    client: RequestClientContext,
    input: {
      action: CredentialAuditInput['action']
      credentialId?: string
      credentialVersionId?: string
      metadata: Record<string, unknown>
      now: string
      outcome?: 'succeeded' | 'failed'
    },
  ): CredentialAuditInput {
    return {
      id: createId('ai_audit'),
      accountId: actor.accountId,
      actorUserId: actor.userId,
      action: input.action,
      ...(input.credentialId ? { credentialId: input.credentialId } : {}),
      ...(input.credentialVersionId ? { credentialVersionId: input.credentialVersionId } : {}),
      outcome: input.outcome ?? 'succeeded',
      ...(client.ipAddress ? { requestIp: client.ipAddress } : {}),
      ...(client.userAgent ? { userAgent: client.userAgent } : {}),
      metadata: input.metadata,
      createdAt: input.now,
    }
  }
}
