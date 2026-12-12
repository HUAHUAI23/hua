/**
 * The community page (docs/design/community): the platform's own channels shown as QR codes. One
 * live setting holds them; visitors read it without signing in, administrators replace the codes.
 */
import {
  CommunityConfigSchema,
  SaveCommunityConfigSchema,
  type AdminCommunityChannel,
  type AdminCommunityView,
  type CommunityChannel,
  type CommunityChannelKind,
  type CommunityConfig,
  type CommunityImage,
  type PublicCommunity,
  type SaveCommunityConfig,
} from '@mina/contracts/modules/community'

import type { MinaDbClient } from '../../db/client'
import { HttpError } from '../../lib/http/http-error'
import { appLogger } from '../../lib/logger/logger'
import type { RealtimeBridge } from '../../lib/realtime/realtime-bridge'
import type { AuthActor } from '../accounts/auth-context'
import { assertOperator } from '../accounts/authorization'
import { CachedSetting } from '../system-settings/cached-setting'
import type { StoredSettingRow } from '../system-settings/system-settings.repository'

export const COMMUNITY_SETTING_KEY = 'community.channels'
const DAY_MS = 86_400_000

/** A WeChat group code lasts seven days; a Douyin code does not expire. Both start switched off. */
export const defaultCommunityConfig = (): CommunityConfig => ({
  channels: [
    { kind: 'wechat_group', enabled: false, handle: '', image: null, validity: { kind: 'days', days: 7 } },
    { kind: 'douyin', enabled: false, handle: '', image: null, validity: { kind: 'forever' } },
  ],
})

export const createCommunitySettings = (db: MinaDbClient, bridge?: Pick<RealtimeBridge, 'publish' | 'subscribe'>) =>
  new CachedSetting(db, COMMUNITY_SETTING_KEY, CommunityConfigSchema, defaultCommunityConfig, bridge ? { bridge } : {})

/** The images behind the codes: public-library images an administrator uploaded. */
export interface CommunityMedia {
  /** Rejects anything but the account's own ready public-library image. */
  assertImage(accountId: string, mediaObjectId: string): Promise<void>
  readBody(ownerAccountId: string, mediaObjectId: string): Promise<{ body: Uint8Array; mimeType: string }>
  /** Deletes an image for good, file and record. */
  discard(ownerAccountId: string, mediaObjectId: string): Promise<void>
}

const notFound = () => new HttpError(404, 'COMMUNITY_CHANNEL_NOT_FOUND', { fallbackMessage: 'This community channel is not available.', messageKey: 'api_error_community_channel_not_found' })
const imageRequired = () => new HttpError(422, 'COMMUNITY_IMAGE_REQUIRED', { fallbackMessage: 'Upload a code before switching the channel on.', messageKey: 'api_error_community_image_required' })

export class CommunityService {
  constructor(
    private readonly settings: CachedSetting<CommunityConfig>,
    private readonly media: CommunityMedia,
    private readonly now: () => number = Date.now,
  ) {}

  applyRows(rows: readonly StoredSettingRow[]): void { this.settings.applyRows(rows) }

