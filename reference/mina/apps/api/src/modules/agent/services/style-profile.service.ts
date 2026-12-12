import type { SeriesRepository } from '../../series/series.repository'
import type { StyleProfile, UpsertStyleProfileRequest } from '@mina/contracts/modules/agent/style-profile'
import type { AssetScope } from '@mina/contracts/modules/story-assets'

import { HttpError } from '../../../lib/http/http-error'
import type { ProjectRepository } from '../../projects/projects.repository'
import type { WorkflowDefinitionRepository } from '../../workflows/repositories/workflow-definition.repository'
import type { StyleProfilesRepository } from '../repositories/style-profiles.repository'
import { styleBaseline } from '../repositories/style-revision'
import {
  NoopStyleProfileWorkflowEventPublisher,
  type StyleProfileWorkflowEventPublisher,
} from '../style-profile-workflow-event-publisher'

const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

export class StyleProfileService {
  constructor(
    private readonly styleProfiles: StyleProfilesRepository,
    private readonly projects: ProjectRepository,
    private readonly workflowDefinitions: WorkflowDefinitionRepository,
    private readonly eventPublisher: StyleProfileWorkflowEventPublisher = new NoopStyleProfileWorkflowEventPublisher(),
    private readonly series?: Pick<SeriesRepository, 'listScriptBatches' | 'listEpisodesWithFacts'>,
  ) {}

  async find(accountId: string, scope: AssetScope): Promise<StyleProfile | undefined> {
    await this.requireScope(accountId, scope)
    return this.styleProfiles.findByScope({ accountId, scope })
  }

  async history(accountId: string, scope: AssetScope) {
    await this.requireScope(accountId, scope)
    const revisions = await this.styleProfiles.history({ accountId, scope })
    if (revisions.length) return revisions
    const current = await this.styleProfiles.findByScope({ accountId, scope })
    return current ? [styleBaseline(current)] : []
  }

  async assertProductionReady(accountId: string, scope: AssetScope): Promise<void> {
    if (scope.type === 'project' && this.series && (await this.series.listScriptBatches(accountId, scope.id)).length > 0
      && !(await this.series.listEpisodesWithFacts(accountId, scope.id)).some(episode => episode.hasScript)) {
      throw new HttpError(409, 'STUDIO_EPISODES_REQUIRED', { fallbackMessage: 'Create at least one episode from the normalized script before binding a production style.' })
    }
  }

  async upsert(accountId: string, scope: AssetScope, input: UpsertStyleProfileRequest): Promise<StyleProfile> {
    await this.requireScope(accountId, scope)
    await this.assertProductionReady(accountId, scope)
    const profile = await this.styleProfiles.upsertByScope({
      accountId,
      id: createId('style_profile'),
      ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
      actor: 'human',
      image: input.image,
      referenceNotes: input.referenceNotes,
      scope,
      ...(input.sourceText ? { sourceText: input.sourceText } : {}),
      summary: input.summary,
      timestamp: nowIso(),
      video: input.video,
    })
    await this.eventPublisher.publishChanged({ accountId, scope, styleProfileId: profile.id })
    return profile
  }

  /** Restoring is a regular write from an immutable historical snapshot. */
  async restore(accountId: string, scope: AssetScope, sourceVersion: number, expectedVersion: number): Promise<StyleProfile> {
    await this.requireScope(accountId, scope)
    const current = await this.styleProfiles.findByScope({ accountId, scope })
    if (!current) throw new HttpError(404, 'STYLE_PROFILE_NOT_FOUND', { fallbackMessage: 'No style profile is bound to this scope.' })
    if (current.version !== expectedVersion) throw new HttpError(409, 'STYLE_PROFILE_VERSION_CONFLICT', { fallbackMessage: 'The project style changed while you were restoring. Reload and try again.' })
    const revisions = await this.history(accountId, scope)
    const target = revisions.find(revision => revision.version === sourceVersion)
    if (!target) throw new HttpError(404, 'STYLE_PROFILE_REVISION_NOT_FOUND', { fallbackMessage: 'The selected style version is no longer available.' })
    const profile = await this.upsert(accountId, scope, {
      expectedVersion,
      image: target.after.image,
      referenceNotes: target.after.referenceNotes,
      sourceText: `style-restore:${sourceVersion}`,
      summary: target.after.summary,
      video: target.after.video,
    })
    return profile
  }

  async remove(accountId: string, scope: AssetScope): Promise<void> {
    await this.requireScope(accountId, scope)
    await this.styleProfiles.deleteByScope({ accountId, scope })
    await this.eventPublisher.publishChanged({ accountId, scope })
  }

  private async requireScope(accountId: string, scope: AssetScope): Promise<void> {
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
