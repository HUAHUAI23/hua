import {
  getDefaultGenerationProfile,
  type GenerationDefaultsSource,
  type GenerationProfile,
  type GenerationProfileLayer,
  type GenerationProfileLayerResponse,
  type GenerationProfileQuery,
  type GenerationProfileScope,
  type InheritedGenerationDefaults,
  type UpsertGenerationProfileLayerRequest,
  type UpsertGenerationProfileRequest,
} from '@mina/contracts/modules/agent/generation-profile'

import { HttpError } from '../../../lib/http/http-error'
import type { ModelRegistry } from '../../tasks/models/model-registry'
import type { ProjectRepository } from '../../projects/projects.repository'
import type { WorkflowDefinitionRepository } from '../../workflows/workflows.repository'
import type { GenerationProfilesRepository } from '../repositories/generation-profiles.repository'

import { GenerationDefaultsValidator } from './generation-defaults-validator'

const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

/**
 * The models this account can run right now — platform-priced models plus
 * whatever its own keys unlock. The same answer the model catalog gives.
 */
export interface GenerationProfileModelAvailabilitySource {
  listAvailableModelKeys(accountId: string): Promise<ReadonlySet<string>>
}

/** Whether real-person mode can run for an account right now (docs/design/media-review). */
export interface RealPersonModeGate {
  forAccount(accountId: string): Promise<{ available: boolean }>
}

type ProfileKind = 'imageDefaults' | 'videoDefaults'

interface LayerCandidate {
  layer: GenerationProfileLayer
  source: Extract<GenerationDefaultsSource, 'workflow' | 'project'>
}

/**
 * Generation defaults resolve nearest first: canvas → project → account →
 * platform. A saved choice remains authoritative even if its connection becomes unavailable.
 * Call-time validation reports it; changing connections never silently changes the model.
 */
export class GenerationProfileService {
  private readonly validator: GenerationDefaultsValidator
  constructor(
    private readonly generationProfiles: GenerationProfilesRepository,
    modelRegistry: ModelRegistry,
    private readonly projects: ProjectRepository,
    private readonly workflowDefinitions: Pick<WorkflowDefinitionRepository, 'findById'>,
    private readonly availabilitySource: GenerationProfileModelAvailabilitySource,
    private readonly realPersonGate?: RealPersonModeGate,
    private readonly platformDefaults?: { current(): Promise<GenerationProfile>; source?(): Promise<{ image: 'account' | 'platform'; video: 'account' | 'platform' }> },
    /** The platform's AI quality review switch; off leaves no layer able to turn it on. Absent: on. */
    private readonly qualityReviewPlatform?: { enabled(): Promise<boolean> },
  ) { this.validator = new GenerationDefaultsValidator(modelRegistry) }

  async resolve(accountId: string, query: GenerationProfileQuery = {}): Promise<GenerationProfile> {
    const projectId = query.projectId ?? (query.workflowId
      ? (await this.projects.findWorkflowMembership(accountId, query.workflowId))?.projectId
      : undefined)
    const candidates: LayerCandidate[] = []
    // A canvas or project owned by someone else (a collaborator's view)
    // carries no layer for this account; it simply resolves to the
    // account's own defaults instead of failing node creation.
    if (query.workflowId) {
      const layer = await this.generationProfiles.findLayer({ accountId, scope: { id: query.workflowId, type: 'workflow' } })
      if (layer) candidates.push({ layer, source: 'workflow' })
    }
    if (projectId) {
      const layer = await this.generationProfiles.findLayer({ accountId, scope: { id: projectId, type: 'project' } })
      if (layer) candidates.push({ layer, source: 'project' })
    }
    const base = await this.accountProfile(accountId)
    if (candidates.length === 0) {
      return base.profile
    }
    const resolved = await this.mergeLayers(candidates, base)
    return {
      ...base.profile,
      imageDefaults: resolved.imageDefaults,
      videoDefaults: resolved.videoDefaults,
      realPersonMode: resolved.realPersonMode,
      shotContinuity: resolved.shotContinuity,
      qualityReview: resolved.qualityReview,
    }
  }

