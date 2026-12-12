import type {
  CreateProjectFromWorkflowsInput,
  CreateProjectInput,
  ProjectWithWorkflows,
  UpdateProjectInput,
} from '@mina/contracts/modules/projects'
import type { MovedStoryAsset } from '@mina/contracts/modules/story-assets'
import type { WorkflowSummary } from '@mina/contracts/modules/workflows'

import { withoutEpisodeWorkflows, type EpisodeWorkflowReader } from '../workflows/workflow-list-visibility'
import { HttpError } from '../../lib/http/http-error'
import type { WorkflowDefinitionRepository } from '../workflows/repositories/workflow-definition.repository'
import type { WorkflowPreviewHydrator } from '../workflows/workflow-preview-hydrator'
import type { ProductionLifecycleRepository } from './production-lifecycle.repository'
import type { ProjectRepository } from './projects.repository'

const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

export interface StoryAssetScopeMigrator {
  moveWorkflowAssetsToProject(accountId: string, workflowId: string, projectId: string): Promise<{ moved: MovedStoryAsset[] }>
  restoreWorkflowAssetsFromProject(input: {
    accountId: string
    moved: MovedStoryAsset[]
    projectId: string
    workflowId: string
  }): Promise<void>
}

/**
 * Tells the project board which canvases belong to an episode and
 * which projects are series. Episode canvases are managed inside their
 * episode in the studio, so they are filtered out of the loose-canvas
 * grids rather than appearing twice under two different mental models.
 */
export interface EpisodeCanvasReader extends EpisodeWorkflowReader {
  listSeriesProjectIds(accountId: string, projectIds: string[]): Promise<string[]>
}

/** Lists the resources shared with a user, for the "shared with me" overview. */
export interface CollaborationGrantsReader {
  listProjectGrantIdsForUser(userId: string): Promise<string[]>
  listWorkflowGrantIdsForUser(userId: string): Promise<string[]>
  listResourcesWithCollaborators(input: {
    projectIds: string[]
    workflowIds: string[]
  }): Promise<{ projectIds: string[]; workflowIds: string[] }>
}

export class ProjectsService {
  private languageModelPolicy?: { assertSelectable(accountId: string, model: string, role: 'assistant'): Promise<void> }
  useLanguageModelPolicy(policy: NonNullable<typeof this.languageModelPolicy>) { this.languageModelPolicy = policy }

  constructor(
    private readonly projects: ProjectRepository,
    private readonly workflows: WorkflowDefinitionRepository,
    private readonly workflowPreviewHydrator: WorkflowPreviewHydrator,
    private readonly collaborationGrants: CollaborationGrantsReader,
    private readonly productionLifecycle: ProductionLifecycleRepository,
    private readonly storyAssetScopeMigrator?: StoryAssetScopeMigrator,
    private readonly episodeCanvases?: EpisodeCanvasReader,
  ) {}

  async addWorkflow(accountId: string, projectId: string, workflowId: string): Promise<ProjectWithWorkflows> {
    await this.requireProject(accountId, projectId)
    await this.requireWorkflow(accountId, workflowId)
    await this.assertWorkflowAvailable(accountId, workflowId)

    try {
      const project = await this.projects.addWorkflow({
        accountId,
        projectId,
        timestamp: nowIso(),
        workflowId,
      })
      if (!project) {
        throw this.projectNotFound()
      }
      try {
        await this.moveWorkflowAssetsToProject(accountId, workflowId, projectId)
      } catch (error) {
        await this.projects.removeWorkflow({ accountId, projectId, workflowId })
        throw error
      }
      return this.hydrateProject(project)
    } catch (error) {
      if (error instanceof HttpError) {
        throw error
      }
      await this.assertWorkflowAvailable(accountId, workflowId)
      throw error
    }
  }

