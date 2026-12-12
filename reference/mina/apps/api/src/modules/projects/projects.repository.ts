import type { Project, ProjectWorkflow, ProjectWithWorkflows } from '@mina/contracts/modules/projects'
import type { WorkflowSummary } from '@mina/contracts/modules/workflows'

export interface CreateProjectRecordInput {
  assistantModel?: string
  /** Whether project lists show it; true when absent. */
  listed?: boolean
  accountId: string
  id: string
  name: string
  timestamp: string
}

export interface ProjectRepository {
  addWorkflow(input: {
    accountId: string
    projectId: string
    timestamp: string
    workflowId: string
  }): Promise<ProjectWithWorkflows | undefined>
  create(input: CreateProjectRecordInput & { workflowIds: string[] }): Promise<ProjectWithWorkflows>
  /** Shows or hides a project in lists; nothing else about it changes. */
  setListed(input: { accountId: string; projectId: string; listed: boolean; timestamp: string }): Promise<boolean>
  /** Delete the complete project production graph, including member canvases and scoped production data. */
  delete(input: { accountId: string; projectId: string; timestamp: string }): Promise<boolean>
  deletePreservingWorkflows(input: { accountId: string; projectId: string; timestamp: string }): Promise<boolean>
  findById(accountId: string, projectId: string): Promise<ProjectWithWorkflows | undefined>
  /** Load a project with its workflows regardless of owner; used for "shared with me". */
  findByIdUnscoped(projectId: string): Promise<ProjectWithWorkflows | undefined>
  findWorkflowMembership(accountId: string, workflowId: string): Promise<ProjectWorkflow | undefined>
  listOverview(accountId: string): Promise<{
    projects: ProjectWithWorkflows[]
    ungroupedWorkflows: WorkflowSummary[]
  }>
  removeWorkflow(input: { accountId: string; projectId: string; workflowId: string }): Promise<boolean>
  update(input: { accountId: string; name: string; projectId: string; timestamp: string }): Promise<ProjectWithWorkflows | undefined>
}

export type ProjectRecord = Project
