/** Desktop staging reuses only complete, source-matched Computer Use applications. */
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { CUA_APPLICATION, sealCuaApplication } from '../../../scripts/cua-helper/payload.ts'
import { packagedMacOSCua, prepareMacOSCua } from '../scripts/prepare-macos-cua.ts'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'hua-cua-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const provider = join(root, 'node_modules/@deepseek-ai/dsh-cua-macos')
  const native = join(root, 'native')
  mkdirSync(provider, { recursive: true })
  writeFileSync(join(provider, 'package.json'), '{}')
  mkdirSync(join(native, 'Sources'), { recursive: true })
  for (const name of ['Package.swift', 'Info.plist', 'HuaComputerUse.icns', 'build_app.py', 'LICENSE.cua-driver', 'LICENSE.computer-use-icon', 'Sources/Main.swift']) {
    writeFileSync(join(native, name), name)
  }
  const builds: string[] = []
  const command = vi.mocked(execFileSync)
  command.mockReset()
  command.mockImplementation((tool, args) => {
    if (tool === '/usr/bin/xcrun' && Array.isArray(args)) {
      const output = String(args[args.indexOf('--output-directory') + 1])
      builds.push(String(args[args.indexOf('--arch') + 1]))
      expect(args).toContainEqual('-')
      const app = join(output, 'temporary', CUA_APPLICATION)
      for (const name of ['Info.plist', 'MacOS/hua-cua-native', 'Resources/HuaComputerUse.icns', '_CodeSignature/CodeResources']) {
        const file = join(app, 'Contents', name)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, String(builds.length))
      }
      chmodSync(join(app, 'Contents/MacOS/hua-cua-native'), 0o755)
      sealCuaApplication(output, app)
    }
    return Buffer.alloc(0)
  })
  const stage = (arch: 'arm64' | 'x64') => {
    prepareMacOSCua(root, arch, native, join(root, 'cache'))
    return packagedMacOSCua(root, arch)
  }
  return { root, native, provider, builds, stage, command }
}

it.skipIf(process.platform === 'win32')('reuses signed bytes by native input and architecture across Desktop updates', () => {
  const { native, provider, stage, builds, command } = fixture()
  const first = stage('arm64')
  const original = readFileSync(first)
  writeFileSync(join(provider, 'package.json'), '{"version":"2.0.0"}')
  expect(readFileSync(stage('arm64'))).toEqual(original)
  expect(builds).toEqual(['arm64'])
  const intel = stage('x64')
  expect(intel).toContain('darwin-x64')
  expect(existsSync(first)).toBe(false)
  writeFileSync(join(native, 'Sources/Main.swift'), 'new helper')
  expect(stage('arm64')).not.toBe(first)
  writeFileSync(join(native, 'HuaComputerUse.icns'), 'new artwork')
  stage('arm64')
  expect(builds).toEqual(['arm64', 'x86_64', 'arm64', 'arm64'])
  expect(command).toHaveBeenCalledWith('/usr/bin/codesign', ['--verify', '--strict', expect.any(String)])
  expect(command).toHaveBeenCalledWith('/usr/bin/lipo', [first, '-verify_arch', 'arm64'])
  expect(command).toHaveBeenCalledWith('/usr/bin/lipo', [intel, '-verify_arch', 'x86_64'])
})

it.skipIf(process.platform === 'win32')('rejects missing and modified packaged executables and failed signature checks', () => {
  const { root, stage, command } = fixture()
  const file = stage('x64')
  writeFileSync(file, 'changed')
  expect(() => packagedMacOSCua(root, 'x64')).toThrow(/digest/u)
  rmSync(file)
  expect(() => packagedMacOSCua(root, 'x64')).toThrow(/hua-cua-native/u)
  command.mockImplementationOnce(() => Buffer.alloc(0)).mockImplementationOnce(() => { throw new Error('invalid signature') })
  expect(() => stage('x64')).toThrow('invalid signature')
})
