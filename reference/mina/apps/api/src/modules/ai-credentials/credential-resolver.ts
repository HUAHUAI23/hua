/**
 * Resolves which pool serves an account's capability: the platform's, or every usable connection
 * the account saved for it. Ownership is checked before anything is decrypted, and a key is only
 * decrypted for the connection a request actually tries.
 */
import type {
  AiCapability,
  AiCredentialProvider,
  AiCredentialPublicProviderConfig,
  BillingMode,
  CredentialSource,
} from '@mina/contracts/modules/ai-credentials'
import { effectiveUpstream, upstreamServes, type AiUpstream } from '@mina/contracts/schemas/ai-upstreams'
import type { ModelEndpointLimits } from '@mina/contracts/schemas/model-call'

import { credentialSecretAad, type SecretBox } from '../../lib/crypto/secret-box'
import type { AiCredentialsRepository, StoredAiCredential } from './ai-credentials.repository'
import { credentialError } from './credential-errors'
import type { PlatformSettingsService } from './platform-settings.service'

export type ResolvedProviderCredential =
  | {
      source: 'system'
      billingMode: 'platform_credit'
      capability: AiCapability
      provider?: AiCredentialProvider
    }
  | ResolvedUserCredential

export interface ResolvedUserCredential {
  source: 'user'
  billingMode: 'byok'
  accountId: string
  credentialId: string
  credentialVersionId: string
  capability: AiCapability
  provider: AiCredentialProvider
  apiKey: string
  baseUrl?: string
  providerConfig: AiCredentialPublicProviderConfig
}

/** One connection of an account pool. Its key stays sealed until `open` is called. */
export interface UserPoolMember {
  credentialId: string
  credentialVersionId: string
  /** The account's own name for the connection, shown when it fails. */
  label?: string
  provider: AiCredentialProvider
  weight: number
  providerConfig: AiCredentialPublicProviderConfig
  /** Language connections: what the author said about the model. */
  limits?: ModelEndpointLimits
  open(): ResolvedUserCredential
}

export type ActiveBinding =
  | { source: 'system'; billingMode: 'platform_credit' }
  | { source: 'user'; billingMode: 'byok'; members: UserPoolMember[] }

export interface CapabilityBinding {
  capability: AiCapability
  source: CredentialSource
  billingMode: BillingMode
  /** The account's usable connections; empty for the platform pool. */
  members: CapabilityBindingMember[]
  usable: boolean
  errorCode?: string
}

/** What a pool member serves: its provider, the upstream it goes through and the models it allows. */
export interface CapabilityBindingMember {
  credentialId: string
  provider: AiCredentialProvider
  /** Relays may offer only part of a provider family or language-model catalogue. */
  upstream?: AiUpstream
  allowedModels?: string[]
}

/**
 * A member serves a model when it speaks the model's provider, its upstream offers the model and
 * it does not exclude it. An empty allow-list means every model the upstream offers.
 */
export const memberServes = (member: CapabilityBindingMember, provider?: string, model?: string): boolean => {
  if (provider !== undefined && member.provider !== provider) return false
  if (model === undefined || member.allowedModels === undefined) return true
  if (member.upstream && !upstreamServes(member.upstream, member.provider, model)) return false
  return member.allowedModels.length === 0 || member.allowedModels.includes(model)
}

const bindingMember = (credential: { id: string; provider: AiCredentialProvider; providerConfig: AiCredentialPublicProviderConfig; baseUrl?: string | null | undefined }): CapabilityBindingMember => {
  const config = credential.providerConfig
  if (config.provider === 'openai_compatible') return { credentialId: credential.id, provider: credential.provider,
    ...(config.upstream ? { upstream: config.upstream } : {}), allowedModels: config.allowedModels ?? [] }
  const upstream = effectiveUpstream(config.provider, config.upstream, credential.baseUrl ?? config.baseUrl)
  return { credentialId: credential.id, provider: credential.provider, ...(upstream ? { upstream } : {}), allowedModels: config.allowedModels }
}

/** A connection serves a model when it speaks the model's provider, its upstream offers it and it does not exclude it. */
export const credentialServes = (
  credential: { provider: AiCredentialProvider; providerConfig: AiCredentialPublicProviderConfig; baseUrl?: string | null | undefined },
  provider?: string,
  model?: string,
): boolean => memberServes(bindingMember({ id: '', ...credential }), provider, model)

