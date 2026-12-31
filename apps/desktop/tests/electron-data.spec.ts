import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { configureElectronData } from '../src/electron-data.ts'
import { resolveHuaHome } from '../src/paths.ts'

function fixture() {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'hua-profile-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const home = resolveHuaHome('', { APPDATA: root }, 'win32')
  return { root, home }
}

it.each(['', 'browser/profile'])('separates a Windows profile under the data directory (%s) before first launch', (child) => {
  const { root, home } = fixture()
  const userData = join(root, 'Hua', child)
  const app = { getPath: () => userData, setPath: vi.fn() }
  configureElectronData(app, home)
  const profile = join(root, 'Hua-Electron')
  expect(app.setPath.mock.calls).toEqual([['userData', profile], ['sessionData', profile]])
  expect(existsSync(profile)).toBe(true)
  expect(existsSync(home)).toBe(false)
})

it('keeps an independent profile with the same path prefix', () => {
  const { root, home } = fixture()
  const app = { getPath: () => join(root, 'HuaDev'), setPath: vi.fn() }
  configureElectronData(app, home)
  expect(app.setPath).not.toHaveBeenCalled()
})

it('recognizes a custom home reached through a directory junction and refuses a redirect back into it', () => {
  const { root } = fixture()
  const home = join(root, 'custom')
  const alias = join(root, 'alias')
  mkdirSync(home)
  symlinkSync(home, alias, 'junction')
  const app = { getPath: () => join(alias, 'browser'), setPath: vi.fn() }
  configureElectronData(app, home)
  const profile = join(root, 'custom-Electron')
  expect(app.setPath).toHaveBeenCalledWith('userData', profile)
  rmdirSync(profile)
  symlinkSync(home, profile, 'junction')
  expect(() => { configureElectronData(app, home) }).toThrow('inside the Hua data directory')
})
