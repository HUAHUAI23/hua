import type { WorkflowPreviewImage, WorkflowSummary } from '@mina/contracts/modules/workflows'

export interface WorkflowPreviewRepository {
  // Keyed purely by workflow id: callers pass already-authorized ids (own +
  // shared), which may span multiple owner accounts, so the preview lookup must
  // not be scoped to a single account.
  listLatestImagePreviews(workflowIds: readonly string[]): Promise<Map<string, WorkflowPreviewImage>>
}

export class WorkflowPreviewHydrator {
  constructor(private readonly previews: WorkflowPreviewRepository) {}

  async hydrate(workflows: readonly WorkflowSummary[]): Promise<WorkflowSummary[]> {
    if (workflows.length === 0) {
      return []
    }
    const workflowIds = workflows.map((workflow) => workflow.id)
    const previewsByWorkflow = await this.previews.listLatestImagePreviews(workflowIds)
    return workflows.map((workflow) => {
      const previewImage = previewsByWorkflow.get(workflow.id)
      return previewImage ? { ...workflow, previewImage } : workflow
    })
  }
}
