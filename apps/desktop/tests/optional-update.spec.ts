/** Local signed-release metadata and Host task fixtures for the optional dialogs. */
import { expect, it } from 'vitest'
import { en, zh } from '../src/locale.ts'
import { optionalDownloadPrompt, optionalRestartPrompt } from '../src/optional-update.ts'

it.each([['zh-CN', zh], ['en', en]] as const)('offers a download, restart or deferred restart in %s', (locale, messages) => {
  const version = '0.5.0'
  const notes = locale === 'zh-CN' ? '改进了画布缩放体验，修复了导出时的显示问题。' : 'Smoother canvas zoom and a fix for display issues during export.'
  expect({
    download: optionalDownloadPrompt(messages, version, { notes, length: 385 * 1024 ** 2 }),
    ready: optionalRestartPrompt(messages, version, 'win32', []),
    waiting: optionalRestartPrompt(messages, version, 'win32', [{ kind: 'generation', count: 2 }, { kind: 'payment', count: 1 }]),
  }).toMatchSnapshot()
})

it('keeps markup literal and truncates notes by Unicode code point', () => {
  const notes = '<b>x</b>' + '🌱'.repeat(3992)
  expect(optionalDownloadPrompt(zh, '1.0.0', { notes: notes + 'x', length: 1 }).detail).toBe(notes + '\n\n' + zh.updateDetail)
})
