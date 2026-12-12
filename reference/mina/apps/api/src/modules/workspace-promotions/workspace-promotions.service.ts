import {
  SaveWorkspacePromotionsConfigSchema,
  WorkspacePromotionsConfigSchema,
  type AdminWorkspacePromotionsView,
  type PublicWorkspacePromotions,
  type SaveWorkspacePromotionsConfig,
  type WorkspacePromotionImage,
  type WorkspacePromotionTheme,
  type WorkspacePromotionsConfig,
} from '@mina/contracts/modules/workspace-promotions'

import type { MinaDbClient } from '../../db/client'
import { HttpError } from '../../lib/http/http-error'
import { appLogger } from '../../lib/logger/logger'
import type { RealtimeBridge } from '../../lib/realtime/realtime-bridge'
import type { AuthActor } from '../accounts/auth-context'
import { assertOperator } from '../accounts/authorization'
import { CachedSetting } from '../system-settings/cached-setting'
import type { CachedSettingView } from '../system-settings/cached-setting'
import type { StoredSettingRow } from '../system-settings/system-settings.repository'

export const WORKSPACE_PROMOTIONS_SETTING_KEY = 'workspace.promotions'

export const defaultWorkspacePromotionsConfig = (): WorkspacePromotionsConfig => ({
  modal: {
    enabled: false,
    destination: 'membership',
    cooldown: '6h',
    copy: { labelZhHans: '了解会员权益', labelEn: 'Explore membership' },
    images: { light: null, dark: null },
  },
  banner: {
    enabled: false,
    destination: 'credit_top_up',
    cooldown: '6h',
    copy: { labelZhHans: '立即充值', labelEn: 'Top up credits' },
  },
})

export const createWorkspacePromotionsSettings = (db: MinaDbClient, bridge?: Pick<RealtimeBridge, 'publish' | 'subscribe'>) =>
  new CachedSetting(db, WORKSPACE_PROMOTIONS_SETTING_KEY, WorkspacePromotionsConfigSchema, defaultWorkspacePromotionsConfig, bridge ? { bridge } : {})

export interface WorkspacePromotionsSettings {
  applyRows(rows: readonly StoredSettingRow[]): void
  current(): WorkspacePromotionsConfig
  view(): Promise<CachedSettingView<WorkspacePromotionsConfig>>
  save(actorUserId: string, config: WorkspacePromotionsConfig, expectedRevision: number, action: string): Promise<CachedSettingView<WorkspacePromotionsConfig>>
}

export interface WorkspacePromotionMedia {
  assertImage(accountId: string, mediaObjectId: string): Promise<void>
  readBody(ownerAccountId: string, mediaObjectId: string): Promise<{ body: Uint8Array; mimeType: string }>
  discard(ownerAccountId: string, mediaObjectId: string): Promise<void>
}

const notFound = () => new HttpError(404, 'WORKSPACE_PROMOTION_IMAGE_NOT_FOUND', {
  fallbackMessage: 'This workspace promotion image is not available.',
  messageKey: 'api_error_workspace_promotion_image_not_found',
})
const imageRequired = () => new HttpError(422, 'WORKSPACE_PROMOTION_IMAGE_REQUIRED', {
  fallbackMessage: 'Upload an image before switching the workspace promotion on.',
  messageKey: 'api_error_workspace_promotion_image_required',
})
const invalidImage = () => new HttpError(422, 'WORKSPACE_PROMOTION_IMAGE_INVALID', {
  fallbackMessage: 'Upload the promotion image first.',
  messageKey: 'api_error_workspace_promotion_image_invalid',
})

const imageForTheme = <T,>(images: { light: T | null; dark: T | null }, theme: WorkspacePromotionTheme): T | null =>
  images[theme] ?? images[theme === 'light' ? 'dark' : 'light']

const imageUrl = (theme: WorkspacePromotionTheme, image: WorkspacePromotionImage): string =>
  `/api/workspace-promotions/modal-image?theme=${theme}&v=${encodeURIComponent(image.output.mediaObjectId)}`

export class WorkspacePromotionsService {
  constructor(private readonly settings: WorkspacePromotionsSettings, private readonly media: WorkspacePromotionMedia) {}

  applyRows(rows: readonly StoredSettingRow[]): void { this.settings.applyRows(rows) }

