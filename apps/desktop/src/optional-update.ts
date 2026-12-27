/** Localized optional-update dialogs shared by menu, automatic checks and settings. */
import type { VerifiedRelease } from './client-release.ts'
import type { DesktopUpdateBlocker } from './host-process.ts'
import { desktopUpdateReadyConfirmation, formatDesktopMessage, type DesktopMessages } from './locale.ts'
import { describeUpdateTasks } from './update-timing.ts'

/**
 * @param messages - Shell locale.
 * @param version - Checked version.
 * @param release - Signed metadata when provided by the release source.
 * @returns Plain text and explicit choices before any download.
 */
export function optionalDownloadPrompt(messages: DesktopMessages, version: string, release?: Pick<VerifiedRelease, 'length' | 'notes'>) {
  const size = release ? ` (${Math.ceil(release.length / 1024 ** 2 * 10) / 10} MiB)` : ''
  const notes = release ? Array.from(release.notes).slice(0, 4000).join('').trim() : ''
  return {
    title: messages.updateCheckTitle,
    message: formatDesktopMessage(messages.updateAvailable, { version }),
    detail: notes ? `${notes}\n\n${messages.updateDetail}` : messages.updateDetail,
    buttons: [messages.updateDownload + size, messages.later], cancelId: 1,
  }
}

/**
 * @param messages - Shell locale.
 * @param version - Verified package version.
 * @param platform - Installer platform.
 * @param tasks - Host inspection result.
 * @returns Restart or wait choices, without a force action.
 */
export function optionalRestartPrompt(messages: DesktopMessages, version: string, platform: NodeJS.Platform,
  tasks: readonly DesktopUpdateBlocker[]) {
  const ready = desktopUpdateReadyConfirmation(messages, version, platform)
  const active = tasks.length > 0
  return {
    type: active ? 'warning' as const : 'info' as const, title: messages.updateTitle,
    message: ready.message,
    detail: active ? `${messages.updateActiveTasks}\n${describeUpdateTasks(tasks, messages)}\n\n${messages.updateWaiting}` : ready.detail,
    buttons: [active ? messages.updateAfterTasks : messages.optionalRestart, messages.later],
    defaultId: 1, cancelId: 1,
  }
}