  /**
   * Shot continuity of a canvas for this account (docs/design/agent-plaza/36): the canvas's own
   * choice, then its project's, otherwise on. Off means no unit continues another anywhere.
   */
  async shotContinuity(accountId: string, workflowId: string): Promise<boolean> {
    const own = await this.generationProfiles.findLayer({ accountId, scope: { id: workflowId, type: 'workflow' } })
    if (own?.shotContinuity != null) return own.shotContinuity
    const projectId = (await this.projects.findWorkflowMembership(accountId, workflowId))?.projectId
    const project = projectId ? await this.generationProfiles.findLayer({ accountId, scope: { id: projectId, type: 'project' } }) : undefined
    return project?.shotContinuity ?? true
  }

  /**
   * AI 质检 of a canvas for this account: the canvas's own choice, then its project's, otherwise on.
   * Off means results written on this canvas are not reviewed automatically; the platform's switch
   * is checked by the review itself.
   */
  async qualityReview(accountId: string, workflowId: string): Promise<boolean> {
    const own = await this.generationProfiles.findLayer({ accountId, scope: { id: workflowId, type: 'workflow' } })
    if (own?.qualityReview != null) return own.qualityReview
    const projectId = (await this.projects.findWorkflowMembership(accountId, workflowId))?.projectId
    const project = projectId ? await this.generationProfiles.findLayer({ accountId, scope: { id: projectId, type: 'project' } }) : undefined
    return project?.qualityReview ?? true
  }

  /** Switches shot continuity of one canvas and nothing else. */
  async setShotContinuity(accountId: string, workflowId: string, on: boolean): Promise<void> {
    const scope = { type: 'workflow' as const, id: workflowId }
    await this.requireScope(accountId, scope)
    const existing = await this.generationProfiles.findLayer({ accountId, scope })
    await this.generationProfiles.upsertLayer({ accountId, id: createId('generation_profile'), scope, timestamp: nowIso(),
      imageDefaults: existing?.imageDefaults ?? null, videoDefaults: existing?.videoDefaults ?? null,
      realPersonMode: existing?.realPersonMode ?? null, shotContinuity: on, qualityReview: existing?.qualityReview ?? null })
  }

  /**
   * Real-person mode of a canvas for this account: the canvas's own choice, then its project's,
   * otherwise off. Read on every video task a canvas creates, so it touches only the two layers.
   */
  async realPersonMode(accountId: string, workflowId: string): Promise<boolean> {
    const own = await this.generationProfiles.findLayer({ accountId, scope: { id: workflowId, type: 'workflow' } })
    if (own?.realPersonMode != null) return own.realPersonMode
    const projectId = (await this.projects.findWorkflowMembership(accountId, workflowId))?.projectId
    const project = projectId ? await this.generationProfiles.findLayer({ accountId, scope: { id: projectId, type: 'project' } }) : undefined
    return project?.realPersonMode ?? false
  }

  async upsert(accountId: string, input: UpsertGenerationProfileRequest): Promise<GenerationProfile> {
    const availableModelKeys = await this.availabilitySource.listAvailableModelKeys(accountId)
    const base = await this.accountProfile(accountId)
    const imageDefaults = input.imageDefaults ? this.validator.image(input.imageDefaults, availableModelKeys) : base.profile.imageDefaults
    const videoDefaults = input.videoDefaults ? this.validator.video(input.videoDefaults, availableModelKeys) : base.profile.videoDefaults
    return this.generationProfiles.upsertProfile({
      accountId,
      id: createId('generation_profile'),
      imageDefaults,
      timestamp: nowIso(),
      videoDefaults,
      updateKinds: [...(input.imageDefaults ? ['imageDefaults' as const] : []), ...(input.videoDefaults ? ['videoDefaults' as const] : [])],
    })
  }

  async findLayer(accountId: string, scope: GenerationProfileScope): Promise<GenerationProfileLayerResponse> {
    await this.requireScope(accountId, scope)
    const layer = await this.generationProfiles.findLayer({ accountId, scope })
    return {
      item: layer ?? { scope, imageDefaults: null, videoDefaults: null, realPersonMode: null, shotContinuity: null, qualityReview: null },
      inherited: await this.inheritedFor(accountId, scope),
    }
  }

