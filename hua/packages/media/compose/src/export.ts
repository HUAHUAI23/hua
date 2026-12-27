/** 仅 Host 接触本机目标路径。 */
import type { Context } from '@deepseek-ai/cordis'
import { beginTransfer } from '@hua/restart-guard'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, rename, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { ComposeError } from './contract.ts'

const run = promisify(execFile)

async function chooseTarget(signal: AbortSignal) {
  const options = { signal, windowsHide: true }
  if (process.platform === 'win32') {
    return (await run('powershell.exe', ['-NoProfile', '-STA', '-Command', `
      $ErrorActionPreference = 'Stop'
      [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
      Add-Type -AssemblyName System.Windows.Forms
      $dialog = New-Object System.Windows.Forms.SaveFileDialog
      $dialog.FileName = 'video.mp4'
      $dialog.Filter = 'MP4|*.mp4'
      $dialog.OverwritePrompt = $true
      if ($dialog.ShowDialog() -eq 'OK') { [Console]::Write($dialog.FileName) }
    `], options)).stdout
  }
  if (process.platform === 'darwin') {
    return (await run('/usr/bin/osascript', ['-e', `try
      return POSIX path of (choose file name default name "video.mp4")
    on error number -128
      return ""
    end try`], options)).stdout.replace(/\n$/, '')
  }
  try {
    return (await run('zenity', ['--file-selection', '--save', '--confirm-overwrite', '--filename=video.mp4'], options)).stdout.replace(/\n$/, '')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 1) return ''
    throw error
  }
}

/**
 * @param source - MED 原件路径。
 * @param bytes - MED 登记的完整长度。
 * @param signal - 客户端断开时中断复制。
 * @param choose - 返回用户确认的路径，取消时返回空串。
 * @param ctx - 复制成片期间注册重启检查的 Host 上下文。
 * @returns 对话框取消或原子替换成功。
 */
export async function exportMovie(source: string, bytes: number, signal: AbortSignal, choose = chooseTarget, ctx?: Context): Promise<'saved' | 'cancelled'> {
  try {
    const target = await choose(signal)
    if (!target) return 'cancelled'
    if (!isAbsolute(target)) throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED')
    await using _transfer = ctx && beginTransfer(ctx)
    const temporary = join(dirname(target), `.hua-${randomUUID()}.tmp`)
    const file = await open(temporary, 'wx', 0o600)
    try {
      await pipeline(createReadStream(source), file.createWriteStream(), { signal })
      if ((await stat(temporary)).size !== bytes) throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED')
      signal.throwIfAborted()
      await rename(temporary, target)
    } finally {
      await file.close()
      await rm(temporary, { force: true })
    }
    return 'saved'
  } catch (cause) {
    throw new ComposeError('HUA_COMPOSE_EXPORT_FAILED', { cause })
  }
}