  async publicView(): Promise<PublicWorkspacePromotions> {
    const view = await this.settings.view()
    const config = view.config
    const { images } = config.modal
    const modal = config.modal.enabled && (images.light || images.dark)
      ? {
          enabled: true as const,
          destination: config.modal.destination,
          cooldown: config.modal.cooldown,
          copy: config.modal.copy,
          imageUrls: {
            light: imageUrl('light', imageForTheme(images, 'light')!),
            dark: imageUrl('dark', imageForTheme(images, 'dark')!),
          },
        }
      : null
    const banner = config.banner.enabled
      ? { enabled: true as const, destination: config.banner.destination, cooldown: config.banner.cooldown, copy: config.banner.copy }
      : null
    return { revision: view.revision, modal, banner }
  }

  async image(theme: WorkspacePromotionTheme): Promise<{ body: Uint8Array; mimeType: string }> {
    const modal = this.settings.current().modal
    const image = modal.enabled ? imageForTheme(modal.images, theme) : null
    if (!image) throw notFound()
    return this.media.readBody(image.output.ownerAccountId, image.output.mediaObjectId)
  }

  async source(actor: AuthActor, theme: WorkspacePromotionTheme): Promise<{ body: Uint8Array; mimeType: string }> {
    assertOperator(actor)
    const image = imageForTheme(this.settings.current().modal.images, theme)
    if (!image) throw notFound()
    return this.media.readBody(image.source.ownerAccountId, image.source.mediaObjectId)
  }

  async adminView(actor: AuthActor): Promise<AdminWorkspacePromotionsView> {
    assertOperator(actor)
    const view = await this.settings.view()
    return {
      config: view.config,
      revision: view.revision,
      ...(view.updatedAt ? { updatedAt: view.updatedAt } : {}),
      imageUrls: {
        light: view.config.modal.images.light ? imageUrl('light', view.config.modal.images.light) : null,
        dark: view.config.modal.images.dark ? imageUrl('dark', view.config.modal.images.dark) : null,
      },
    }
  }

  async save(actor: AuthActor, raw: SaveWorkspacePromotionsConfig): Promise<AdminWorkspacePromotionsView> {
    assertOperator(actor)
    const input = SaveWorkspacePromotionsConfigSchema.parse(raw)
    const previous = this.settings.current()
    const hasImage = Boolean(input.modal.images.light || input.modal.images.dark)
    if (input.modal.enabled && !hasImage) throw imageRequired()
    const reference = async (id: string, kept: WorkspacePromotionImage['output'] | undefined) => {
      if (kept?.mediaObjectId === id) return kept
      await this.media.assertImage(actor.accountId, id).catch(() => { throw invalidImage() })
      return { mediaObjectId: id, ownerAccountId: actor.accountId }
    }
    const images = {} as WorkspacePromotionsConfig['modal']['images']
    for (const theme of ['light', 'dark'] as const) {
      const inputImage = input.modal.images[theme]
      const beforeImage = previous.modal.images[theme]
      images[theme] = inputImage ? {
        output: await reference(inputImage.outputMediaObjectId, beforeImage?.output),
        source: await reference(inputImage.sourceMediaObjectId, beforeImage?.source),
        crop: inputImage.crop,
      } : null
    }
    const config: WorkspacePromotionsConfig = {
      modal: { ...input.modal, images },
      banner: input.banner,
    }
    await this.settings.save(actor.userId, config, input.expectedRevision, 'workspace-promotions.update')
    await this.#release(previous, config)
    return this.adminView(actor)
  }

  async #release(before: WorkspacePromotionsConfig, after: WorkspacePromotionsConfig): Promise<void> {
    const refs = (['light', 'dark'] as const).flatMap(theme => {
      const image = before.modal.images[theme]
      return image ? [image.output, image.source] : []
    })
    const kept = new Set((['light', 'dark'] as const).flatMap(theme => {
      const image = after.modal.images[theme]
      return image ? [image.output.mediaObjectId, image.source.mediaObjectId] : []
    }))
    for (const ref of refs) {
      if (kept.has(ref.mediaObjectId)) continue
      kept.add(ref.mediaObjectId)
      await this.media.discard(ref.ownerAccountId, ref.mediaObjectId)
        .catch(error => appLogger.warn({ err: error, mediaObjectId: ref.mediaObjectId }, 'An unused workspace promotion image could not be deleted.'))
    }
  }
}
