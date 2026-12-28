/** 每个执行代次独占一个目录。重启清理只接受 TSK 记录的代次。 */
import { lstat, mkdir, readdir, rm, rmdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseLocalTaskScope } from '@hua/gen-tasks'
import { withFfmpegLease } from '@hua/ffmpeg'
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

const leaseName = '.ffmpeg'

/** 预检、渲染和 MED 探测共用本代次的私有文件。 */
export async function runInWorkspace<T>(directory: string, work: () => Promise<T>): Promise<T> {
  if (process.platform === 'win32') return work()
  const lease = join(directory, leaseName)
  await writeFile(lease, '', { flag: 'wx', mode: 0o600 })
  return withFfmpegLease(lease, work)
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

/** 只撤销本代次的文件。pgrep 只确认退出，绝不用它选择信号接收者。 */
async function stopPrevious(ctx: Context, root: string, { taskId, generation }: Attempt, config: ComposeConfig) {
  if (process.platform === 'win32') return
  const directory = join(root, taskId, String(generation))
  try {
    if (!(await lstat(directory)).isDirectory()) throw new ComposeError('HUA_COMPOSE_PERSISTENCE_FAILED')
    await unlink(join(directory, leaseName))
  } catch (error) {
    if (!missing(error)) throw error
  }
  const signal = AbortSignal.timeout(config.recoveryProbeTimeoutMs)
  while (!signal.aborted) {
    const probe = ctx.subprocess.spawn({
      argv: ['/usr/bin/pgrep', '-f', `/compose/${taskId}/${generation}/`],
      cwd: root, signal, graceMs: config.recoveryProbeGraceMs,
      stdio: { stdin: 'ignore', stdout: { maxBytes: 1 }, stderr: { maxBytes: 1 } },
    })
    const { exitCode } = await probe.done
    signal.throwIfAborted()
    if (exitCode === 1) return
    if (exitCode !== 0) break
    await delay(config.recoveryProbeIntervalMs, undefined, { signal })
  }
  throw new ComposeError('HUA_COMPOSE_PERSISTENCE_FAILED')
}

/** 在 TSK 恢复并开始调度前处理上次退出遗留的工作目录。 */
export async function recoverWorkspaces(ctx: Context, root: string, config: ComposeConfig) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const id = ComposeTaskIdSchema.safeParse(entry.name)
    if (!id.success) continue
    const taskId = id.data
    const row = ctx.huaDb.read(db => db.get('SELECT project_id FROM compose_jobs WHERE task_id=?', [taskId]))
    if (!row) continue
    const { generation, status } = ctx.localTasks.get(parseLocalTaskScope(row.project_id), taskId)
    if (status === 'queued' || generation < 1) continue
    const attempt = { taskId, generation }
    try {
      await stopPrevious(ctx, root, attempt, config)
    } catch (cause) {
      ctx.logger.warn('无法确认旧合成进程退出，暂停恢复并保留输入和临时目录', { ...attempt, cause })
      throw new ComposeError('HUA_COMPOSE_PERSISTENCE_FAILED', { cause })
    }
    try {
      await removeWorkspace(root, attempt)
    } catch (error) {
      ctx.logger.warn('合成临时目录清理失败，将在下次启动时重试', { ...attempt, error })
    }
  }
}
