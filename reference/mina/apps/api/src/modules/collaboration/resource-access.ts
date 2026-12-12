import type { MediaObject } from '../media/media-object'
import { HttpError } from '../../lib/http/http-error'
import type { AccessAuthorizer } from './access-authorizer'

export interface CollaborationActor {
  accountId: string
  userId: string
}

/**
 * Maps a task id to its owning workflow for authorization. Structurally
 * satisfied by the workflow node-task repository's `findTaskRuntimeLink`, so the
 * repository can be passed directly with no adapter.
 */
export interface TaskWorkflowLinkReader {
  findTaskRuntimeLink(taskId: string): Promise<{ workflowId: string } | undefined>
}

/**
 * The single convergence point for authorizing reads/writes of resources that
 * hang off a workflow (tasks today; extensible to other workflow-linked
 * resources). It maps the resource to its workflow and delegates to the
 * `AccessAuthorizer`, returning the owner account the caller should operate
 * under. Standalone resources with no workflow stay owner-scoped.
 *
 * Keeping this logic here — rather than re-deriving "resource -> workflow ->
 * owner account" in each route — is what makes collaboration access uniform:
 * every workflow-linked surface authorizes the same way and bills/reads under
 * the resolved owner account.
 */
export class CollaborationResourceAccess {
  constructor(
    private readonly authorizer: AccessAuthorizer,
    private readonly taskWorkflowLink: TaskWorkflowLinkReader,
  ) {}

  /** Owner account to read a task under; authorizes the actor via the task's workflow. */
  async resolveTaskReadAccount(actor: CollaborationActor, taskId: string): Promise<string> {
    const workflowId = await this.workflowIdForTask(taskId)
    if (!workflowId) {
      // Standalone task: only its owner can read it (the task lookup enforces this).
      return actor.accountId
    }
    return (await this.authorizer.resolveWorkflowAccess(actor.userId, workflowId)).ownerAccountId
  }

  /** Owner account to mutate a task under (e.g. cancel); requires editor on the task's workflow. */
  async resolveTaskEditAccount(actor: CollaborationActor, taskId: string): Promise<string> {
    const workflowId = await this.workflowIdForTask(taskId)
    if (!workflowId) {
      return actor.accountId
    }
    return (await this.authorizer.requireWorkflowRole(actor.userId, workflowId, 'editor')).ownerAccountId
  }

  /**
   * Owner account to read a media object under. Cross-account media access is
   * intentionally resource-scoped: a collaborator may read media explicitly
   * attached to an accessible workflow, not arbitrary media in that owner
   * account.
   */
  async resolveMediaReadAccount(
    actor: CollaborationActor,
    mediaObject: Pick<MediaObject, 'accountId' | 'sourceTaskId' | 'workflowId'>,
  ): Promise<string | undefined> {
    if (mediaObject.accountId === actor.accountId) {
      return actor.accountId
    }
    const workflowId =
      mediaObject.workflowId ??
      (mediaObject.sourceTaskId ? await this.workflowIdForTask(mediaObject.sourceTaskId) : undefined)
    if (!workflowId) {
      return undefined
    }
    try {
      return (await this.authorizer.resolveWorkflowAccess(actor.userId, workflowId)).ownerAccountId
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) {
        return undefined
      }
      throw error
    }
  }

  private async workflowIdForTask(taskId: string): Promise<string | undefined> {
    return (await this.taskWorkflowLink.findTaskRuntimeLink(taskId))?.workflowId
  }
}
