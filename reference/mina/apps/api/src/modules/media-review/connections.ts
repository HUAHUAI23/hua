/**
 * Reads the AI connections the review module configures and routes over, from where they are kept:
 * personal connections (ai-credentials) and platform connections (ai-routing). Only identities,
 * upstreams and served models leave here; keys never do.
 */
import { isMediaSystemProvider } from '@mina/contracts/modules/admin'
import type { MediaReviewConnection } from '@mina/contracts/modules/media-review'
import { INTEGRATED_MEDIA_MODELS } from '@mina/contracts/modules/tasks/model-display-names'
import { effectiveUpstream, upstreamBaseUrl, upstreamServes, type AiUpstream } from '@mina/contracts/schemas/ai-upstreams'

import { credentialSecretAad, type SecretBox } from '../../lib/crypto/secret-box'
import type { AiCredentialsRepository } from '../ai-credentials/ai-credentials.repository'
import { credentialServes, type AiCredentialResolver } from '../ai-credentials/credential-resolver'
import type { PlatformChannelDirectory } from '../ai-routing/platform-channel-directory'
import type { SystemProviderSource } from '../system-settings/system-settings.repository'
import type { ReviewConnectionDirectory, BindingOwner } from './bindings.service'
import type { VideoPoolConnection, VideoPoolSource } from './availability.service'
import type { ConnectionKey } from './review-driver'

const VIDEO_MODELS = INTEGRATED_MEDIA_MODELS.filter(item => item.capability === 'video')

export class AiConnectionsForReview implements ReviewConnectionDirectory, VideoPoolSource {
  constructor(private readonly deps: {
    credentials: Pick<AiCredentialsRepository, 'findById'>
    resolver: Pick<AiCredentialResolver, 'resolveActive'>
    channels: Pick<PlatformChannelDirectory, 'channel' | 'candidates'>
    settings: SystemProviderSource
    secretBox: SecretBox
  }) {}

  async upstreamOf(connection: MediaReviewConnection, owner: BindingOwner): Promise<AiUpstream | undefined> {
    if (connection.type === 'account_credential') {
      if (!('accountId' in owner)) return undefined
      const credential = await this.deps.credentials.findById(owner.accountId, connection.id)
      const config = credential?.currentVersion.providerConfig
      if (!credential || credential.state === 'deleted' || credential.capability !== 'video' || !config || config.provider === 'openai_compatible') return undefined
      return effectiveUpstream(config.provider, config.upstream, credential.currentVersion.baseUrl ?? config.baseUrl)
    }
    if ('accountId' in owner) return undefined
    const channel = await this.deps.channels.channel(connection.id)
    return channel ? effectiveUpstream(channel.provider, channel.upstream, channel.baseUrl) : undefined
  }

  async keyOf(connection: MediaReviewConnection, owner: BindingOwner): Promise<ConnectionKey | undefined> {
    // Where its video requests go: the site of the first video model it serves.
    const videoAddress = (upstream: AiUpstream | undefined, provider: string, baseUrl: string | undefined, siteUrls: Readonly<Record<string, string>> | undefined) => {
      const model = upstream ? VIDEO_MODELS.find(item => item.provider === provider && upstreamServes(upstream, provider, item.model))?.model : undefined
      return upstream && model ? upstreamBaseUrl(upstream, provider, baseUrl, model, siteUrls) : undefined
    }
    if (connection.type === 'account_credential') {
      if (!('accountId' in owner)) return undefined
      const credential = await this.deps.credentials.findById(owner.accountId, connection.id)
      const version = credential?.currentVersion
      const config = version?.providerConfig
      if (!credential || credential.state !== 'active' || !version || !config || config.provider === 'openai_compatible') return undefined
      const baseUrl = videoAddress(effectiveUpstream(config.provider, config.upstream, version.baseUrl ?? config.baseUrl), config.provider, version.baseUrl ?? config.baseUrl, config.siteUrls)
      if (!baseUrl) return undefined
      return { apiKey: this.deps.secretBox.open(version.sealedSecret, credentialSecretAad(credential.accountId, credential.id, version.id)), baseUrl }
    }
    if ('accountId' in owner) return undefined
    const channel = await this.deps.channels.channel(connection.id)
    if (!channel?.apiKey) return undefined
    const baseUrl = videoAddress(effectiveUpstream(channel.provider, channel.upstream, channel.baseUrl), channel.provider, channel.baseUrl, channel.siteUrls)
    return baseUrl ? { apiKey: channel.apiKey, baseUrl } : undefined
  }

  async videoPool(accountId: string): Promise<{ source: 'platform' | 'account'; connections: VideoPoolConnection[] }> {
    let active
    try {
      active = await this.deps.resolver.resolveActive({ accountId, capability: 'video' })
    } catch {
      // The account chose its own video connections and has none that work.
      return { source: 'account', connections: [] }
    }
    if (active.source === 'user') {
      return {
        source: 'account',
        connections: active.members.flatMap(member => {
          const config = member.providerConfig
          if (config.provider === 'openai_compatible') return []
          const credential = { provider: member.provider, providerConfig: config, baseUrl: config.baseUrl }
          return [{
            connection: { type: 'account_credential' as const, id: member.credentialId },
            upstream: effectiveUpstream(config.provider, config.upstream, config.baseUrl),
            provider: member.provider,
            models: VIDEO_MODELS.filter(item => item.provider === member.provider && credentialServes(credential, item.provider, item.model)).map(item => item.model),
          }]
        }),
      }
    }
    const byChannel = new Map<string, VideoPoolConnection>()
    for (const item of VIDEO_MODELS) {
      if (!isMediaSystemProvider(item.provider)) continue
      const enabled = (await this.deps.settings.resolve(item.provider).catch(() => undefined))?.videoModels
      if (enabled?.length && !enabled.includes(item.model)) continue
      for (const { channel } of await this.deps.channels.candidates(item.provider, item.model)) {
        const entry = byChannel.get(channel.id) ?? {
          connection: { type: 'platform_channel' as const, id: channel.id },
          upstream: effectiveUpstream(channel.provider, channel.upstream, channel.baseUrl),
          provider: channel.provider,
          models: [] as string[],
        }
        byChannel.set(channel.id, { ...entry, models: [...entry.models, item.model] })
      }
    }
    return { source: 'platform', connections: [...byChannel.values()] }
  }
}
