/** Client plugin registering the `@hua/ui-tasks` bottom task bar into `shell.bottom`. */

import taskQueueRemote from '@hua/ui-tasks/remote'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@hua/ui-layout/client'
import { en, zh, type TasksLocaleKey } from './locales.ts'
import { TaskBar, type TaskBarActions } from './TaskBar.tsx'

export { en, zh, type TasksLocaleKey } from './locales.ts'
export { TaskBar, type TaskBarActions, type TaskBarProps } from './TaskBar.tsx'
export {
  buildSettlementNotice,
  filterTasks,
  formatTaskTime,
  isTaskActive,
  isTaskCancellable,
  isTaskRetryable,
  mapTaskErrorLocaleKey,
  mapTaskStatusLocaleKey,
  mergeTaskUpdate,
  resolveTaskProgress,
  sortTasks,
  summarizeTasks,
  type TaskCompletionNotice,
  type TaskProgressView,
  type TaskQueueFilterTab,
  type TaskQueueSummary,
} from './task-queue-model.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { huaTasks: TasksLocaleKey }
}

const NS = 'huaTasks'

/** Services required by the bottom task bar plugin. */
export const inject = ['slots', 'locale', 'remote']

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

/**
 * Mount the `taskQueue` remote handle and register the bottom task bar on `shell.bottom`.
 * @param ctx - Cordis Client context.
 * @returns Disposer releasing the mounted remote handle.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const dispose = await ctx.remote.$mount(taskQueueRemote)
  ctx.inject(['remote.taskQueue'], registerTaskBar)
  return async () => { await dispose() }
}

function registerTaskBar(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'hua-ui-tasks: locales')
  const resetListeners = new Set<() => void>()
  ctx.on('connection/reset', () => {
    for (const refresh of resetListeners) refresh()
  })

  const actions: TaskBarActions = {
    listTasks: () => ctx.remote.taskQueue.list(undefined).then(unwrap),
    cancelTask: taskId => ctx.remote.taskQueue.cancel({ taskId }).then(unwrap),
    retryTask: (taskId, options) => ctx.remote.taskQueue.retry({
      taskId,
      ...(options?.downloadOnly === true && { downloadOnly: true }),
      ...(options?.confirmUnknown === true ? { confirmUnknown: true } : {}),
    }).then(unwrap),
    watchTasks: onEvent => {
      const controller = new AbortController()
      void (async () => {
        try {
          for await (const event of ctx.remote.taskQueue.watch(controller.signal)) {
            if (controller.signal.aborted) break
            onEvent(event)
          }
        } catch (_error) {
          // Stream shutdown or reconnect is handled via connection/reset refresh.
        }
      })()
      return () => { controller.abort() }
    },
    onReset: refresh => {
      resetListeners.add(refresh)
      return () => { resetListeners.delete(refresh) }
    },
    locateNode: target => {
      ctx.emit('hua/canvas/navigate', target)
    },
  }

  ctx.slots.inject('shell.bottom', () => ctx.slots.register({
    name: 'shell.bottom',
    locale: NS,
    inject: () => ({ actions }),
  }, TaskBar))
}
