import {
  LANGUAGE_MODEL_ROLES, LanguageModelPreferencesSchema, upstreamModelName,
  type AccountLanguageModelsResponse, type LanguageModelEntry, type LanguageModelPreferences, type LanguageModelPreferenceScope,
  type LanguageModelPreferencesQuery, type LanguageModelRole, type UpdateLanguageModelPreferences,
} from '@mina/contracts/modules/language-models'
import { HttpError } from '../../lib/http/http-error'
import type { AiCredentialResolver } from '../ai-credentials/credential-resolver'
import type { AiCredentialsRepository } from '../ai-credentials/ai-credentials.repository'
import type { ProjectRepository } from '../projects/projects.repository'
import type { WorkflowDefinitionRepository } from '../workflows/workflows.repository'
import type { SystemProviderSource } from '../system-settings/system-settings.repository'
import type { LanguageModelCatalog } from './language-models.service'
import type { PlatformLanguageModelsService } from './platform-language-models.service'
import type { ModelPreferencesRepository } from './model-preferences.repository'

export const unavailableLanguageModel = (model: string | undefined, role: LanguageModelRole, scope = 'account', context: { workflowId?: string | undefined; projectId?: string | undefined } = {}) =>
  new HttpError(422, 'LANGUAGE_MODEL_UNAVAILABLE', {
    fallbackMessage: `Model ${model ?? ''} has no usable connection. Choose a supported model in AI assistant settings.`,
    messageKey: 'api_error_language_model_unavailable', params: { model: model ?? '', role, scope, ...(context.workflowId ? { workflowId: context.workflowId } : {}), ...(context.projectId ? { projectId: context.projectId } : {}) },
  })

/**
 * The canvas assistant must read images; the reference-video role must not be known to refuse
 * video; the speech role must not be known to refuse audio.
 */
const fitsRole = (item: { vision?: boolean | undefined; video?: boolean | undefined; audio?: boolean | undefined }, role: LanguageModelRole): boolean =>
  !(role === 'assistant' && item.vision === false) && !(role === 'video' && (item.video === false || item.vision === false))
  && !(role === 'audio' && item.audio === false)

type ResolvedModels = {
  item: LanguageModelPreferences
  effective: Record<LanguageModelRole, { model?: string; source: 'workflow' | 'project' | 'account' | 'platform' }>
}

/** Canonical defaults and the models the account can actually route. Connections never write here. */
export class ModelPreferencesService {
  constructor(private readonly deps: {
    repository: ModelPreferencesRepository
    catalogue: LanguageModelCatalog
    credentials: AiCredentialResolver
    connections: Pick<AiCredentialsRepository, 'list'>
    platform: PlatformLanguageModelsService
    settings: SystemProviderSource
    projects: Pick<ProjectRepository, 'findById' | 'findWorkflowMembership'>
    workflows: Pick<WorkflowDefinitionRepository, 'findById'>
  }) {}

  async defaults(accountId: string, query: LanguageModelPreferencesQuery = {}, inherit = false): Promise<ResolvedModels> {
    const projectId = query.workflowId
      ? (await this.deps.projects.findWorkflowMembership(accountId, query.workflowId))?.projectId
      : query.projectId
    const account = inherit && !query.projectId && !query.workflowId ? undefined : await this.deps.repository.find(accountId)
    const project = projectId && !(inherit && !query.workflowId) ? await this.deps.repository.find(accountId, { type: 'project', id: projectId }) : undefined
    const workflow = query.workflowId && !inherit ? await this.deps.repository.find(accountId, { type: 'workflow', id: query.workflowId }) : undefined
    const config = await this.deps.settings.resolve('llm')
    const system: Record<LanguageModelRole, string | undefined> = {
      assistant: config.accountModelDefaults?.assistant || config.chatModel || config.mainModel || undefined,
      script: config.accountModelDefaults?.script || config.mainModel || undefined,
      fast: config.accountModelDefaults?.fast || config.fastModel || config.mainModel || undefined,
      review: config.accountModelDefaults?.review || config.judgeModel || config.mainModel || undefined,
      // No platform-wide fallback: without a choice, reference videos are watched by the conversation's own model.
      video: config.accountModelDefaults?.video || undefined,
      // Likewise: without a speech model, a reference's spoken words come from its on-screen subtitles.
      audio: config.accountModelDefaults?.audio || undefined,
    }
    const effective = Object.fromEntries(LANGUAGE_MODEL_ROLES.map(role => {
      // Workspace overrides concern their assistant. Script helpers remain account preferences.
      const chosen = role === 'assistant' && workflow?.assistant ? { model: workflow.assistant, source: 'workflow' as const }
        : role === 'assistant' && project?.assistant ? { model: project.assistant, source: 'project' as const }
          : account?.[role] ? { model: account[role]!, source: 'account' as const }
            : { ...(system[role] ? { model: system[role] } : {}), source: 'platform' as const }
      return [role, chosen]
    })) as ResolvedModels['effective']
    const empty = LanguageModelPreferencesSchema.parse({})
    return { item: query.workflowId ? workflow ?? empty : query.projectId ? project ?? empty : account ?? empty, effective }
  }

