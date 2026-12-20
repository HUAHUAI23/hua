/** 每个执行代次独占一个目录。重启清理只接受 TSK 记录的代次。 */
import { lstat, mkdir, readdir, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { LocalTaskExecution } from '@hua/gen-tasks'
import type { ComposeConfig } from './preflight.ts'
import { ComposeError, ComposeTaskIdSchema } from './contract.ts'

type Attempt = Pick<LocalTaskExecution, 'taskId' | 'generation'>

function missing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** 创建全新目录，禁止复用既有代次或沿任务目录的符号链接写入。 */
export async function createWorkspace(root: string, { taskId, generation }: Attempt) {
  const parent = join(root, taskId)
  await mkdir(parent, { recursive: true, mode: 0o700 })
  if (!(await lstat(parent)).isDirectory()) throw new ComposeError('HUA_COMPOSE_PERSISTENCE_FAILED')
  const directory = join(parent, String(generation))
  await mkdir(directory, { mode: 0o700 })
  return directory
}

/** 只删除自己的代次。保留并行或更新代次所在的父目录。 */
export async function removeWorkspace(root: string, { taskId, generation }: Attempt) {
  const parent = join(root, taskId)
  try {
    if (!(await lstat(parent)).isDirectory()) throw new ComposeError('HUA_COMPOSE_PERSISTENCE_FAILED')
    await rm(join(parent, String(generation)), { recursive: true, force: true })
    try {
      await rmdir(parent)
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOTEMPTY')) throw error
    }
  } catch (error) {
    if (!missing(error)) throw error
  }
}

/** Windows 的受管 Job 随 Host 断连终止。POSIX 另查仍使用本代目录的孤儿进程。 */
async function released(ctx: Context, root: string, { taskId, generation }: Attempt, config: ComposeConfig) {
  if (process.platform === 'win32') return true
  const probe = ctx.subprocess.spawn({
    argv: ['/usr/bin/pgrep', '-f', `/compose/${taskId}/${generation}/`],
    cwd: root, signal: AbortSignal.timeout(config.recoveryProbeTimeoutMs), graceMs: config.recoveryProbeGraceMs,
    stdio: { stdin: 'ignore', stdout: { maxBytes: 1 }, stderr: { maxBytes: 1 } },
  })
  return (await probe.done).exitCode === 1
}

/** 在 TSK 恢复并开始调度前处理上次退出遗留的工作目录。 */
export async function recoverWorkspaces(ctx: Context, root: string, config: ComposeConfig) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const id = ComposeTaskIdSchema.safeParse(entry.name)
    if (!id.success) continue
    const taskId = id.data
    const row = ctx.huaDb.read(db => db.get(
      "SELECT generation FROM local_tasks WHERE kind='compose' AND task_id=? AND status!='queued'", [taskId]))
    const generation = row?.generation
    if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 1) continue
    const attempt = { taskId, generation }
    try {
      if (await released(ctx, root, attempt, config)) await removeWorkspace(root, attempt)
      else ctx.logger.warn('合成进程尚未确认退出，保留临时目录', attempt)
    } catch (error) {
      ctx.logger.warn('合成临时目录清理失败，将在下次启动时重试', { ...attempt, error })
    }
  }
}
