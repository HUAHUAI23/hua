import {
  GenerationProfileLayerSchema,
  GenerationProfileSchema,
  type GenerationProfile,
  type GenerationProfileLayer,
  type GenerationProfileScope,
} from '@mina/contracts/modules/agent/generation-profile'

import type {
  GenerationProfilesRepository,
  UpsertGenerationProfileLayerRecordInput,
  UpsertGenerationProfileRecordInput,
} from '../../../modules/agent/repositories/generation-profiles.repository'
import { clone } from '../shared/clone'

const layerKey = (accountId: string, scope: GenerationProfileScope): string => `${accountId}:${scope.type}:${scope.id}`

export class FakeGenerationProfilesRepository implements GenerationProfilesRepository {
  readonly #profiles = new Map<string, GenerationProfile>()
  readonly #layers = new Map<string, GenerationProfileLayer>()

  async findAccountProfile(accountId: string): Promise<GenerationProfile | undefined> {
    const profile = this.#profiles.get(accountId)
    return profile ? clone(profile) : undefined
  }

  async findLayer(input: { accountId: string; scope: GenerationProfileScope }): Promise<GenerationProfileLayer | undefined> {
    const layer = this.#layers.get(layerKey(input.accountId, input.scope))
    return layer ? clone(layer) : undefined
  }

  async upsertLayer(input: UpsertGenerationProfileLayerRecordInput): Promise<GenerationProfileLayer> {
    const layer = GenerationProfileLayerSchema.parse({
      scope: input.scope,
      imageDefaults: input.imageDefaults,
      videoDefaults: input.videoDefaults,
      realPersonMode: input.realPersonMode ?? null,
      shotContinuity: input.shotContinuity ?? null,
      qualityReview: input.qualityReview ?? null,
      updatedAt: input.timestamp,
    })
    this.#layers.set(layerKey(input.accountId, input.scope), layer)
    return clone(layer)
  }

  async upsertProfile(input: UpsertGenerationProfileRecordInput): Promise<GenerationProfile> {
    const existing = this.#profiles.get(input.accountId)
    const profile = GenerationProfileSchema.parse({
      id: existing?.id ?? input.id,
      accountId: input.accountId,
      imageDefaults: existing && input.updateKinds && !input.updateKinds.includes('imageDefaults') ? existing.imageDefaults : input.imageDefaults,
      videoDefaults: existing && input.updateKinds && !input.updateKinds.includes('videoDefaults') ? existing.videoDefaults : input.videoDefaults,
      createdAt: existing?.createdAt ?? input.timestamp,
      updatedAt: input.timestamp,
    })
    this.#profiles.set(input.accountId, profile)
    return clone(profile)
  }
}