  async upsertLayer(accountId: string, input: UpsertGenerationProfileLayerRequest): Promise<GenerationProfileLayerResponse> {
    await this.requireScope(accountId, input.scope)
    const existing = await this.generationProfiles.findLayer({ accountId, scope: input.scope })
    const realPersonMode = input.realPersonMode === undefined ? existing?.realPersonMode ?? null : input.realPersonMode
    const shotContinuity = input.shotContinuity === undefined ? existing?.shotContinuity ?? null : input.shotContinuity
    const qualityReview = input.qualityReview === undefined ? existing?.qualityReview ?? null : input.qualityReview
    // Turning it on is refused while it could not run; keeping it on is not, so nothing is lost
    // when a connection breaks for a while.
    if (realPersonMode === true && existing?.realPersonMode !== true && this.realPersonGate
      && !(await this.realPersonGate.forAccount(accountId)).available) {
      throw new HttpError(409, 'REAL_PERSON_UNAVAILABLE', 'Real-person mode has no video connection with working media review.')
    }
    const availableModelKeys = input.imageDefaults || input.videoDefaults
      ? await this.availabilitySource.listAvailableModelKeys(accountId)
      : new Set<string>()
    const layer = await this.generationProfiles.upsertLayer({
      accountId,
      id: createId('generation_profile'),
      imageDefaults: input.imageDefaults ? this.validator.image(input.imageDefaults, availableModelKeys) : null,
      scope: input.scope,
      timestamp: nowIso(),
      videoDefaults: input.videoDefaults ? this.validator.video(input.videoDefaults, availableModelKeys) : null,
      realPersonMode,
      shotContinuity,
      qualityReview,
    })
    return { item: layer, inherited: await this.inheritedFor(accountId, input.scope) }
  }

  /**
   * Sets the frame shot videos render in on one canvas, keeping the video model and everything else
   * this canvas resolves to now. The aspect is checked against the model's parameters; whether a
   * connection can run the model is not this setting's concern (the work that renders says so).
   */
  /**
   * Switches real-person mode of one canvas and nothing else: its model choices stay as they are.
   * Turning it on is refused while no video connection can register media, as in the settings.
   */
  async setRealPersonMode(accountId: string, workflowId: string, on: boolean, commit?: import('../../../db/client').CommitWrite): Promise<void> {
    const scope = { type: 'workflow' as const, id: workflowId }
    await this.requireScope(accountId, scope)
    const existing = await this.generationProfiles.findLayer({ accountId, scope })
    if (on && existing?.realPersonMode !== true && this.realPersonGate && !(await this.realPersonGate.forAccount(accountId)).available) {
      throw new HttpError(409, 'REAL_PERSON_UNAVAILABLE', 'Real-person mode has no video connection with working media review.')
    }
    const write = (tx?: import('../../../db/client').MinaDbTransaction) => this.generationProfiles.upsertLayer({
      accountId, id: createId('generation_profile'), scope, timestamp: nowIso(), onlyRealPersonMode: true,
      imageDefaults: existing?.imageDefaults ?? null, videoDefaults: existing?.videoDefaults ?? null, realPersonMode: on,
      shotContinuity: existing?.shotContinuity ?? null, qualityReview: existing?.qualityReview ?? null }, tx)
    await (commit ? commit(write) : write())
  }

  /** Whether real-person mode could be switched on for this account now. */
  async realPersonAvailable(accountId: string): Promise<boolean> {
    return this.realPersonGate ? (await this.realPersonGate.forAccount(accountId)).available : false
  }

  async setVideoFrame(accountId: string, workflowId: string, aspectRatio: string): Promise<void> {
    const scope = { type: 'workflow' as const, id: workflowId }
    await this.requireScope(accountId, scope)
    const [profile, existing] = await Promise.all([this.resolve(accountId, { workflowId }), this.generationProfiles.findLayer({ accountId, scope })])
    await this.generationProfiles.upsertLayer({
      accountId, id: createId('generation_profile'), scope, timestamp: nowIso(),
      imageDefaults: existing?.imageDefaults ?? null,
      videoDefaults: this.validator.video({ ...profile.videoDefaults, aspectRatio }),
      realPersonMode: existing?.realPersonMode ?? null,
      shotContinuity: existing?.shotContinuity ?? null,
      qualityReview: existing?.qualityReview ?? null,
    })
  }

