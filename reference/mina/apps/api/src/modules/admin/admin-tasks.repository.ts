import type {
  AdminTaskAggregate,
  AdminTaskAggregateQuery,
  AdminTaskListItem,
  AdminTaskListQuery,
  AdminTaskOwner,
} from '@mina/contracts/modules/admin'
import type { BillingTransaction } from '@mina/contracts/modules/billing'
import type { Task, TaskResource } from '@mina/contracts/modules/tasks'

export interface AdminTaskListResult {
  items: AdminTaskListItem[]
  totalCount: number
}

export interface AdminTaskRecord {
  owner: AdminTaskOwner
  task: Task
}

export interface AdminTasksRepository {
  /** The facet counts and totals for the same filter the list ran with. */
  aggregateTasks(query: AdminTaskAggregateQuery): Promise<AdminTaskAggregate>
  findTask(taskId: string): Promise<AdminTaskRecord | undefined>
  /** The ledger entries a task produced: its hold, capture and refund. */
  listTaskTransactions(taskId: string): Promise<BillingTransaction[]>
  listTaskResources(taskId: string): Promise<TaskResource[]>
  listTasks(query: AdminTaskListQuery): Promise<AdminTaskListResult>
}
