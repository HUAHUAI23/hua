import { expect, it } from 'vitest'
import { resolveDesktopLocale } from '../src/locale.ts'
import { installationNotice, isDesktopBackup, recoverTestData, recoveryDialog } from '../src/startup-recovery.ts'

const installation = { from: '1.0.0', to: '2.0.0', sha256: 'a'.repeat(64), startedAt: '2026-12-01T00:00:00Z' }

it.each(['zh-CN', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt'])('names the data holder and offers retry or exit in %s', (locale) => {
  const m = resolveDesktopLocale(locale).messages
  const details = { cli: m.recoveryInUseByTask, web: m.recoveryInUseByWeb, desktop: m.recoveryInUseByDesktop }
  expect(new Set([m.recoveryInUse, ...Object.values(details)]).size).toBe(4)
  for (const program of ['cli', 'web', 'desktop', undefined] as const) {
    for (const repeated of [false, true]) {
      const failure = { failureKind: 'hua-data', code: 'HUA_DB_IN_USE', ...program === undefined ? {} : { program } } as const
      expect(recoveryDialog(m, failure, { message: m.fatalSummary }, repeated)).toMatchObject({
        actions: ['retry', 'exit'],
        options: {
          detail: program === undefined ? m.recoveryInUse : details[program],
          buttons: [m.recoveryRetry, m.exitApplication], cancelId: 1,
        },
      })
    }
  }
})

it.each(['zh-CN', 'en'])('offers only the applicable actions and keeps cancellation safe in %s', (locale) => {
  const m = resolveDesktopLocale(locale).messages
  const original = { message: m.fatalSummary, detail: 'startup error', buttons: [m.exitApplication, m.restartApplication, m.disableThirdPartyPlugins] }
  const dialog = (code?: string, repeated = false) => recoveryDialog(m,
    code === undefined ? undefined : { failureKind: 'hua-data', code }, original, repeated).options
  for (const code of ['HUA_DB_MIGRATION_FAILED', 'HUA_DB_BACKUP_FAILED']) {
    expect(dialog(code)).toMatchObject({
      detail: code === 'HUA_DB_BACKUP_FAILED' ? m.recoveryBackup : m.recoveryUpgrade,
      buttons: [m.recoveryRetry, m.updateCheckTitle, m.mandatoryViewDownload, m.recoveryExport, m.exitApplication], cancelId: 4,
    })
    expect(dialog(code).message).toBe(m.startupFailed)
  }
  const backup = recoveryDialog(m, {
    failureKind: 'hua-data', code: 'HUA_DB_BACKUP_FAILED', requiredBytes: 512 * 1024 * 1024 + 1,
  }, original, false)
  expect(backup.options.detail).toBe(locale === 'zh-CN'
    ? '无法备份数据，暂未升级。备份预计需要 513 MiB 可用空间，请清理磁盘后重试。'
    : 'Could not back up your data. No upgrade was applied. The backup needs about 513 MiB of free space. Free up space and retry.')
  expect(backup.options.buttons).toEqual(dialog('HUA_DB_BACKUP_FAILED').buttons)
  expect(dialog('HUA_DB_CORRUPT')).toMatchObject({
    detail: m.recoveryCorrupt, buttons: [m.recoveryRestore, m.recoveryFolder, m.recoveryExport, m.exitApplication], cancelId: 3,
  })
  expect(dialog('HUA_DB_MODULE_TOO_NEW')).toMatchObject({
    detail: m.recoveryNewer, buttons: [m.updateCheckTitle, m.mandatoryViewDownload, m.recoveryPrevious, m.exitApplication], cancelId: 3,
  })
  expect(dialog()).toMatchObject({ ...original,
    buttons: [m.restartApplication, m.updateCheckTitle, m.disableThirdPartyPlugins, m.recoveryExport, m.exitApplication] })
  for (const code of [undefined, 'HUA_DB_CORRUPT', 'HUA_DB_MIGRATION_FAILED', 'HUA_DB_MODULE_TOO_NEW']) {
    const { buttons } = dialog(code, true)
    expect(buttons).toContain(m.updateCheckTitle)
    expect(buttons).toContain(m.mandatoryViewDownload)
    expect(new Set(buttons).size).toBe(buttons?.length)
  }
  expect(installationNotice(m, { kind: 'normal' })).toBeUndefined()
  expect(installationNotice(m, { kind: 'incomplete', muted: false, version: '2.0.0' })?.options.message).toBe(m.updateIncomplete)
  expect(installationNotice(m, { kind: 'incomplete', muted: true, version: '2.0.0' })).toBeUndefined()
  expect(installationNotice(m, { kind: 'pending', installation, launches: 1 })).toBeUndefined()
  expect(installationNotice(m, { kind: 'pending', installation, launches: 3 })?.actions).toEqual(['check', 'page', 'continue'])
})

it('limits newer-data recovery to pre-update backups', () => {
  expect(isDesktopBackup('hua-2026-12-01.db', false)).toBe(true)
  expect(isDesktopBackup('hua-2026-12-01.db', true)).toBe(false)
  expect(isDesktopBackup('pre-update-1-2.db', true)).toBe(true)
  expect(isDesktopBackup('hua.db', false)).toBe(false)
  expect(isDesktopBackup('pre-update-1-2.db-wal', true)).toBe(false)
})

it.each(['zh-CN', 'en', 'ja', 'es', 'fr', 'de', 'ru', 'pt'])('offers only start over and exit for old test data in %s', async (locale) => {
  const m = resolveDesktopLocale(locale).messages
  const result = await recoverTestData(m, '/test/data', async (options) => {
    expect(options).toMatchObject({
      message: m.recoveryOldData, buttons: [m.recoveryStartOver, m.exitApplication], cancelId: 1, defaultId: 1,
    })
    expect(options.detail).toContain('Hua-')
    expect(options.detail).not.toContain('{path}')
    return { response: 1, checkboxChecked: false }
  })
  expect(result.response).toBe(0)
})
