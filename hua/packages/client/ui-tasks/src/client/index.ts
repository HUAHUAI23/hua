/** Client plugin for the generation task entry, its list, and completion notices. */

import taskQueueRemote from '@hua/ui-tasks/remote'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { TranslateNS } from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-jobs/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@hua/ui-layout/client'
import type { TaskQueueItem } from '../types.ts'
import { en, zh, type TasksLocaleKey } from './locales.ts'
import { mapTaskErrorLocaleKey, taskName } from './task-queue-model.ts'
import { TaskStore, type TaskActions } from './task-store.ts'
import { TaskEntry } from './TaskEntry.tsx'
import { TaskNotices } from './TaskNotices.tsx'

export type { TasksLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { huaTasks: TasksLocaleKey }
}

const NS = 'huaTasks'
/** Job kind registered by `@hua/gen-tasks` for assistant tasks. */
const GENERATION_JOB = 'hua-generation'

/** Services required by the task plugin. */
export const inject = ['slots', 'locale', 'remote']

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

/**
 * Mount the `taskQueue` remote handle and register the task views.
 * @param ctx - Cordis Client context.
 * @returns Disposer releasing the mounted remote handle.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const dispose = await ctx.remote.$mount(taskQueueRemote)
  ctx.inject(['remote.taskQueue'], registerTasks)
  return async () => { await dispose() }
}

function registerTasks(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'hua-ui-tasks: locales')
  const t = ctx.locale.bind(NS)
  // The entry reports these tasks for every canvas, so the conversation's job list would count them twice.
  ctx.on('jobs/kind-hidden', kind => kind === GENERATION_JOB ? true : undefined)

  const actions: TaskActions = {
    listTasks: before => ctx.remote.taskQueue.list(before && { before }).then(unwrap),
    cancelTask: taskId => ctx.remote.taskQueue.cancel({ taskId }).then(unwrap),
    retryTask: (taskId, options) => ctx.remote.taskQueue.retry({ taskId, ...options }).then(unwrap),
    watchTasks: onEvent => {
      const controller = new AbortController()
      void (async () => {
        try {
          for await (const event of ctx.remote.taskQueue.watch(controller.signal)) {
            if (controller.signal.aborted) break
            onEvent(event)
          }
        } catch (_error) {
          // A dropped connection emits connection/reset, which opens a new watch and reloads the list.
        }
      })()
      return () => { controller.abort() }
    },
    onReset: refresh => ctx.on('connection/reset', refresh),
    locateNode: target => { ctx.emit('hua/canvas/navigate', target) },
    isViewing: ({ canvasId, nodeId, sessionId }) =>
      ctx.bail('hua/workspace/is-viewing', { canvasId, nodeId, ...(sessionId && { sessionId }) }) === true,
    notifySystem: task => { showSystemNotification(task, t) },
  }
  const store = new TaskStore(actions, typeof localStorage === 'undefined' ? undefined : localStorage)
  ctx.effect(() => store.start(), 'hua-ui-tasks: task watch')

  ctx.slots.inject('sidebar.footer.status', () => ctx.slots.register({
    name: 'sidebar.footer.status', id: 'hua-tasks', locale: NS, inject: () => ({ store, at: 'sidebar' as const }),
  }, TaskEntry))
  ctx.slots.inject('sidebar.leading.status', () => ctx.slots.register({
    name: 'sidebar.leading.status', id: 'hua-tasks', locale: NS, inject: () => ({ store, at: 'leading' as const }),
  }, TaskEntry))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'hua-tasks-notices', locale: NS, inject: () => ({ store }),
  }, TaskNotices))
}

function showSystemNotification(task: TaskQueueItem, t: TranslateNS<'huaTasks'>): void {
  if (typeof Notification !== 'function' || Notification.permission !== 'granted') return
  const name = taskName(task) ?? t('unnamedModel')
  const title = t(task.status === 'succeeded' ? 'noticeSucceeded' : task.status === 'unknown' ? 'noticeUnknown' : 'noticeFailed', { name })
  const body = task.errorCode ? t(mapTaskErrorLocaleKey(task.errorCode)) : task.canvasTitle ?? ''
  try {
    new Notification(title, { body })
  } catch (_error) {
    // Restricted contexts reject notifications; the in-app notice remains.
  }
}
