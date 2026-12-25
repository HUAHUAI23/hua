/** 画布媒体导入导出的流式进度上报、会话作业注册与协同取消。 */

import { open } from 'node:fs/promises'
import { ReadableStream } from 'node:stream/web'
import type { Context } from '@deepseek-ai/cordis'
import { JobError, type JobId, type JobOutcome } from '@deepseek-ai/dsh-jobs'
import type { ToolExecution } from '@deepseek-ai/dsh-tools'

declare module '@deepseek-ai/dsh-jobs' {
  interface JobKindMap {
    'hua-media-import': 'hua-media-import'
    'hua-media-export': 'hua-media-export'
  }
}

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
  report(progress: MediaTransferProgress): void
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

  if (!jobs || !owner) {
    let lastLine = ''
    return runTask({
      signal,
      report(progress) {
        if (signal.aborted) return
        const line = formatMediaTransferProgress(progress)
        if (line !== lastLine) lastLine = line
        onProgress?.(progress)
      },
    })
  }

  let executionPromise: Promise<T> | undefined
  let resolveOutcome: ((outcome: JobOutcome) => void) | undefined
  let jobId: JobId | undefined
  try {
    jobId = jobs.start({
      kind,
      label,
      owner,
      toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
      run(handle) {
        let lastLine = ''
        const { promise: done, resolve } = Promise.withResolvers<JobOutcome>()
        resolveOutcome = resolve
        executionPromise = runTask({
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
          done,
          cancel(reason) {
            if (!jobAbort.signal.aborted) {
              jobAbort.abort(new DOMException(reason ?? 'Media transfer cancelled', 'AbortError'))
            }
          },
        }
      },
    })
  } catch (error) {
    if (
      !executionPromise
      && error instanceof JobError
      && (error.code === 'JOB_CONTROLLER_UNAVAILABLE' || error.code === 'JOB_LIMIT_REACHED')
    ) {
      return runTask({
        signal,
        report(progress) {
          if (!signal.aborted) onProgress?.(progress)
        },
      })
    }
    throw error
  }

  if (!executionPromise) {
    return runTask({
      signal,
      ...(jobId ? { jobId } : {}),
      report(progress) {
        if (!signal.aborted) onProgress?.(progress)
      },
    })
  }

  // 注册前台等待者（若实现支持 wait），使结算事件标记 awaited=true，避免后台控制器重复发送异步完成通知。
  const waiter = jobId && typeof jobs.wait === 'function'
    ? jobs.wait(jobId, 2_147_483_647, owner).catch(() => undefined)
    : undefined

  try {
    const value = await executionPromise
    signal.throwIfAborted()
    resolveOutcome?.({ status: 'completed' })
    await waiter
    return value
  } catch (error) {
    if (signal.aborted) {
      resolveOutcome?.({ status: 'killed', detail: '已取消' })
    } else {
      const code = error instanceof Error && 'code' in error && typeof error.code === 'string'
        ? error.code
        : 'FAILED'
      resolveOutcome?.({ status: 'failed', detail: code })
    }
    await waiter
    throw error
  }
}

/**
 * 按固定分块大小流式读取已校验的本地文件，逐块响应 `AbortSignal` 并回调已读取字节增量。
 * @param canonicalPath - 已校验的规范文件路径。
 * @param chunkBytes - 单次读取的最大块字节数。
 * @param signal - 取消信号；触发时立即关闭文件句柄。
 * @param onChunk - 每次成功读取一块非空字节时的增量回调。
 * @returns Web `ReadableStream<Uint8Array>`，可直接传给 `mediaStore.importStream`。
 */
export function openProgressReadStream(
  canonicalPath: string,
  chunkBytes: number,
  signal: AbortSignal,
  onChunk: (bytes: number) => void,
): ReadableStream<Uint8Array> {
  let handlePromise: ReturnType<typeof open> | undefined
  let closed = false

  async function closeHandle(): Promise<void> {
    if (closed) return
    closed = true
    const current = handlePromise
    if (!current) return
    try {
      const handle = await current
      await handle.close()
    } catch {
      // 关闭清理期间忽略底层句柄重复关闭错误。
    }
  }

  const onAbort = () => {
    void closeHandle()
  }
  signal.addEventListener('abort', onAbort, { once: true })

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        signal.throwIfAborted()
        handlePromise ??= open(canonicalPath, 'r')
        const handle = await handlePromise
        if (signal.aborted) {
          await closeHandle()
          signal.throwIfAborted()
        }
        const buffer = Buffer.allocUnsafe(chunkBytes)
        const { bytesRead } = await handle.read(buffer, 0, chunkBytes, null)
        if (signal.aborted) {
          await closeHandle()
          signal.throwIfAborted()
        }
        if (bytesRead <= 0) {
          signal.removeEventListener('abort', onAbort)
          await closeHandle()
          controller.close()
          return
        }
        const slice = new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead)
        onChunk(bytesRead)
        controller.enqueue(slice)
      } catch (error) {
        signal.removeEventListener('abort', onAbort)
        await closeHandle()
        controller.error(error)
      }
    },
    async cancel() {
      signal.removeEventListener('abort', onAbort)
      await closeHandle()
    },
  })
}
