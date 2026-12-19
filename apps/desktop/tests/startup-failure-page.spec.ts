// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { runInNewContext } from 'node:vm'
import { desktopStartupFailureScript } from '../src/startup-failure-page.ts'

describe('Desktop startup failure page', () => {
  it('renders localized recovery guidance and diagnostic as accessible text', () => {
    document.body.innerHTML = '<div id="root"><div data-dsh-boot>Loading</div></div>'
    const copy = { title: 'Hua 无法使用', summary: '应用无法启动。',
      detail: '<@hua/hua-base> missing', nextStep: '重新安装 Hua。' }
    runInNewContext(desktopStartupFailureScript(copy), { document })
    const page = document.querySelector<HTMLElement>('[data-hua-startup-failure]')
    expect(page?.getAttribute('role')).toBe('alert')
    expect(page?.textContent).toContain(copy.title)
    expect(page?.textContent).toContain(copy.detail)
    expect(page?.textContent).toContain(copy.nextStep)
    expect(document.querySelector('#root [data-dsh-boot]')).toBeNull()
    expect(document.querySelector('#root pre')?.textContent).toBe(copy.detail)
  })

  it('renders into the blank primary document before the client app loads', () => {
    document.body.innerHTML = ''
    runInNewContext(desktopStartupFailureScript({ title: 'Hua unavailable', summary: 'The app could not start.',
      detail: 'The built-in profile could not be loaded.', nextStep: 'Reinstall Hua.' }), { document })
    expect(document.body.querySelector('[data-hua-startup-failure]')?.textContent).toContain('Reinstall Hua.')
  })
})
