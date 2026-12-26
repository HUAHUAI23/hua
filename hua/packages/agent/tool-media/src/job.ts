/** 画布媒体导入导出的流式进度上报、会话作业注册与协同取消。 */

import { open } from 'node:fs/promises'
import { ReadableStream } from 'node:stream/web'
import type { Context } from '@deepseek-ai/cordis'
import { JobError, type JobId, type JobOutcome } from '@deepseek-ai/dsh-jobs'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'
import { CanvasMediaToolError, type VerifiedImportSource } from './sandbox.ts'

declare module '@deepseek-ai/dsh-jobs' {
  interface JobKindMap {
    'hua-media-import': 'hua-media-import'
    'hua-media-export': 'hua-media-export'
  }
}

/** Node 定时器允许的最大毫秒数，用作不设上限的等待。 */
const MAX_TIMER_MS = 2_147_483_647

/** 单次导入或导出调用在流式读写过程中的实时进度快照。 */
export interface MediaTransferProgress {
  /** 当前阶段（如 `importing`、`exporting`、`committing`）。 */
  readonly phase: 'preparing' | 'importing' | 'exporting' | 'committing'
  /** 已完成的文件数。 */
  readonly completedFiles: number
  /** 总文件数。 */
  readonly totalFiles: number
  /** 已流式处理的字节数。 */
  readonly transferredBytes: number
  /** 本批次预计处理的总字节数。 */
  readonly totalBytes: number
  /** 当前正在处理的文件显示名。 */
  readonly currentFile?: string
}

/** 传给具体导入或导出实现的作业运行句柄。 */
export interface MediaTransferTaskContext {
  /** 融合了工具调用取消与后台作业取消的终止信号。 */
  readonly signal: AbortSignal
  /** 注册到 `ctx.jobs` 时分配的作业 ID。 */
  readonly jobId?: JobId
  /** 上报最新流式进度。 */
  readonly report: (progress: MediaTransferProgress) => void
}

/**
 * 将结构化进度格式化为单行可读状态文本。
 * @param progress - 当前文件与字节进度。
 * @returns 用于作业状态栏展示的简洁进度行。
 */
export function formatMediaTransferProgress(progress: MediaTransferProgress): string {
  const percent = progress.totalBytes > 0
    ? Math.min(100, Math.floor((progress.transferredBytes / progress.totalBytes) * 100))
    : progress.totalFiles > 0
      ? Math.min(100, Math.floor((progress.completedFiles / progress.totalFiles) * 100))
      : 0
  const target = progress.currentFile ? ` · ${progress.currentFile}` : ''
  return `${progress.completedFiles}/${progress.totalFiles}${target} (${percent}%)`
}

/**
 * 在会话 `ctx.jobs`（若已挂载）中包装一次导入或导出任务，使长时间传输在作业列表中实时展示进度并支持随时取消。
 * `done` 仅在工作函数及其临时文件清理全部结束后才进入终态。
 * @param ctx - Host 插件上下文。
 * @param options - 作业类型、标签、所属工具调用及可选进度观察回调。
 * @param runTask - 接收融合取消信号与进度回调的实际传输函数。
 * @returns `runTask` 的返回值。
 * @throws 作业被单独取消时抛出 `HUA_MEDIA_TRANSFER_CANCELLED`，其余失败原样抛出 `runTask` 的错误。
 */
