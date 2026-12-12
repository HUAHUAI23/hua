import { useQuery } from '@tanstack/react-query'
import type {
  AdminTaskAggregate,
  AdminTaskAggregateQuery,
  AdminTaskDetail,
  AdminTaskListQuery,
  AdminTaskListResponse,
} from '@mina/contracts/modules/admin'

import { aggregateAdminTasks, getAdminTaskDetail, listAdminTasks } from '../api/admin.client'
import { adminKeys } from '../api/admin-keys'

export const useAdminTasks = (query: AdminTaskListQuery, enabled = true) =>
  useQuery<AdminTaskListResponse, Error>({
    enabled,
    // The table stays populated while the next page or a changed filter loads,
    // so narrowing a filter never drops the operator back to a skeleton.
    placeholderData: (previous) => previous,
    queryFn: () => listAdminTasks(query),
    queryKey: adminKeys.taskList(query),
  })

/**
 * The facet counts for the filter the table is showing. It is a separate
 * request from the page because paging must not re-run the aggregation — the
 * query key deliberately excludes limit, offset and sort.
 */
export const useAdminTaskAggregate = (query: AdminTaskAggregateQuery, enabled = true) =>
  useQuery<AdminTaskAggregate, Error>({
    enabled,
    placeholderData: (previous) => previous,
    queryFn: () => aggregateAdminTasks(query),
    queryKey: adminKeys.taskAggregate(query),
  })

export const useAdminTaskDetail = (taskId: string | undefined) =>
  useQuery<AdminTaskDetail, Error>({
    enabled: Boolean(taskId),
    queryFn: () => getAdminTaskDetail(taskId ?? ''),
    queryKey: adminKeys.taskDetail(taskId ?? ''),
  })