  /** `listed: false` keeps the project out of project lists; it is otherwise an ordinary project. */
  async createProject(accountId: string, input: CreateProjectInput, options: { listed?: boolean } = {}): Promise<ProjectWithWorkflows> {
    if (input.assistantModel) await this.languageModelPolicy?.assertSelectable(accountId, input.assistantModel, 'assistant')
    const workflowIds = this.uniqueWorkflowIds(input.workflowIds)
    for (const workflowId of workflowIds) {
      await this.requireWorkflow(accountId, workflowId)
      await this.assertWorkflowAvailable(accountId, workflowId)
    }

    const timestamp = nowIso()
    const project = await this.projects.create({
      accountId,
      id: createId('project'),
      name: input.name,
      ...(input.assistantModel ? { assistantModel: input.assistantModel } : {}),
      ...(options.listed === false ? { listed: false } : {}),
      timestamp,
      workflowIds,
    })
    const completedMoves: Array<{ workflowId: string; moved: MovedStoryAsset[] }> = []
    try {
      for (const workflowId of workflowIds) {
        const result = await this.moveWorkflowAssetsToProject(accountId, workflowId, project.id)
        if (result.moved.length > 0) {
          completedMoves.push({ moved: result.moved, workflowId })
        }
      }
    } catch (error) {
      await this.restoreWorkflowAssetMoves(accountId, project.id, completedMoves)
      await this.projects.deletePreservingWorkflows({ accountId, projectId: project.id, timestamp: nowIso() })
      throw error
    }
    return this.hydrateProject(project)
  }

  async createProjectFromWorkflows(
    accountId: string,
    input: CreateProjectFromWorkflowsInput,
  ): Promise<ProjectWithWorkflows> {
    if (input.sourceWorkflowId === input.targetWorkflowId) {
      throw new HttpError(422, 'PROJECT_DISTINCT_WORKFLOWS_REQUIRED', {
        fallbackMessage: 'Choose two different canvases to create a project.',
        messageKey: 'api_error_project_distinct_workflows_required',
      })
    }

    const source = await this.requireWorkflow(accountId, input.sourceWorkflowId)
    const target = await this.requireWorkflow(accountId, input.targetWorkflowId)
    await this.assertWorkflowAvailable(accountId, source.id)
    await this.assertWorkflowAvailable(accountId, target.id)

    return this.createProject(accountId, {
      name: input.name?.trim() || this.defaultProjectName(source, target),
      workflowIds: [target.id, source.id],
    })
  }

  async setListed(accountId: string, projectId: string, listed: boolean): Promise<void> {
    const changed = await this.projects.setListed({ accountId, projectId, listed, timestamp: nowIso() })
    if (!changed) throw new HttpError(404, 'PROJECT_NOT_FOUND', { fallbackMessage: 'Project not found.', messageKey: 'api_error_project_not_found' })
  }

  async deleteProject(accountId: string, projectId: string): Promise<void> {
    const deleted = await this.productionLifecycle.deleteProject({ accountId, projectId, timestamp: nowIso() })
    if (!deleted) {
      throw this.projectNotFound()
    }
  }

  async getProject(accountId: string, projectId: string): Promise<ProjectWithWorkflows> {
    const project = await this.hydrateProject(await this.requireProject(accountId, projectId))
    const [withoutEpisodes] = await this.withoutEpisodeCanvases([project])
    return withoutEpisodes ?? project
  }

  async listOverview(userId: string, accountId: string) {
    const owned = await this.projects.listOverview(accountId)
    const shared = await this.loadSharedResources(userId, owned)
    const ownedShared = await this.markOwnedSharedResources(owned)

    const [projects, ungroupedWorkflows] = await Promise.all([
      this.withoutEpisodeCanvases([...ownedShared.projects, ...shared.projects]),
      withoutEpisodeWorkflows([...ownedShared.ungroupedWorkflows, ...shared.ungroupedWorkflows], this.episodeCanvases),
    ])
    const workflows = [...ungroupedWorkflows, ...projects.flatMap((project) => project.workflows)]
    const hydratedWorkflows = await this.workflowPreviewHydrator.hydrate(workflows)
    const workflowsById = new Map(hydratedWorkflows.map((workflow) => [workflow.id, workflow]))

    const hydratedProjects = projects.map((project) => ({
      ...project,
      workflows: project.workflows.map((workflow) => workflowsById.get(workflow.id) ?? workflow),
    }))
    return {
      projects: hydratedProjects,
      ungroupedWorkflows: ungroupedWorkflows.map((workflow) => workflowsById.get(workflow.id) ?? workflow),
    }
  }

