/** 工作台 Host 端按服务生命周期挂载成片控制器。 */
import type { Context } from '@deepseek-ai/cordis'
import { ComposeController } from '@hua/compose'
import type {} from '@hua/compose-planner'

/**
 * @param ctx - 工作台插件上下文。
 */
export function apply(ctx: Context): void {
  ctx.inject(['compose', 'composePlanner'], host => {
    new ComposeController(host, input => host.composePlanner.plan(input))
  })
}