export async function runMediaTransferJob<T>(
  ctx: Context,
  options: {
    readonly kind: 'hua-media-import' | 'hua-media-export'
    readonly label: string
    readonly exec: ToolExecution
    readonly onProgress?: (progress: MediaTransferProgress) => void
  },
  runTask: (task: MediaTransferTaskContext) => Promise<T>,
): Promise<T> {
  const { kind, label, exec, onProgress } = options
  const jobAbort = new AbortController()
  const signal = AbortSignal.any([exec.signal, jobAbort.signal])
  const jobs = ctx.get('jobs')
  const owner = exec.agent?.session.id
  const runDetached = () => runTask({
    signal,
    report(progress) {
      if (!signal.aborted) onProgress?.(progress)
    },
  })
  if (!jobs || !owner) return runDetached()

  const outcome = Promise.withResolvers<JobOutcome>()
  // 起始函数同步执行，因此 `jobs.start` 成功返回时传输已经开始。
  const started: { task?: Promise<T> } = {}
  let jobId: JobId
  try {
    jobId = jobs.start({
      kind,
      label,
      owner,
      toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
      run(handle) {
        let lastLine = ''
        started.task = runTask({
          signal,
          jobId: handle.id,
          report(progress) {
            if (signal.aborted) return
            const line = formatMediaTransferProgress(progress)
            if (line !== lastLine) {
              lastLine = line
              handle.updateProgress(line)
              handle.append(`${line}\n`, { channel: 'log' })
            }
            onProgress?.(progress)
          },
        })
        return {
          done: outcome.promise,
          cancel(reason) {
            jobAbort.abort(new DOMException(reason ?? 'Media transfer cancelled', 'AbortError'))
          },
        }
      },
    })
  } catch (error) {
    // 作业注册表不可用或已满时仍可前台传输，只是不出现在作业列表中。
    if (error instanceof JobError
      && (error.code === 'JOB_CONTROLLER_UNAVAILABLE' || error.code === 'JOB_LIMIT_REACHED')) {
      return runDetached()
    }
    throw error
  }
  if (!started.task) throw new Error('Job registry returned without starting the media transfer')

  // 注册前台等待者，使结算事件标记为已等待，后台控制器不再重复发送完成通知。
  const waiter = jobs.wait(jobId, MAX_TIMER_MS, owner)
  try {
    const value = await started.task
    // 传输已提交后到达的取消不改变结果。
    outcome.resolve({ status: 'completed' })
    return value
  } catch (error) {
    if (signal.aborted) {
      outcome.resolve({ status: 'killed', detail: '已取消' })
    } else {
      const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code
        : 'FAILED'
      outcome.resolve({ status: 'failed', detail: code })
    }
    // 从作业列表取消时工具调用本身没有中止，需明确告诉模型这是取消，而不是可以重试的失败。
    if (jobAbort.signal.aborted && !exec.signal.aborted) {
      const outcomeText = kind === 'hua-media-import' ? '导入已取消，没有新建画布节点。' : '导出已取消，没有留下导出文件。'
      throw new CanvasMediaToolError('HUA_MEDIA_TRANSFER_CANCELLED', `${outcomeText}请勿自动重试，等用户再次要求时再执行。`, { cause: error })
    }
    throw error
  } finally {
    await waiter
  }
}

/**
 * 按固定分块大小流式读取已校验的本地文件，逐块响应 `AbortSignal` 并回调已读取字节增量。
 * 打开后核对文件仍是预检过的同一文件，读取总量不得偏离预检大小，防止校验后被替换或改写。
 * @param source - 已通过预检的文件路径、标识与大小。
 * @param chunkBytes - 单次读取的最大块字节数。
 * @param signal - 取消信号，触发后停止读取并关闭文件句柄。
 * @param onChunk - 每次成功读取一块非空字节时的增量回调。
 * @param onChanged - 文件与预检结果不符时，在流出错前回调。媒体库会把流错误统一成导入失败，调用方借此保留原因。
 * @returns Web `ReadableStream<Uint8Array>`，可直接传给 `mediaStore.importStream`。
 */
export function openProgressReadStream(
  source: Pick<VerifiedImportSource, 'canonicalPath' | 'dev' | 'ino' | 'bytes'>,
  chunkBytes: number,
  signal: AbortSignal,
  onChunk: (bytes: number) => void,
  onChanged?: (error: CanvasMediaToolError) => void,
): ReadableStream<Uint8Array> {
  return ReadableStream.from(readVerified(source, chunkBytes, signal, onChunk, () => {
    const error = new CanvasMediaToolError('HUA_MEDIA_FILE_CHANGED', '文件在导入过程中发生变化，请等写入完成后重试。')
    onChanged?.(error)
    return error
  }))
}

async function* readVerified(
  source: Pick<VerifiedImportSource, 'canonicalPath' | 'dev' | 'ino' | 'bytes'>,
  chunkBytes: number,
  signal: AbortSignal,
  onChunk: (bytes: number) => void,
  changed: () => CanvasMediaToolError,
): AsyncGenerator<Uint8Array> {
  signal.throwIfAborted()
  await using handle = await open(source.canonicalPath, 'r')
  const info = await handle.stat({ bigint: true })
  if (info.dev !== source.dev || info.ino !== source.ino) throw changed()
  let total = 0
  while (true) {
    signal.throwIfAborted()
    const { bytesRead, buffer } = await handle.read(Buffer.allocUnsafe(chunkBytes), 0, chunkBytes, null)
    signal.throwIfAborted()
    if (bytesRead === 0) break
    total += bytesRead
    if (total > source.bytes) throw changed()
    onChunk(bytesRead)
    yield new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead)
  }
  if (total !== source.bytes) throw changed()
}