  /**
   * Drops episode canvases from project workflow lists and flags the
   * projects that have episodes, so the board can send series projects
   * to the studio instead of into the canvas grid.
   */
  private async withoutEpisodeCanvases(projects: ProjectWithWorkflows[]): Promise<ProjectWithWorkflows[]> {
    if (!projects.length) return projects
    const byOwner = new Map<string, string[]>()
    for (const project of projects) {
      const ids = byOwner.get(project.accountId) ?? []
      ids.push(project.id)
      byOwner.set(project.accountId, ids)
    }
    const [visibleWorkflows, seriesProjectIds] = await Promise.all([
      withoutEpisodeWorkflows(projects.flatMap(project => project.workflows), this.episodeCanvases),
      Promise.all([...byOwner].map(([accountId, ids]) => this.episodeCanvases?.listSeriesProjectIds(accountId, ids) ?? [])),
    ])
    const visibleIds = new Set(visibleWorkflows.map(workflow => workflow.id))
    const seriesIds = new Set(seriesProjectIds.flat())
    return projects.map(project => ({
      ...project,
      ...(seriesIds.has(project.id) ? { isSeries: true } : {}),
      workflows: project.workflows.filter(workflow => visibleIds.has(workflow.id)),
    }))
  }

  /**
   * Marks the owner's own projects/canvases that they have shared with other
   * collaborators ("shared by me"), so the UI can badge them distinctly from
   * resources shared *with* the user.
   */
  private async markOwnedSharedResources(
    owned: { projects: ProjectWithWorkflows[]; ungroupedWorkflows: WorkflowSummary[] },
  ): Promise<{ projects: ProjectWithWorkflows[]; ungroupedWorkflows: WorkflowSummary[] }> {
    // Include canvases nested in projects so a project card reflects a shared
    // child, and the project-detail canvas cards can be badged too.
    const withCollaborators = await this.collaborationGrants.listResourcesWithCollaborators({
      projectIds: owned.projects.map((project) => project.id),
      workflowIds: [
        ...owned.ungroupedWorkflows.map((workflow) => workflow.id),
        ...owned.projects.flatMap((project) => project.workflows.map((workflow) => workflow.id)),
      ],
    })
    const sharedProjectIds = new Set(withCollaborators.projectIds)
    const sharedWorkflowIds = new Set(withCollaborators.workflowIds)
    const markWorkflow = (workflow: WorkflowSummary): WorkflowSummary =>
      sharedWorkflowIds.has(workflow.id) ? { ...workflow, sharedByMe: true } : workflow
    return {
      projects: owned.projects.map((project) => {
        const sharedByMe =
          sharedProjectIds.has(project.id) ||
          project.workflows.some((workflow) => sharedWorkflowIds.has(workflow.id))
        return {
          ...project,
          ...(sharedByMe ? { sharedByMe: true } : {}),
          workflows: project.workflows.map(markWorkflow),
        }
      }),
      ungroupedWorkflows: owned.ungroupedWorkflows.map(markWorkflow),
    }
  }

  /**
   * Resources shared with the user via collaboration grants ("shared with me"):
   * projects shared directly (with their canvases) plus canvases shared
   * directly that are not already visible under an owned/shared project.
   */
  private async loadSharedResources(
    userId: string,
    owned: { projects: ProjectWithWorkflows[]; ungroupedWorkflows: WorkflowSummary[] },
  ): Promise<{ projects: ProjectWithWorkflows[]; ungroupedWorkflows: WorkflowSummary[] }> {
    const [projectGrantIds, workflowGrantIds] = await Promise.all([
      this.collaborationGrants.listProjectGrantIdsForUser(userId),
      this.collaborationGrants.listWorkflowGrantIdsForUser(userId),
    ])

    const ownedProjectIds = new Set(owned.projects.map((project) => project.id))
    const sharedProjects = (
      await Promise.all(
        projectGrantIds
          .filter((projectId) => !ownedProjectIds.has(projectId))
          .map((projectId) => this.projects.findByIdUnscoped(projectId)),
      )
    )
      .filter((project): project is ProjectWithWorkflows => Boolean(project))
      // Tag shared resources so the UI can mark them (the owner's own list is untagged).
      .map((project) => ({
        ...project,
        shared: true,
        workflows: project.workflows.map((workflow) => ({ ...workflow, shared: true })),
      }))

    const visibleWorkflowIds = new Set<string>([
      ...owned.ungroupedWorkflows.map((workflow) => workflow.id),
      ...owned.projects.flatMap((project) => project.workflows.map((workflow) => workflow.id)),
      ...sharedProjects.flatMap((project) => project.workflows.map((workflow) => workflow.id)),
    ])
    const sharedWorkflows = (
      await Promise.all(
        workflowGrantIds
          .filter((workflowId) => !visibleWorkflowIds.has(workflowId))
          .map((workflowId) => this.workflows.findById(workflowId)),
      )
    )
      .filter((workflow): workflow is WorkflowSummary => Boolean(workflow))
      .map((workflow) => ({ ...workflow, shared: true }))

    return { projects: sharedProjects, ungroupedWorkflows: sharedWorkflows }
  }

