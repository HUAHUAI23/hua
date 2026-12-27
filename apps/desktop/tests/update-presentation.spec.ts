import { expect, it } from 'vitest'
import { desktopUpdateErrorSummary, presentDesktopUpdate } from '../src/update-presentation.ts'
import { en, zh } from '../src/locale.ts'
import type { DesktopUpdateState, DshDesktopProductApi } from '../src/ipc.ts'
import type { DesktopUpdateBridge } from '@deepseek-ai/dsh-client-ui-settings-general/types'

it('keeps the Electron preload assignable to the product consumer', () => {
  const assign = (bridge: DshDesktopProductApi['updates']): DesktopUpdateBridge => bridge
  expect(assign).toBeTypeOf('function')
})

it('records visible ordinary-update states without authorizing downloads or installation', async () => {
  const phases: DesktopUpdateState['phase'][] = ['idle', 'available', 'downloading', 'verifying', 'ready', 'installing', 'error']
  const states = phases.map(phase => presentDesktopUpdate({ phase, version: '0.1.5-rc.2', percent: 58 }))
  await expect(JSON.stringify(states, null, 2) + '\n').toMatchFileSnapshot('./expected/update-status-zh.json')
})

it('keeps raw diagnostics out of error tooltips in both locales', () => {
  for (const messages of [en, zh]) {
    for (const failedOperation of ['check', 'download', 'install'] as const) {
      const state: DesktopUpdateState = { phase: 'error', failedOperation,
        message: 'net::ERR_CONNECTION_CLOSED\nHeaders: private\n' + 'at internal/path\n'.repeat(1000) }
      const presentation = presentDesktopUpdate(state)
      expect(presentation.failure).toBe(`${failedOperation}-network`)
      expect(JSON.stringify(presentation)).not.toContain('Headers')
      expect(JSON.stringify(presentation)).not.toContain('internal/path')
    }
    expect(desktopUpdateErrorSummary({ phase: 'error', failedOperation: 'check', message: '404 NoSuchKey' }, messages))
      .toBe(messages.updateCheckFailed)
    expect(desktopUpdateErrorSummary({ phase: 'error', failedOperation: 'download' }, messages))
      .toBe(messages.updateDownloadFailed)
    expect(desktopUpdateErrorSummary({ phase: 'error', failedOperation: 'install', preparationFailure: 'stop-failed',
      message: 'translated or changed copy', technicalDetails: 'private diagnostic' }, messages)).toBe(messages.updateStopFailed)
    for (const [preparationFailure, expected] of [
      ['fullscreen-timeout', messages.updateFullscreenTimeout],
      ['tasks-changed', messages.updateTasksChanged], ['tasks-unavailable', messages.updateTasksUnavailable],
    ] as const) {
      expect(desktopUpdateErrorSummary({ phase: 'error', failedOperation: 'install', preparationFailure,
        message: 'different locale' }, messages)).toBe(expected)
    }
    expect(desktopUpdateErrorSummary({ phase: 'error', failedOperation: 'install', message: messages.updateStopFailed }, messages))
      .toBe(messages.updateInstallFailed)
    expect(desktopUpdateErrorSummary({ phase: 'error', failedOperation: 'install', message: 'internal failure',
      technicalDetails: 'private diagnostic' }, messages)).toBe(messages.updateInstallFailed)
  }
})

it('offers actionable filesystem recovery without exposing paths in the indicator', () => {
  for (const messages of [en, zh]) {
    for (const [downloadFailure, expected] of [
      ['space', messages.updateDownloadSpaceFailed],
      ['permission', messages.updateDownloadPermissionFailed],
      ['busy', messages.updateDownloadBusyFailed],
    ] as const) {
      const state: DesktopUpdateState = { phase: 'error', failedOperation: 'download', downloadFailure,
        technicalDetails: '/private/cache/new.zip', message: 'write failed' }
      expect(desktopUpdateErrorSummary(state, messages)).toBe(expected)
      expect(presentDesktopUpdate(state)).toEqual({ phase: 'error', failure: `download-${downloadFailure}` })
    }
  }
})

it('shows localized update recovery and rounds the missing space up to MiB', () => {
  const failures: DesktopUpdateState[] = [
    { phase: 'error', failedOperation: 'check' },
    { phase: 'error', failedOperation: 'check', invalidManifest: true },
    { phase: 'error', failedOperation: 'download', message: 'ETIMEDOUT' },
    { phase: 'error', failedOperation: 'download', invalidArtifact: true },
    { phase: 'error', failedOperation: 'download', downloadFailure: 'space' },
    { phase: 'error', failedOperation: 'install', missingBytes: 1024 ** 2 + 1 },
    { phase: 'error', failedOperation: 'install' },
  ]
  expect([en, zh].map(messages => [
    messages.updateCancelDownload, ...failures.map(state => desktopUpdateErrorSummary(state, messages)),
  ])).toMatchInlineSnapshot(`
    [
      [
        "Cancel download",
        "Temporarily unable to check for updates. Try again later.",
        "The update information failed security verification.",
        "Download interrupted. Check your connection and try again.",
        "The update package failed verification and was deleted. Try downloading it again.",
        "Not enough disk space to download the update. Free up space, then retry.",
        "Free up another 2 MiB and try again.",
        "The update did not finish. Try again later.",
      ],
      [
        "取消下载",
        "暂时无法检查更新，请稍后重试。",
        "更新信息未通过安全校验。",
        "下载中断，请检查网络连接后重试。",
        "更新包未通过校验，已删除。请重新下载。",
        "磁盘空间不足，无法下载更新。请释放空间后重试。",
        "还需释放 2 MiB 磁盘空间，请释放后重试。",
        "更新没有完成，请稍后重试。",
      ],
    ]
  `)
})
