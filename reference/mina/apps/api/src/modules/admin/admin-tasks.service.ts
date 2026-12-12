import type {
  AdminTaskAggregate,
  AdminTaskAggregateQuery,
  AdminTaskDetail,
  AdminTaskListQuery,
  AdminTaskListResponse,
} from '@mina/contracts/modules/admin'
import type { MinaLocale } from '@mina/i18n'

import { HttpError } from '../../lib/http/http-error'
import { localizeErrorDetails } from '../../lib/http/localized-error'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import type { MediaObjectService } from '../media/media-object.service'
import type { AdminTasksRepository } from './admin-tasks.repository'

const mediaObjectUrlPattern = /^mina:\/\/media\/([^/?#]+)$/

const taskNotFound = (): HttpError =>
  new HttpError(404, 'TASK_NOT_FOUND', {
    fallbackMessage: 'Task not found.',
    messageKey: 'api_error_not_found',
  })

const resourceNotFound = (): HttpError =>
  new HttpError(404, 'TASK_RESOURCE_NOT_FOUND', {
    fallbackMessage: 'Task media resource not found.',
    messageKey: 'api_error_media_object_not_found',
  })

const invalidRange = (path: string, message: string): HttpError =>
  new HttpError(400, 'VALIDATION_FAILED', {
    fallbackMessage: message,
    issues: [{ code: 'INVALID', message, path: [path] }],
    messageKey: 'api_error_validation_failed',
  })

/**
 * A range whose ends are crossed silently returns nothing, which reads as "no
 * such tasks" rather than as "you typed the range backwards". Both ranges are
 * checked here rather than in the schema so the message names the field.
 */
const assertValidRanges = (query: AdminTaskAggregateQuery): void => {
  const from = query.createdFrom ? new Date(query.createdFrom).getTime() : undefined
  const to = query.createdTo ? new Date(query.createdTo).getTime() : undefined
  if (from !== undefined && to !== undefined && from > to) {
    throw invalidRange('createdFrom', 'The task date range is invalid.')
  }
  if (query.costMin !== undefined && query.costMax !== undefined && query.costMin > query.costMax) {
    throw invalidRange('costMin', 'The task cost range is invalid.')
  }
}

/**
 * The platform task console: every account's image and video generation in one
 * searchable list, with the facet counts for the same filter. Read-only on
 * purpose — moderation acts on the account, in the user console, not on
 * individual runs here.
 */
export class AdminTasksService {
  constructor(
    private readonly repository: AdminTasksRepository,
    private readonly mediaObjects: MediaObjectService,
  ) {}

  async listTasks(
    actor: AuthActor,
    query: AdminTaskListQuery,
    locale?: MinaLocale,
  ): Promise<AdminTaskListResponse> {
    assertAdmin(actor)
    assertValidRanges(query)
    const { items, totalCount } = await this.repository.listTasks(query)
    return {
      items: items.map((item) => (item.error && locale
        ? { ...item, error: localizeErrorDetails(item.error, locale) }
        : item)),
      limit: query.limit,
      offset: query.offset,
      totalCount,
    }
  }

  async aggregateTasks(actor: AuthActor, query: AdminTaskAggregateQuery): Promise<AdminTaskAggregate> {
    assertAdmin(actor)
    assertValidRanges(query)
    return this.repository.aggregateTasks(query)
  }

  async getTaskDetail(actor: AuthActor, taskId: string, locale?: MinaLocale): Promise<AdminTaskDetail> {
    assertAdmin(actor)
    const record = await this.repository.findTask(taskId)
    if (!record) {
      throw taskNotFound()
    }
    const [resources, transactions] = await Promise.all([
      this.repository.listTaskResources(taskId),
      this.repository.listTaskTransactions(taskId),
    ])
    return {
      owner: record.owner,
      resources,
      task: record.task.error && locale
        ? { ...record.task, error: localizeErrorDetails(record.task.error, locale) }
        : record.task,
      transactions,
    }
  }

  /**
   * A short-lived read URL for one resource of one task.
   *
   * This is the single place where an administrator reads another account's
   * media, and it is deliberately narrow: the resource must belong to the task
   * named in the path, so the console can show what a run produced without the
   * admin role turning into a key to every object in storage. Provider-hosted
   * outputs that were never mirrored into storage are returned as their own
   * URL, which is all the platform ever had for them.
   */
  async createResourceReadUrl(
    actor: AuthActor,
    input: { expiresInSeconds: number; resourceId: string; responseCacheControl?: string; taskId: string },
  ): Promise<string> {
    assertAdmin(actor)
    const resources = await this.repository.listTaskResources(input.taskId)
    const resource = resources.find((item) => item.id === input.resourceId)
    if (!resource) {
      throw resourceNotFound()
    }
    const mediaObjectId = resource.mediaObjectId ?? mediaObjectUrlPattern.exec(resource.url)?.[1]
    if (!mediaObjectId) {
      if (/^https?:\/\//i.test(resource.url)) {
        return resource.url
      }
      throw resourceNotFound()
    }
    return this.mediaObjects.createReadUrlForViewer(
      {
        actorAccountId: actor.accountId,
        mediaObjectId,
        options: {
          expiresInSeconds: input.expiresInSeconds,
          ...(input.responseCacheControl ? { responseCacheControl: input.responseCacheControl } : {}),
        },
      },
      // The administrator reads under the owning account on purpose; the task
      // scoping above is what keeps that from being a blanket media grant.
      async (mediaObject) => mediaObject.accountId,
    )
  }
}
