import type { Task } from '@mina/contracts/modules/tasks'

/**
 * Outbound port for pushing settled task transitions to whoever is watching them live.
 *
 * The task module owns *when* a status becomes observable, but not *who* observes it: the
 * workflow module maps a task back to its canvas node and puts it on the workflow event bus.
 * Keeping the port here lets the task lifecycle announce each transition the moment it commits,
 * without the task module importing the workflow module.
 */
export interface TaskStatusPublisher {
  publishTaskStatusUpdates(tasks: readonly Task[]): Promise<void>
}