  async removeWorkflow(accountId: string, projectId: string, workflowId: string): Promise<void> {
    await this.requireProject(accountId, projectId)
    const removed = await this.projects.removeWorkflow({ accountId, projectId, workflowId })
    if (!removed) {
      throw new HttpError(404, 'PROJECT_WORKFLOW_NOT_FOUND', {
        fallbackMessage: 'Canvas is not in this project.',
        messageKey: 'api_error_project_workflow_not_found',
      })
    }
  }

  async updateProject(accountId: string, projectId: string, input: UpdateProjectInput): Promise<ProjectWithWorkflows> {
    const project = await this.projects.update({
      accountId,
      name: input.name,
      projectId,
      timestamp: nowIso(),
    })
    if (!project) {
      throw this.projectNotFound()
    }
    if (input.listed !== undefined) await this.projects.setListed({ accountId, projectId, listed: input.listed, timestamp: nowIso() })
    return this.hydrateProject(project)
  }

  private async hydrateProject(project: ProjectWithWorkflows): Promise<ProjectWithWorkflows> {
    return {
      ...project,
      workflows: await this.workflowPreviewHydrator.hydrate(project.workflows),
    }
  }

  private async moveWorkflowAssetsToProject(
    accountId: string,
    workflowId: string,
    projectId: string,
  ): Promise<{ moved: MovedStoryAsset[] }> {
    if (!this.storyAssetScopeMigrator) {
      return { moved: [] }
    }
    return this.storyAssetScopeMigrator.moveWorkflowAssetsToProject(accountId, workflowId, projectId)
  }

  private async restoreWorkflowAssetMoves(
    accountId: string,
    projectId: string,
    moves: Array<{ workflowId: string; moved: MovedStoryAsset[] }>,
  ): Promise<void> {
    for (let index = moves.length - 1; index >= 0; index -= 1) {
      const move = moves[index]
      if (!move) {
        continue
      }
      await this.storyAssetScopeMigrator?.restoreWorkflowAssetsFromProject({
        accountId,
        moved: move.moved,
        projectId,
        workflowId: move.workflowId,
      })
    }
  }

  private async assertWorkflowAvailable(accountId: string, workflowId: string): Promise<void> {
    const membership = await this.projects.findWorkflowMembership(accountId, workflowId)
    if (membership) {
      throw new HttpError(409, 'WORKFLOW_ALREADY_IN_PROJECT', {
        fallbackMessage: 'Canvas is already in a project.',
        messageKey: 'api_error_workflow_already_in_project',
      })
    }
  }

  private defaultProjectName(source: WorkflowSummary, target: WorkflowSummary): string {
    return `${target.name} + ${source.name}`.slice(0, 120)
  }

  private projectNotFound(): HttpError {
    return new HttpError(404, 'PROJECT_NOT_FOUND', {
      fallbackMessage: 'Project not found.',
      messageKey: 'api_error_project_not_found',
    })
  }

  private async requireProject(accountId: string, projectId: string): Promise<ProjectWithWorkflows> {
    const project = await this.projects.findById(accountId, projectId)
    if (!project) {
      throw this.projectNotFound()
    }
    return project
  }

  private async requireWorkflow(accountId: string, workflowId: string): Promise<WorkflowSummary> {
    const workflow = await this.workflows.findById(workflowId)
    if (!workflow || workflow.accountId !== accountId) {
      throw new HttpError(404, 'WORKFLOW_NOT_FOUND', {
        fallbackMessage: 'Workflow not found.',
        messageKey: 'api_error_workflow_not_found',
      })
    }
    return workflow
  }

  private uniqueWorkflowIds(workflowIds: string[]): string[] {
    return Array.from(new Set(workflowIds))
  }
}