export interface AiCredentialResolver {
  /**
   * The pool new work in this capability goes to. With a provider and model, the account pool is
   * narrowed to the connections that can serve it, and an account pool that cannot is an error.
   */
  resolveActive(input: {
    accountId: string
    capability: AiCapability
    provider?: AiCredentialProvider | string
    model?: string
  }): Promise<ActiveBinding>
  /** The exact version a submitted task or a recorded call used; retired connections still resolve. */
  resolvePinned(input: {
    accountId: string
    capability: AiCapability
    expectedProvider: AiCredentialProvider | string
    credentialVersionId: string
  }): Promise<ResolvedProviderCredential>
  resolveSystem(input: {
    capability: AiCapability
    expectedProvider?: AiCredentialProvider | string
  }): Promise<ResolvedProviderCredential>
  billingMode(accountId: string, capability: AiCapability): Promise<BillingMode>
  describe(accountId: string): Promise<Record<AiCapability, CapabilityBinding>>
}

const assertUsable = (credential: StoredAiCredential, allowRetired: boolean): void => {
  if (credential.state === 'deleted') throw credentialError.revoked()
  if (!allowRetired && credential.state === 'retired') throw credentialError.retired()
  if (credential.currentVersion.revokedAt) throw credentialError.revoked()
  if (credential.currentVersion.verificationStatus === 'invalid') throw credentialError.invalid()
}

const errorCodeOf = (error: unknown, fallback: string): string =>
  error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : fallback

const SYSTEM_BINDING = { source: 'system', billingMode: 'platform_credit' } as const

export class AccountAiCredentialResolver implements AiCredentialResolver {
  constructor(
    private readonly repository: AiCredentialsRepository,
    private readonly secretBox: SecretBox,
    private readonly platformSettings: PlatformSettingsService,
  ) {}

  async resolveActive(input: {
    accountId: string
    capability: AiCapability
    provider?: AiCredentialProvider | string
    model?: string
  }): Promise<ActiveBinding> {
    if (!this.platformSettings.isFeatureEnabled()) {
      await this.platformSettings.assertOutboundAllowed()
      return SYSTEM_BINDING
    }
    const { setting, members } = await this.repository.getPool(input.accountId, input.capability)
    if (!setting || setting.source === 'system') {
      await this.platformSettings.assertOutboundAllowed()
      return SYSTEM_BINDING
    }
    if (!members.length) throw credentialError.missing()
    const serves = (member: StoredAiCredential, provider?: string, model?: string) =>
      credentialServes({ provider: member.provider, providerConfig: member.currentVersion.providerConfig, baseUrl: member.currentVersion.baseUrl }, provider, model)
    const serving = members.filter((member) => serves(member, input.provider, input.model))
    if (!serving.length) {
      throw input.model !== undefined && members.some((member) => serves(member, input.provider))
        ? credentialError.modelMismatch()
        : credentialError.providerMismatch()
    }
    return { source: 'user', billingMode: 'byok', members: serving.map((member) => this.member(member)) }
  }

  async resolvePinned(input: {
    accountId: string
    capability: AiCapability
    expectedProvider: AiCredentialProvider | string
    credentialVersionId: string
  }): Promise<ResolvedProviderCredential> {
    const credential = await this.repository.findPinned({
      accountId: input.accountId,
      capability: input.capability,
      provider: input.expectedProvider as AiCredentialProvider,
      versionId: input.credentialVersionId,
    })
    if (!credential) throw credentialError.missing()
    if (credential.provider !== input.expectedProvider) throw credentialError.providerMismatch()
    assertUsable(credential, true)
    return this.open(credential)
  }

  async resolveSystem(input: {
    capability: AiCapability
    expectedProvider?: AiCredentialProvider | string
  }): Promise<ResolvedProviderCredential> {
    await this.platformSettings.assertOutboundAllowed()
    return {
      source: 'system',
      billingMode: 'platform_credit',
      capability: input.capability,
      ...(input.expectedProvider ? { provider: input.expectedProvider as AiCredentialProvider } : {}),
    }
  }

  async billingMode(accountId: string, capability: AiCapability): Promise<BillingMode> {
    return (await this.resolveActive({ accountId, capability })).billingMode
  }

