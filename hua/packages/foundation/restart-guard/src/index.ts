/** Local checks that must all pass before Desktop can restart for an update. */
import type { Context } from '@deepseek-ai/cordis'

/** Source of work that prevents a restart. */
export type RestartBlockerKind = 'agent' | 'generation' | 'flow' | 'chain' | 'compose' | 'payment' | 'transfer' | 'unknown'

/** Outstanding work reported by one local probe. */
export interface RestartBlocker {
  readonly kind: RestartBlockerKind
  readonly count: number
  /** Latest known completion time, in Unix milliseconds. */
  readonly until?: number
}

/** Synchronous inspection shared by Desktop and local work providers. */
export interface RestartGuard {
  /** Register a read-only local probe and return its independent disposer. */
  register(kind: RestartBlockerKind, probe: () => readonly RestartBlocker[]): () => void
  /** Collect every blocker, including one unknown per failed probe. */
  inspect(): readonly RestartBlocker[]
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Work that must finish before installing a desktop update. */
    restartGuard: RestartGuard
  }
}

function createGuard(): RestartGuard {
  const registrations = new Set<{ kind: RestartBlockerKind; probe: () => readonly RestartBlocker[] }>()
  return {
    register(kind, probe) {
      const entry = { kind, probe }
      registrations.add(entry)
      return () => { registrations.delete(entry) }
    },
    inspect() {
      const blockers: RestartBlocker[] = []
      for (const { probe } of registrations) {
        try {
          blockers.push(...probe())
        } catch {
          // An unreadable source blocks installation independently of the other probes.
          blockers.push({ kind: 'unknown', count: 1 })
        }
      }
      return blockers
    },
  }
}

/**
 * Track one local task source for the lifetime of both plugins.
 * @param ctx - Host context owning the task source.
 * @param kind - Reason to report when work is outstanding.
 * @param read - Synchronous count and optional latest deadline across all projects.
 */
export function registerRestartProbe(ctx: Context, kind: RestartBlockerKind, read: () => Omit<RestartBlocker, 'kind'>): void {
  ctx.inject(['restartGuard'], scope => {
    scope.effect(() => scope.restartGuard.register(kind, () => {
      const work = read()
      return work.count === 0 ? [] : [{ kind, ...work }]
    }))
  })
}

/** @returns An isolated guard for tests with caller-controlled local probes. */
export function createFakeRestartGuard(): RestartGuard {
  return createGuard()
}

/**
 * 在导出文件的写入和清理期间阻止更新。调用方用 await using 管理生命周期。
 * @param ctx - 发起导出的 Host 上下文。
 * @returns 文件写入结束时注销检查的句柄，独立运行且未装载检查服务时返回 undefined。
 */
export function beginTransfer(ctx: Context): AsyncDisposable | undefined {
  const guard = ctx.get('restartGuard')
  if (!guard) return
  const release = ctx.effect(() => guard.register('transfer', () => [{ kind: 'transfer', count: 1 }]))
  return { [Symbol.asyncDispose]: release }
}

/** Cordis plugin identifier. */
export const name = 'hua-restart-guard'

/** @param ctx - Host context owning the local probe registry. */
export function apply(ctx: Context): void {
  ctx.provide('restartGuard', createGuard())
}
