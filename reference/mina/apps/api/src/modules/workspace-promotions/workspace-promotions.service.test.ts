import { describe, expect, test } from 'bun:test'
import type { WorkspacePromotionsConfig } from '@mina/contracts/modules/workspace-promotions'

import { HttpError } from '../../lib/http/http-error'
import type { AuthActor } from '../accounts/auth-context'
import {
  defaultWorkspacePromotionsConfig,
  WorkspacePromotionsService,
  type WorkspacePromotionMedia,
  type WorkspacePromotionsSettings,
} from './workspace-promotions.service'

class MemorySettings implements WorkspacePromotionsSettings {
  #config = defaultWorkspacePromotionsConfig()
  #revision = 0

  applyRows(): void {}
  current(): WorkspacePromotionsConfig { return structuredClone(this.#config) }
  async view() {
    return { config: this.current(), defaults: defaultWorkspacePromotionsConfig(), source: this.#revision ? 'database' as const : 'default' as const, revision: this.#revision }
  }
  async save(_actorUserId: string, config: WorkspacePromotionsConfig, expectedRevision: number) {
    if (expectedRevision !== this.#revision) throw new HttpError(409, 'SYSTEM_SETTINGS_CONFLICT', 'Configuration changed.')
    this.#config = structuredClone(config)
    this.#revision += 1
    return this.view()
  }
}

const operator: AuthActor = { userId: 'operator', accountId: 'account_operator', role: 'operator' }
const member: AuthActor = { userId: 'member', accountId: 'account_member', role: 'user' }
const savedInput = (expectedRevision: number, image = true) => ({
  expectedRevision,
  modal: {
    enabled: image,
    destination: 'membership' as const,
    cooldown: '6h' as const,
    copy: { labelZhHans: '查看会员', labelEn: 'Explore membership' },
    images: { light: image ? {
      outputMediaObjectId: 'account_operator:output-light',
      sourceMediaObjectId: 'account_operator:source-light',
      crop: { x: 0, y: 0, width: 800, height: 1_000 },
    } : null, dark: null },
  },
  banner: {
    enabled: true,
    destination: 'credit_top_up' as const,
    cooldown: '3h' as const,
    copy: { labelZhHans: '立即充值', labelEn: 'Top up credits' },
  },
})

describe('WorkspacePromotionsService', () => {
  test('publishes only enabled placements and keeps operator uploads owned and protected', async () => {
    const discarded: string[] = []
    const media: WorkspacePromotionMedia = {
      assertImage: async (accountId, id) => { if (!id.startsWith(`${accountId}:`)) throw new Error('wrong owner') },
      readBody: async (_accountId, id) => ({ body: new TextEncoder().encode(id), mimeType: 'image/webp' }),
      discard: async (_accountId, id) => { discarded.push(id) },
    }
    const service = new WorkspacePromotionsService(new MemorySettings(), media)

    expect(await service.publicView()).toEqual({ revision: 0, modal: null, banner: null })
    await expect(service.save(member, savedInput(0))).rejects.toMatchObject({ status: 403 })
    const saved = await service.save(operator, savedInput(0))
    expect(saved.config.modal.images.light?.output.ownerAccountId).toBe(operator.accountId)
    expect(saved.imageUrls.light).toContain('account_operator%3Aoutput-light')
    expect(saved.imageUrls.dark).toBeNull()
    const publicView = await service.publicView()
    expect(publicView).toMatchObject({
      revision: 1,
      modal: { enabled: true, destination: 'membership', cooldown: '6h' },
      banner: { enabled: true, destination: 'credit_top_up', cooldown: '3h' },
    })
    expect(publicView.modal?.imageUrls.light).toContain('theme=light')
    expect(publicView.modal?.imageUrls.dark).toContain('theme=dark')
    expect(new TextDecoder().decode((await service.image('light')).body)).toBe('account_operator:output-light')
    expect(new TextDecoder().decode((await service.image('dark')).body)).toBe('account_operator:output-light')

    const disabled = await service.save(operator, savedInput(1, false))
    expect(disabled.config.modal.images).toEqual({ light: null, dark: null })
    expect(discarded.toSorted()).toEqual(['account_operator:output-light', 'account_operator:source-light'])
    await expect(service.image('light')).rejects.toMatchObject({ status: 404 })
  })

  test('rejects foreign media references and requires an image before enabling the modal', async () => {
    const service = new WorkspacePromotionsService(new MemorySettings(), {
      assertImage: async (accountId, id) => { if (!id.startsWith(`${accountId}:`)) throw new Error('wrong owner') },
      readBody: async () => ({ body: new Uint8Array(), mimeType: 'image/webp' }),
      discard: async () => {},
    })

    await expect(service.save(operator, {
      ...savedInput(0),
      modal: { ...savedInput(0).modal, images: { ...savedInput(0).modal.images, light: { ...savedInput(0).modal.images.light!, outputMediaObjectId: 'other:output' } } },
    })).rejects.toMatchObject({ code: 'WORKSPACE_PROMOTION_IMAGE_INVALID' })
    await expect(service.save(operator, {
      ...savedInput(0, false),
      modal: { ...savedInput(0, false).modal, enabled: true },
    })).rejects.toMatchObject({ code: 'WORKSPACE_PROMOTION_IMAGE_REQUIRED' })
  })

  test('serves the selected color theme and uses the other image only as a fallback', async () => {
    const service = new WorkspacePromotionsService(new MemorySettings(), {
      assertImage: async () => {},
      readBody: async (_accountId, id) => ({ body: new TextEncoder().encode(id), mimeType: 'image/webp' }),
      discard: async () => {},
    })
    const onlyLight = await service.save(operator, savedInput(0))
    expect(onlyLight.imageUrls.light).toContain('theme=light')
    expect(onlyLight.imageUrls.dark).toBeNull()
    const lightFallback = await service.publicView()
    expect(lightFallback.modal?.imageUrls.dark).toContain('theme=dark')
    expect(new TextDecoder().decode((await service.image('dark')).body)).toBe('account_operator:output-light')

    const both = await service.save(operator, {
      ...savedInput(1),
      modal: {
        ...savedInput(1).modal,
        images: {
          light: savedInput(1).modal.images.light,
          dark: { ...savedInput(1).modal.images.light!, outputMediaObjectId: 'account_operator:output-dark', sourceMediaObjectId: 'account_operator:source-dark' },
        },
      },
    })
    expect(both.imageUrls.dark).toContain('output-dark')
    expect(new TextDecoder().decode((await service.image('dark')).body)).toBe('account_operator:output-dark')

    const onlyDark = await service.save(operator, {
      ...savedInput(2),
      modal: { ...savedInput(2).modal, images: { light: null, dark: both.config.modal.images.dark && {
        outputMediaObjectId: both.config.modal.images.dark.output.mediaObjectId,
        sourceMediaObjectId: both.config.modal.images.dark.source.mediaObjectId,
        crop: both.config.modal.images.dark.crop,
      } } },
    })
    expect(new TextDecoder().decode((await service.image('light')).body)).toBe('account_operator:output-dark')
    expect(onlyDark.imageUrls.light).toBeNull()
    expect((await service.publicView()).modal?.imageUrls.light).toContain('theme=light')
  })
})