  async describe(accountId: string): Promise<Record<AiCapability, CapabilityBinding>> {
    const capabilities: AiCapability[] = ['image', 'video', 'llm']
    if (!this.platformSettings.isFeatureEnabled()) {
      let usable = true
      let errorCode: string | undefined
      try {
        await this.platformSettings.assertOutboundAllowed()
      } catch (error) {
        usable = false
        errorCode = errorCodeOf(error, 'AI_SYSTEM_CREDENTIALS_DISABLED')
      }
      const binding = (capability: AiCapability): CapabilityBinding => ({
        capability,
        source: 'system',
        billingMode: 'platform_credit',
        members: [],
        usable,
        ...(errorCode ? { errorCode } : {}),
      })
      return { image: binding('image'), video: binding('video'), llm: binding('llm') }
    }
    const items = await Promise.all(capabilities.map(async (capability): Promise<CapabilityBinding> => {
      let source: CredentialSource = 'system'
      try {
        const { setting, members } = await this.repository.getPool(accountId, capability)
        source = setting?.source ?? 'system'
        if (source === 'system') {
          await this.platformSettings.assertOutboundAllowed()
          return { capability, source, billingMode: 'platform_credit', members: [], usable: true }
        }
        if (!members.length) throw credentialError.missing()
        return {
          capability,
          source: 'user',
          billingMode: 'byok',
          members: members.map((member) => bindingMember({
            id: member.id, provider: member.provider,
            providerConfig: member.currentVersion.providerConfig, baseUrl: member.currentVersion.baseUrl,
          })),
          usable: true,
        }
      } catch (error) {
        return {
          capability,
          source,
          billingMode: source === 'system' ? 'platform_credit' : 'byok',
          members: [],
          usable: false,
          errorCode: errorCodeOf(error, 'AI_CREDENTIAL_INVALID'),
        }
      }
    }))
    return Object.fromEntries(items.map((item) => [item.capability, item])) as Record<AiCapability, CapabilityBinding>
  }

  private member(credential: StoredAiCredential): UserPoolMember {
    return {
      credentialId: credential.id,
      credentialVersionId: credential.currentVersionId,
      ...(credential.label?.trim() ? { label: credential.label.trim() } : {}),
      provider: credential.provider,
      weight: credential.weight,
      providerConfig: credential.currentVersion.providerConfig,
      ...(credential.capability === 'llm' && Object.keys(credential.limits ?? {}).length ? { limits: credential.limits } : {}),
      open: () => this.open(credential),
    }
  }

  private open(credential: StoredAiCredential): ResolvedUserCredential {
    const version = credential.currentVersion
    return {
      source: 'user',
      billingMode: 'byok',
      accountId: credential.accountId,
      credentialId: credential.id,
      credentialVersionId: version.id,
      capability: credential.capability,
      provider: credential.provider,
      apiKey: this.secretBox.open(
        version.sealedSecret,
        credentialSecretAad(credential.accountId, credential.id, version.id),
      ),
      ...(version.baseUrl ? { baseUrl: version.baseUrl } : {}),
      providerConfig: version.providerConfig,
    }
  }
}

export class SystemOnlyAiCredentialResolver implements AiCredentialResolver {
  constructor(private readonly platformSettings: PlatformSettingsService) {}

  async resolveActive(): Promise<ActiveBinding> {
    await this.platformSettings.assertOutboundAllowed()
    return SYSTEM_BINDING
  }

  resolvePinned(): Promise<ResolvedProviderCredential> {
    throw credentialError.featureDisabled()
  }

  async resolveSystem(input: { capability: AiCapability; expectedProvider?: string }): Promise<ResolvedProviderCredential> {
    await this.platformSettings.assertOutboundAllowed()
    return {
      source: 'system',
      billingMode: 'platform_credit',
      capability: input.capability,
      ...(input.expectedProvider ? { provider: input.expectedProvider as AiCredentialProvider } : {}),
    }
  }

  async billingMode(): Promise<BillingMode> {
    await this.platformSettings.assertOutboundAllowed()
    return 'platform_credit'
  }

  async describe(): Promise<Record<AiCapability, CapabilityBinding>> {
    await this.platformSettings.assertOutboundAllowed()
    return {
      image: { capability: 'image', source: 'system', billingMode: 'platform_credit', members: [], usable: true },
      video: { capability: 'video', source: 'system', billingMode: 'platform_credit', members: [], usable: true },
      llm: { capability: 'llm', source: 'system', billingMode: 'platform_credit', members: [], usable: true },
    }
  }
}
