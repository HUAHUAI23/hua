import type { Task } from '@mina/contracts/modules/tasks'

import type { ProviderPollResult, ProviderStartResult, TaskProvider, TaskProviderControl } from './provider'
import type { TaskMediaReview } from '../task-media-review.port'

interface TaskMediaUrlResolver {
  resolve(task: Task): Promise<Task>
}

export class MediaResolvingTaskProvider implements TaskProvider {
  constructor(
    private readonly inner: TaskProvider,
    private readonly resolver: TaskMediaUrlResolver,
    /** A real-person task sends its registered media instead of signed URLs. */
    private readonly review?: Pick<TaskMediaReview, 'resolve'>,
  ) {}

  async cancel(task: Task, control?: TaskProviderControl): Promise<void> {
    control?.signal?.throwIfAborted()
    await this.inner.cancel?.(task, control)
  }

  async poll(task: Task, control?: TaskProviderControl): Promise<ProviderPollResult> {
    control?.signal?.throwIfAborted()
    return this.inner.poll(task, control)
  }

  async start(task: Task, control?: TaskProviderControl): Promise<ProviderStartResult> {
    control?.signal?.throwIfAborted()
    const signed = await this.resolver.resolve(task)
    const resolved = this.review ? await this.review.resolve(signed) : signed
    control?.signal?.throwIfAborted()
    return this.inner.start(resolved, control)
  }
}
