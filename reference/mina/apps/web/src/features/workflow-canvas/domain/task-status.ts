import type { TaskStatus } from '@mina/contracts/modules/tasks'

const TERMINAL_TASK_STATUSES: ReadonlySet<TaskStatus> = new Set<TaskStatus>(['succeeded', 'failed', 'cancelled'])

/** A task in one of these statuses is finished for good and can never go back to running. */
export const isTerminalTaskStatus = (status: TaskStatus | undefined): boolean =>
  status !== undefined && TERMINAL_TASK_STATUSES.has(status)
