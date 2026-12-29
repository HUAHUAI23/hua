/** 把 `dsh hua-run` 的参数提供给一次性任务的运行插件。 */
import type { Context } from '@deepseek-ai/cordis'
import { parseCmdline } from '@deepseek-ai/dsh-cmdline'
import { HEADLESS_STARTUP_SERVICE, type HeadlessStartupValues } from '@deepseek-ai/dsh-headless/startup'
import { huaRunCommand, type HuaRunOptions } from './command.ts'
import { recall, runHome } from './history.ts'
import { PREPARED_ENVIRONMENT } from './prepare.ts'

export const name = 'hua-run-startup'
export const inject = ['cmdlineArgs']

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 本次 `dsh hua-run` 的参数。 */
    huaRun: HuaRunOptions
  }
}

/**
 * 参数已由启动器校验过，这里只负责提供服务。
 * @param ctx - 带有命令行参数的 Host 上下文。
 */
export function apply(ctx: Context): void {
  const program = huaRunCommand(options => {
    const { task, json, permissionMode, approvalPolicy } = options
    // 复制成其他名称的 profile 不会经过准备步骤，数据目录和桌面版设置都不对。
    if (process.env[PREPARED_ENVIRONMENT] !== String(process.pid)) {
      program.error('error: 这组插件只能用 dsh hua-run 启动')
    }
    const sessionId = options.continue ? recall(runHome(), process.cwd())[0] : options.sessionId
    ctx.provide('huaRun', options)
    ctx.provide(HEADLESS_STARTUP_SERVICE, {
      task, sessionId, json,
      ...permissionMode === undefined ? {} : { permissionMode },
      ...approvalPolicy === undefined ? {} : { approvalPolicy },
    } satisfies HeadlessStartupValues)
  }, process.stdin.isTTY)
  parseCmdline(ctx, program)
}
