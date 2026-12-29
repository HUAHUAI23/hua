/** 注册模块迁移和 Host 服务。 */
import type { Context } from '@deepseek-ai/cordis'
import { registerRestartProbe } from '@hua/restart-guard'
import { FLOW_MIGRATIONS } from './migrations.ts'
import { z } from 'zod'
import { installFlows } from './provider.ts'
import { FlowsRemoteController } from './remote.ts'

/** Host migration plugin for the flows module. */
export const name = 'hua-flows'

/** The schema is independent of the canvas and task providers. */
export const inject = ['huaDb']

/** Group concurrency and startup recovery of unfinished runs. */
export const Config = z.strictObject({
  groupConcurrency: z.int().positive().default(4),
  recoverOnStartup: z.boolean().default(true),
}).prefault({})

/** Validated Host flow settings. */
export type Config = z.input<typeof Config>

/**
 * Installs local migrations before starting the execution provider.
 * @param ctx - Host context with the local database.
 * @param config - Optional group execution settings.
 */
export function apply(ctx: Context, config?: Config): void {
  const { groupConcurrency, recoverOnStartup } = Config.parse(config)
  ctx.effect(() => ctx.huaDb.registerMigrations('flows', FLOW_MIGRATIONS), 'flows migrations')
  registerRestartProbe(ctx, 'flow', () => ctx.huaDb.read(db => ({
    count: z.int().parse(db.get("SELECT COUNT(*) AS count FROM flow_runs WHERE status='running'")?.count),
  })))
  ctx.plugin({
    name: 'hua-flows-executor',
    inject: ['huaDb', 'canvas', 'canvasYjs', 'generation', 'connections', 'genTasks', 'mediaDerive', 'mediaStore'],
    apply(child: Context) { installFlows(child, groupConcurrency, recoverOnStartup) },
  })
  ctx.plugin(FlowsRemoteController)
}