  async view(accountId: string, query: LanguageModelPreferencesQuery = {}, customModels: readonly string[] = []): Promise<AccountLanguageModelsResponse> {
    if (query.workflowId) await this.requireScope(accountId, { type: 'workflow', id: query.workflowId })
    else if (query.projectId) await this.requireScope(accountId, { type: 'project', id: query.projectId })
    const [resolved, inheritedDefaults, binding, catalogue] = await Promise.all([
      this.defaults(accountId, query), this.defaults(accountId, query, true), this.deps.credentials.describe(accountId).then(result => result.llm), this.deps.catalogue.catalog(),
    ])
    let items: AccountLanguageModelsResponse['items']
    if (binding.source === 'system') {
      items = binding.usable ? (await this.deps.platform.offer()).items.filter(item => item.price).map(item => ({ ...item, connections: [] })) : []
    } else {
      const connections = await this.deps.connections.list(accountId)
      // Keep discovery separate from preferences. Only explicitly chosen, inherited or submitted
      // custom ids join the catalogue; disabled entries and relay aliases cannot bypass it.
      const known = new Set(catalogue.flatMap(model => [model.id, ...Object.values(model.relayNames).filter((name): name is string => name !== null)]))
      const chosen = [...customModels, ...Object.values(resolved.item),
        ...Object.values(resolved.effective).map(value => value.model), ...Object.values(inheritedDefaults.effective).map(value => value.model)]
      const custom = [...new Set(chosen)].filter((id): id is string => Boolean(id) && !known.has(id!))
      const candidates: (Pick<LanguageModelEntry, 'id'> & Partial<LanguageModelEntry>)[] = [...catalogue.filter(model => model.enabled), ...custom.map(id => ({ id }))]
      items = candidates.flatMap(model => {
        const serving = binding.usable ? binding.members.filter(member => member.provider === 'openai_compatible'
          && upstreamModelName(catalogue, member.upstream, model.id) !== null
          && (!member.allowedModels?.length || member.allowedModels.includes(model.id))) : []
        return serving.length ? [{ id: model.id, ...(model.displayName ? { displayName: model.displayName } : {}),
          ...(model.pick ? { pick: model.pick } : {}), ...(model.note ? { note: model.note } : {}),
          ...(model.vendor ? { vendor: model.vendor } : {}), ...(model.vision !== undefined ? { vision: model.vision } : {}), ...(model.video !== undefined ? { video: model.video } : {}), ...(model.audio !== undefined ? { audio: model.audio } : {}),
          connections: serving.map(member => ({ id: member.credentialId, label: connections.find(item => item.id === member.credentialId)?.label ?? member.credentialId })),
        }] : []
      })
    }
    const effective = Object.fromEntries(LANGUAGE_MODEL_ROLES.map(role => [role, {
      ...resolved.effective[role], available: items.some(item => item.id === resolved.effective[role].model && fitsRole(item, role)),
    }])) as AccountLanguageModelsResponse['effective']
    const inherited = Object.fromEntries(LANGUAGE_MODEL_ROLES.map(role => [role, {
      ...inheritedDefaults.effective[role], available: items.some(item => item.id === inheritedDefaults.effective[role].model && fitsRole(item, role)),
    }])) as AccountLanguageModelsResponse['inherited']
    return { ...resolved, effective, inherited, source: binding.source, items }
  }

  async assertSelectable(accountId: string, model: string, role: LanguageModelRole = 'script'): Promise<void> {
    const view = await this.view(accountId, {}, [model])
    if (!view.items.some(item => item.id === model && fitsRole(item, role))) throw unavailableLanguageModel(model, role)
  }

  async update(accountId: string, input: UpdateLanguageModelPreferences): Promise<AccountLanguageModelsResponse> {
    if (input.scope) await this.requireScope(accountId, input.scope)
    const view = await this.view(accountId, {}, Object.values(input.values).filter((model): model is string => typeof model === 'string'))
    for (const role of LANGUAGE_MODEL_ROLES) {
      if (input.scope && role !== 'assistant' && input.values[role] !== undefined) {
        throw new HttpError(422, 'LANGUAGE_MODEL_SCOPE_INVALID', 'Only the assistant model may be overridden for a workspace.')
      }
      const model = input.values[role]
      if (model && !view.items.some(item => item.id === model && fitsRole(item, role))) throw unavailableLanguageModel(model, role, input.scope?.type)
    }
    if (Object.keys(input.values).length) await this.deps.repository.save(accountId, Object.fromEntries(Object.entries(input.values).filter(([, value]) => value !== undefined)), input.scope)
    return this.view(accountId, input.scope ? { [input.scope.type === 'workflow' ? 'workflowId' : 'projectId']: input.scope.id } : {})
  }

  private async requireScope(accountId: string, scope: LanguageModelPreferenceScope) {
    const resource = scope.type === 'project' ? await this.deps.projects.findById(accountId, scope.id) : await this.deps.workflows.findById(scope.id)
    if (!resource || (scope.type === 'workflow' && resource.accountId !== accountId)) throw new HttpError(404, 'LANGUAGE_MODEL_SCOPE_NOT_FOUND', 'Workspace not found.')
  }
}