  /** Whether the sidebar offers the page: some channel is switched on with a code. */
  visible(): boolean { return this.#shown().length > 0 }

  publicView(): PublicCommunity {
    return {
      channels: this.#shown().map(channel => {
        const expired = this.#expired(channel)
        return {
          kind: channel.kind,
          handle: channel.handle,
          expired,
          imageUrl: expired ? null : `/api/community/channels/${channel.kind}/image?v=${channel.image!.qr.mediaObjectId}`,
        }
      }),
    }
  }

  /**
   * A code's bytes, served from the API itself so visitors can both see it and save it to their
   * phone; an expired or hidden code is not served.
   */
  async image(kind: CommunityChannelKind): Promise<{ body: Uint8Array; mimeType: string }> {
    const channel = this.#shown().find(item => item.kind === kind)
    if (!channel || this.#expired(channel)) throw notFound()
    return this.media.readBody(channel.image!.qr.ownerAccountId, channel.image!.qr.mediaObjectId)
  }

  /**
   * A channel's saved code or its original, for administrators whatever its state: served from the
   * API so the page can show it and the cut dialog can draw it, even when another administrator
   * uploaded it.
   */
  async adminImage(actor: AuthActor, kind: CommunityChannelKind, which: 'qr' | 'source'): Promise<{ body: Uint8Array; mimeType: string }> {
    assertOperator(actor)
    const image = this.settings.current().channels.find(item => item.kind === kind)?.image
    if (!image) throw notFound()
    return this.media.readBody(image[which].ownerAccountId, image[which].mediaObjectId)
  }

  async adminView(actor: AuthActor): Promise<AdminCommunityView> {
    assertOperator(actor)
    const view = await this.settings.view()
    return {
      channels: view.config.channels.map(channel => this.#adminChannel(channel)),
      revision: view.revision,
      ...(view.updatedAt ? { updatedAt: view.updatedAt } : {}),
    }
  }

  async save(actor: AuthActor, raw: SaveCommunityConfig): Promise<AdminCommunityView> {
    assertOperator(actor)
    const input = SaveCommunityConfigSchema.parse(raw)
    const previous = this.settings.current().channels
    const timestamp = new Date(this.now()).toISOString()
    const channels: CommunityChannel[] = []
    for (const channel of input.channels) {
      if (channel.enabled && !channel.image) throw imageRequired()
      const before = previous.find(item => item.kind === channel.kind)?.image ?? null
      channels.push({ ...channel, image: channel.image ? await this.#image(actor, channel.image, before, timestamp) : null })
    }
    await this.settings.save(actor.userId, { channels }, input.expectedRevision, 'community.update')
    await this.#release(previous, channels)
    return this.adminView(actor)
  }

  /** Keeps what did not change; anything new must be this administrator's own upload. */
  async #image(actor: AuthActor, input: { qrMediaObjectId: string; sourceMediaObjectId: string; crop: CommunityImage['crop'] }, before: CommunityImage | null, timestamp: string): Promise<CommunityImage> {
    const ref = async (mediaObjectId: string, kept: CommunityImage['qr'] | undefined) => {
      if (kept?.mediaObjectId === mediaObjectId) return kept
      await this.media.assertImage(actor.accountId, mediaObjectId)
      return { mediaObjectId, ownerAccountId: actor.accountId }
    }
    const source = await ref(input.sourceMediaObjectId, before?.source)
    return {
      qr: await ref(input.qrMediaObjectId, before?.qr),
      source,
      crop: input.crop,
      // Cutting the same original again keeps its validity; a new original starts it over.
      updatedAt: before && source === before.source ? before.updatedAt : timestamp,
    }
  }

  /** Images the saved channels no longer use are deleted right away; a failure is only logged. */
  async #release(before: readonly CommunityChannel[], after: readonly CommunityChannel[]): Promise<void> {
    const refs = (channels: readonly CommunityChannel[]) => channels.flatMap(channel => channel.image ? [channel.image.qr, channel.image.source] : [])
    const kept = new Set(refs(after).map(ref => ref.mediaObjectId))
    for (const ref of refs(before)) {
      if (kept.has(ref.mediaObjectId)) continue
      kept.add(ref.mediaObjectId)
      await this.media.discard(ref.ownerAccountId, ref.mediaObjectId)
        .catch(error => appLogger.warn({ err: error, mediaObjectId: ref.mediaObjectId }, 'A community image nothing shows could not be deleted.'))
    }
  }

  #adminChannel(channel: CommunityChannel): AdminCommunityChannel {
    const qrUrl = channel.image ? `/api/admin/community/channels/${channel.kind}/qr?v=${channel.image.qr.mediaObjectId}` : null
    return { ...channel, validUntil: this.#validUntil(channel), expired: this.#expired(channel), qrUrl }
  }

  #shown(): CommunityChannel[] {
    return this.settings.current().channels.filter(channel => channel.enabled && channel.image)
  }

  #validUntil(channel: CommunityChannel): string | null {
    if (!channel.image) return null
    const { validity } = channel
    if (validity.kind === 'forever') return null
    if (validity.kind === 'until') return validity.at
    return new Date(Date.parse(channel.image.updatedAt) + validity.days * DAY_MS).toISOString()
  }

  #expired(channel: CommunityChannel): boolean {
    const until = this.#validUntil(channel)
    return until !== null && Date.parse(until) <= this.now()
  }
}
