/** Main-owned recovery choices. The renderer only receives localized text and button indices. */
import { planDataRestart } from '@hua/db/recovery'
import type { MessageBoxOptions, MessageBoxReturnValue } from 'electron'
import type { HuaDataFailure } from '@deepseek-ai/dsh-desktop-host/types'
import { formatDesktopMessage, type DesktopMessages } from './locale.ts'
import type { InstallationStartup } from './update-state.ts'

type Action = 'startOver' | 'retry' | 'check' | 'page' | 'restore' | 'previous' | 'folder' | 'export' | 'exit' | 'continue' | number

interface RecoveryDialog {
  options: MessageBoxOptions
  actions: Action[]
}

function choices(messages: DesktopMessages, message: string, actions: Action[], original?: MessageBoxOptions): RecoveryDialog {
  const labels = {
    startOver: messages.recoveryStartOver,
    retry: messages.recoveryRetry, check: messages.updateCheckTitle, page: messages.mandatoryViewDownload,
    restore: messages.recoveryRestore, previous: messages.recoveryPrevious, folder: messages.recoveryFolder,
    export: messages.recoveryExport, exit: messages.exitApplication, continue: messages.updateAcknowledge,
  }
  const buttons = actions.map(action => typeof action === 'number' ? original?.buttons?.[action] ?? '' : labels[action])
  const cancelId = actions.findIndex(action => action === 'exit' || action === 'continue' || action === 0)
  return { actions, options: { ...original, title: original?.title ?? messages.startupFailed, message, buttons, cancelId, defaultId: 0 } }
}

/**
 * @param messages - Current shell dictionary.
 * @param home - Main-owned data directory after the failed Host has stopped.
 * @param show - Existing startup dialog surface.
 * @returns Native fatal recovery response, restart only after the new directory exists.
 */
export async function recoverTestData(messages: DesktopMessages, home: string,
  show: (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>): Promise<MessageBoxReturnValue> {
  let failure = ''
  let canRetry = true
  for (;;) {
    const plan = planDataRestart(home)
    const detail = canRetry ? [failure, formatDesktopMessage(messages.recoveryKeepData, { path: plan.archive })].filter(Boolean).join('\n\n') : failure
    const { actions, options } = choices(messages, messages.recoveryOldData, canRetry ? ['startOver', 'exit'] : ['exit'])
    const result = await show({ ...options, detail, defaultId: actions.indexOf('exit') })
    if (actions[result.response] !== 'startOver') return { ...result, response: 0 }
    const outcome = plan.run()
    switch (outcome.status) {
      case 'ready': return { ...result, response: 1 }
      case 'busy': failure = messages.recoveryInUse; break
      case 'changed': failure = messages.recoveryDirectoryChanged; canRetry = false; break
      case 'failed': failure = formatDesktopMessage(messages.recoveryRenameFailed, { reason: outcome.reason }); break
      case 'preserved':
        failure = formatDesktopMessage(messages.recoveryPreserved, { path: plan.archive, reason: outcome.reason })
        canRetry = false
        break
    }
  }
}

/**
 * @param messages - Current shell dictionary.
 * @param failure - Validated Host data startup failure, if any.
 * @param original - Existing recovery actions and bounded failure description.
 * @param repeated - This is at least the second failed start of the installed target.
 * @returns Actions in presentation order, with the original native indices preserved.
 */
export function recoveryDialog(messages: DesktopMessages, failure: HuaDataFailure | undefined, original: MessageBoxOptions,
  repeated: boolean): RecoveryDialog {
  let message: string
  let actions: Action[]
  switch (failure?.code) {
    case 'HUA_DB_IN_USE': {
      const details = {
        cli: messages.recoveryInUseByTask,
        web: messages.recoveryInUseByWeb,
        desktop: messages.recoveryInUseByDesktop,
      }
      // Neither an update nor a backup helps while another program runs, even after repeated failed starts.
      return choices(messages, messages.startupFailed, ['retry', 'exit'], { message: messages.startupFailed,
        detail: failure.program === undefined ? messages.recoveryInUse : details[failure.program] })
    }
    case 'HUA_DB_BACKUP_FAILED':
      message = messages.recoveryBackup
      if (failure.requiredBytes !== undefined) {
        const size = Math.ceil(failure.requiredBytes / (1024 * 1024))
        message = formatDesktopMessage(messages.recoveryBackupSpace, { size: String(size) })
      }
      actions = ['retry', 'check', 'page', 'export']
      break
    case 'HUA_DB_MIGRATION_FAILED':
      message = messages.recoveryUpgrade
      actions = ['retry', 'check', 'page', 'export']
      break
    case 'HUA_DB_CORRUPT':
      message = messages.recoveryCorrupt
      actions = ['restore', 'folder', 'export']
      break
    case 'HUA_DB_MODULE_TOO_NEW':
      message = messages.recoveryNewer
      actions = ['check', 'page', 'previous']
      break
    default: {
      const other = (original.buttons ?? []).map((_, index) => index).slice(2)
      return choices(messages, original.message, [1, 'check', ...(repeated ? ['page' as const] : []), ...other, 'export', 0], original)
    }
  }
  if (repeated && !actions.includes('check')) actions.push('check', 'page')
  return choices(messages, messages.startupFailed, [...actions, 'exit'], { message: messages.startupFailed, detail: message })
}

/**
 * @param messages - Current shell dictionary.
 * @param launch - Result of reconciling the installer handoff.
 * @returns An optional notice after normal startup. A first target launch needs no interruption.
 */
export function installationNotice(messages: DesktopMessages, launch: InstallationStartup): RecoveryDialog | undefined {
  if (launch.kind === 'incomplete' && !launch.muted) {
    return choices(messages, messages.updateIncomplete, ['continue', 'page'], { title: messages.updateTitle, message: messages.updateIncomplete })
  }
  if (launch.kind === 'pending' && launch.launches > 2) {
    return choices(messages, messages.updateUnconfirmed, ['check', 'page', 'continue'], { title: messages.updateTitle, message: messages.updateUnconfirmed })
  }
  return undefined
}

/**
 * @param name - Basename inside the Host backup directory.
 * @param previous - Limit newer-data recovery to a pre-update backup.
 * @returns Whether this backup name is eligible for confirmation.
 */
export function isDesktopBackup(name: string, previous: boolean): boolean {
  return name.endsWith('.db') && (name.startsWith('pre-update-') || (!previous && name.startsWith('hua-')))
}
