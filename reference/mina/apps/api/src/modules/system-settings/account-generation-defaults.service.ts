import { isMediaSystemProvider, SaveAccountGenerationDefaultsSchema, type AccountGenerationDefaultsView, type SaveAccountGenerationDefaults } from '@mina/contracts/modules/admin'
import { getDefaultGenerationProfile, type GenerationProfile } from '@mina/contracts/modules/agent/generation-profile'
import { HttpError } from '../../lib/http/http-error'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import { GenerationDefaultsValidator } from '../agent/services/generation-defaults-validator'
import type { TaskModelCatalogService } from '../tasks/models/model-catalog.service'
import type { ModelRegistry } from '../tasks/models/model-registry'
import type { SystemSettingsRepository } from './system-settings.repository'

/** Global media defaults, read fresh so every replica uses the latest saved settings. */
export class AccountGenerationDefaultsService {
  private readonly validator: GenerationDefaultsValidator
  constructor(
    private readonly repository: Pick<SystemSettingsRepository, 'getAccountGenerationDefaults' | 'saveAccountGenerationDefaults'>,
    registry: ModelRegistry,
    private readonly catalog: Pick<TaskModelCatalogService, 'listDescriptors'>,
  ) { this.validator = new GenerationDefaultsValidator(registry) }

  async current(): Promise<GenerationProfile> {
    const stored = await this.repository.getAccountGenerationDefaults()
    const defaults = getDefaultGenerationProfile()
    const platform = {
      imageDefaults: stored?.config.platformImageDefaults ?? defaults.imageDefaults,
      videoDefaults: stored?.config.platformVideoDefaults ?? defaults.videoDefaults,
    }
    return {
      imageDefaults: stored?.config.imageDefaults ?? platform.imageDefaults,
      videoDefaults: stored?.config.videoDefaults ?? platform.videoDefaults,
    }
  }

  async source(): Promise<{ image: 'account' | 'platform'; video: 'account' | 'platform' }> {
    const stored = await this.repository.getAccountGenerationDefaults()
    return {
      image: stored?.config.imageDefaults ? 'account' : 'platform',
      video: stored?.config.videoDefaults ? 'account' : 'platform',
    }
  }

  async view(actor: AuthActor): Promise<AccountGenerationDefaultsView> {
    assertAdmin(actor)
    const [stored, models] = await Promise.all([this.repository.getAccountGenerationDefaults(), this.catalog.listDescriptors()])
    return { config: stored?.config ?? { platformImageDefaults: null, platformVideoDefaults: null, imageDefaults: null, videoDefaults: null }, defaults: getDefaultGenerationProfile(), revision: stored?.revision ?? 0,
      models: models.filter(model => isMediaSystemProvider(model.provider)) }
  }

  async save(actor: AuthActor, raw: SaveAccountGenerationDefaults): Promise<AccountGenerationDefaultsView> {
    assertAdmin(actor)
    const input = SaveAccountGenerationDefaultsSchema.parse(raw)
    for (const defaults of [input.config.platformImageDefaults, input.config.platformVideoDefaults, input.config.imageDefaults, input.config.videoDefaults]) {
      if (defaults && !isMediaSystemProvider(defaults.providerName)) {
        throw new HttpError(422, 'GENERATION_PROFILE_MODEL_UNKNOWN', { fallbackMessage: 'Generation profile provider is invalid.',
          messageKey: 'api_error_generation_profile_model_unknown', params: { reason: `Unsupported provider: ${defaults.providerName}` } })
      }
    }
    // A default can serve BYOK accounts too: validate registered models and their parameters,
    // without requiring the administrator's own credentials or a platform billing price.
    const config = {
      platformImageDefaults: input.config.platformImageDefaults ? this.validator.image(input.config.platformImageDefaults) : null,
      platformVideoDefaults: input.config.platformVideoDefaults ? this.validator.video(input.config.platformVideoDefaults) : null,
      imageDefaults: input.config.imageDefaults ? this.validator.image(input.config.imageDefaults) : null,
      videoDefaults: input.config.videoDefaults ? this.validator.video(input.config.videoDefaults) : null,
    }
    if (!await this.repository.saveAccountGenerationDefaults({ config, expectedRevision: input.expectedRevision,
      revision: input.expectedRevision + 1, updatedAt: new Date().toISOString(), actorId: actor.userId })) {
      throw new HttpError(409, 'SYSTEM_SETTINGS_CONFLICT', { fallbackMessage: 'Configuration changed. Reload before saving again.', messageKey: 'api_error_system_settings_conflict' })
    }
    return this.view(actor)
  }
}