  /** What a layer would resolve to with nothing set: everything above it. */
  private async inheritedFor(accountId: string, scope: GenerationProfileScope): Promise<InheritedGenerationDefaults> {
    const base = await this.accountProfile(accountId)
    const projectId = scope.type === 'workflow'
      ? (await this.projects.findWorkflowMembership(accountId, scope.id))?.projectId
      : undefined
    const projectLayer = projectId
      ? await this.generationProfiles.findLayer({ accountId, scope: { id: projectId, type: 'project' } })
      : undefined
    return this.mergeLayers(projectLayer ? [{ layer: projectLayer, source: 'project' }] : [], base)
  }

  private async accountProfile(accountId: string): Promise<{ profile: GenerationProfile; imageSource: GenerationDefaultsSource; videoSource: GenerationDefaultsSource }> {
    const stored = await this.generationProfiles.findAccountProfile(accountId)
    if (stored) return { profile: stored, imageSource: 'account', videoSource: 'account' }
    const profile = await this.platformDefaults?.current() ?? getDefaultGenerationProfile()
    const source = this.platformDefaults?.source ? await this.platformDefaults.source() : { image: 'platform', video: 'platform' } as const
    return { profile, imageSource: source.image, videoSource: source.video }
  }

  private async mergeLayers(
    candidates: readonly LayerCandidate[],
    base: { profile: GenerationProfile; imageSource: GenerationDefaultsSource; videoSource: GenerationDefaultsSource },
  ): Promise<InheritedGenerationDefaults> {
    const pick = <TKind extends ProfileKind>(kind: TKind) => {
      for (const { layer, source } of candidates) {
        const defaults = layer[kind]
        if (defaults) {
          return { defaults: defaults as NonNullable<GenerationProfileLayer[TKind]>, source }
        }
      }
      return { defaults: base.profile[kind], source: kind === 'imageDefaults' ? base.imageSource : base.videoSource }
    }
    const image = pick('imageDefaults')
    const video = pick('videoDefaults')
    const realPerson = candidates.find(({ layer }) => layer.realPersonMode !== null)
    const continuity = candidates.find(({ layer }) => layer.shotContinuity !== null && layer.shotContinuity !== undefined)
    const review = candidates.find(({ layer }) => layer.qualityReview !== null && layer.qualityReview !== undefined)
    const reviewAvailable = this.qualityReviewPlatform ? await this.qualityReviewPlatform.enabled().catch(() => true) : true
    return {
      imageDefaults: image.defaults,
      imageSource: image.source,
      videoDefaults: video.defaults,
      videoSource: video.source,
      realPersonMode: realPerson?.layer.realPersonMode ?? false,
      realPersonSource: realPerson?.source ?? 'platform',
      shotContinuity: continuity?.layer.shotContinuity ?? true,
      shotContinuitySource: continuity?.source ?? 'platform',
      qualityReview: reviewAvailable && (review?.layer.qualityReview ?? true),
      qualityReviewSource: review?.source ?? 'platform',
      qualityReviewAvailable: reviewAvailable,
    }
  }

  private async requireScope(accountId: string, scope: GenerationProfileScope): Promise<void> {
    if (scope.type === 'project') {
      const project = await this.projects.findById(accountId, scope.id)
      if (!project) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', {
          fallbackMessage: 'Project not found.',
          messageKey: 'api_error_project_not_found',
        })
      }
      return
    }
    const workflow = await this.workflowDefinitions.findById(scope.id)
    if (!workflow || workflow.accountId !== accountId) {
      throw new HttpError(404, 'WORKFLOW_NOT_FOUND', {
        fallbackMessage: 'Workflow not found.',
        messageKey: 'api_error_workflow_not_found',
      })
    }
  }

}
