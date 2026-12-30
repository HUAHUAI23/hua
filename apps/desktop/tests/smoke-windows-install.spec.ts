/** The second silent installation must replace the first payload after its processes exit. */
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { installWindowsPackage } from '../scripts/smoke-windows-install.ts'

const commands = vi.hoisted(() => ({ execFileSync: vi.fn(), spawnSync: vi.fn() }))
vi.mock('node:child_process', () => commands)

afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllEnvs()
})

function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'windows-install-')))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const directory = join(root, 'Installed App')
  const home = join(root, 'home')
  mkdirSync(directory)
  vi.stubEnv('LOCALAPPDATA', root)
  const install = (replace: boolean) => { installWindowsPackage('setup.exe', directory, home, replace) }
  return { root, directory, home, install }
}

it('repeats the same silent install without the automatic updater flag after checking processes', () => {
  const { directory, home, install } = fixture()
  const success = { status: 0, signal: null }
  commands.spawnSync.mockReturnValueOnce(success).mockImplementationOnce(() => {
    renameSync(directory, directory + '.old')
    mkdirSync(directory)
    return success
  })
  install(false)
  expect(commands.execFileSync).not.toHaveBeenCalled()
  install(true)
  const env = { HUA_HOME: home, DSH_HOME: join(home, 'dsh') }
  expect(commands.spawnSync.mock.calls).toMatchObject([
    ['setup.exe', ['/S', `/D=${directory}`], { env }],
    ['setup.exe', ['/S', `/D=${directory}`], { env }],
  ])
  expect(commands.execFileSync.mock.calls).toMatchObject([
    ['pwsh', ['-NoProfile', '-NonInteractive', '-File', expect.stringMatching(/smoke-windows-processes\.ps1$/u),
      '-Directory', directory, '-Phase', 'replace'], expect.any(Object)],
  ])
})

it('stops before replacement when an installed helper is still running', () => {
  const { install } = fixture()
  commands.execFileSync.mockImplementation(() => { throw new Error('helper still running') })
  expect(() => { install(true) }).toThrow('helper still running')
  expect(commands.spawnSync).not.toHaveBeenCalled()
})

it('rejects a successful exit without directory replacement', () => {
  const { install } = fixture()
  commands.spawnSync.mockReturnValue({ status: 0, signal: null })
  expect(() => { install(true) }).toThrow('did not replace')
})

it('reports the exit code and the native failure for this installation only', () => {
  const { root, directory, install } = fixture()
  const reports = join(root, 'desktop-updater', 'installer-logs')
  mkdirSync(reports, { recursive: true })
  writeFileSync(join(reports, 'directory-failure-1.log'), `Source: ${directory}2`)
  writeFileSync(join(reports, 'directory-failure-2.log'), `Source: ${directory.toUpperCase()}\r\nWindows error: 32`)
  commands.spawnSync.mockReturnValue({ status: 2, signal: null })
  expect(() => { install(true) }).toThrow(/in \d+ms, exit=2, signal=null.*\ndirectory-failure-2.log\nSource: .*\r\nWindows error: 32/u)
})

it('finds a failed extraction into the temporary NSIS staging directory', () => {
  const { root, directory, install } = fixture()
  const reports = join(root, 'desktop-updater', 'installer-logs')
  mkdirSync(reports, { recursive: true })
  writeFileSync(join(reports, 'extract-failure-1.log'), `Destination: ${directory}.new-{id}\r\n`)
  commands.spawnSync.mockReturnValue({ status: 2, signal: null })
  expect(() => { install(true) }).toThrow(/extract-failure-1\.log\nDestination: .*\.new-\{id\}/u)
})

it('distinguishes a timeout without a matching native report from a directory failure', () => {
  const { install } = fixture()
  commands.spawnSync.mockReturnValue({ status: null, signal: 'SIGTERM', error: new Error('ETIMEDOUT') })
  expect(() => { install(true) }).toThrow(/exit=null, signal=SIGTERM.*ETIMEDOUT\nNo matching installer report/u)
})
