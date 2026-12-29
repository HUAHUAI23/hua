/** 生成进度和导出。只复制任务持有的媒体，不导出助手改动的工作区文件。 */
import { constants } from 'node:fs'
import { copyFile, mkdir } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { GenTask } from '@hua/gen-tasks'

const labels = {
  queued: '排队中', submitting: '提交中', running: '生成中', downloading: '下载中',
  succeeded: '已完成', failed: '失败', cancelled: '已取消', unknown: '提交结果未知，请在桌面版核对',
}

/**
 * 输出有变化的生成阶段，不传厂商请求、回执或下载地址。
 * @param task - 当前阶段的任务。
 * @param json - 逐行 JSON 输出。
 * @returns 输出的一行进度。
 */
export function progress(task: GenTask, json: boolean): string {
  const { id, status, model, attempt } = task
  return json ? JSON.stringify({ type: 'progress', taskId: id, status, model, attempt }) : `生成：${model}（${id}）${labels[status]}`
}

/**
 * 以排他创建保留目标目录的已有内容，包括符号链接和并发导出的同名文件。
 * @param directory - 用户指定的绝对目录。
 * @param files - 本次生成产物的本地路径。
 * @returns 实际写入的绝对路径。
 */
export async function exportResults(directory: string, files: readonly string[]): Promise<string[]> {
  const written: string[] = []
  try {
    await mkdir(directory, { recursive: true })
    for (const file of new Set(files)) {
      const ext = extname(file)
      const stem = basename(file, ext)
      for (let i = 0; ; ++i) {
        const path = join(directory, i ? `${stem}-${i}${ext}` : basename(file))
        try {
          await copyFile(file, path, constants.COPYFILE_EXCL)
          written.push(path)
          break
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
        }
      }
    }
    return written
  } catch (cause) {
    throw new HarnessError(`无法导出到 ${directory}，已复制 ${written.length} 个文件。检查目录后可用 --resume --export 重新导出，无需重新生成。`, 'HUA_RUN_EXPORT_FAILED', { cause })
  }
}
