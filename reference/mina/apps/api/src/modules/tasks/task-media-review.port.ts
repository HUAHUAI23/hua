/**
 * The one way the task module reaches 真人素材备案 (docs/design/media-review). A real-person task
 * waits in `preparing` while its media are registered with the upstream that will generate it,
 * then sends the registered references and only goes to connections that can see them. The task
 * module owns the task's states; what registering means, per upstream, lives behind this port.
 */
import type { Task } from '@mina/contracts/modules/tasks'
import type { MessageParams } from '@mina/i18n'

import type { ParsedTask } from './models/model-spec'
import type { ConnectionFilter } from './routing/channel-selector'

export type TaskReviewCheck =
  | { state: 'pending'; total: number; ready: number }
  | { state: 'ready' }
  | { state: 'failed'; code: string; message: string; params?: MessageParams }

export interface TaskMediaReview {
  /**
   * The review space a new task's media go to, or undefined when the task needs no review (not in
   * real-person mode, or nothing to register). Throws when real-person mode is on but cannot run.
   */
  plan(task: Task, parsed: ParsedTask<Record<string, unknown>>, context: { workflowId?: string }): Promise<string | undefined>
  /** Registers what the task uses. Idempotent; `check` calls it again for a task that has none. */
  attach(task: Task): Promise<void>
  /** Where a preparing task stands. */
  check(task: Task): Promise<TaskReviewCheck>
  /** How many of a preparing task's media are registered; read-only. */
  progress(task: Task): Promise<{ total: number; ready: number } | undefined>
  /** The task with its registered media in place of the originals; throws when one is not ready. */
  resolve(task: Task): Promise<Task>
  /** The connections a real-person task may be sent to; undefined for any other task. */
  accept(task: Task): Promise<ConnectionFilter | undefined>
}
