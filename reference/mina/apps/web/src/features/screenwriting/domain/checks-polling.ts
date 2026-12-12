import { TaskStatusPolling, type TaskPollState } from '../../../lib/task-status-polling'

type PollState = TaskPollState & { data?: { stageRun: { status: string } } | undefined }

export class ScriptChecksPolling {
  private readonly schedule: TaskStatusPolling
  constructor(random = Math.random) { this.schedule = new TaskStatusPolling(random) }

  interval(scope: string, state: PollState): number | false {
    return this.schedule.interval(scope, state, state.data?.stageRun.status === 'running')
  }
}
