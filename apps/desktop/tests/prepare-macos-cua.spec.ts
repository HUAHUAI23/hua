/** Desktop staging uses only the pinned, source-matched Computer Use release assets. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { CUA_APPLICATION, sealCuaApplication } from '../../../scripts/cua-helper/payload.ts'
import { buildMacOSCua } from '../scripts/build-macos-cua.ts'
import lock from '../scripts/macos-cua-lock.json' with { type: 'json' }
import { macOSCuaSourceDigest, packagedMacOSCua, prepareMacOSCua, type MacOSCuaArch, type MacOSCuaLock } from '../scripts/prepare-macos-cua.ts'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))

/** A fake toolchain: xcrun writes an application, and the release assets are published by the real build step. */
async function fixture(icon = 'HuaComputerUse.icns') {
  const root = mkdtempSync(join(tmpdir(), 'hua-cua-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  const provider = join(root, 'node_modules/@deepseek-ai/dsh-cua-macos')
  const native = join(root, 'native')
  const published = join(root, 'published')
  const downloads = join(root, 'downloads')
  mkdirSync(provider, { recursive: true })
  writeFileSync(join(provider, 'package.json'), '{}')
  mkdirSync(join(native, 'Sources'), { recursive: true })
  for (const name of ['Package.swift', 'Info.plist', 'HuaComputerUse.icns', 'build_app.py', 'LICENSE.cua-driver', 'LICENSE.computer-use-icon', 'Sources/Main.swift']) {
    writeFileSync(join(native, name), name)
  }
  const command = vi.mocked(execFileSync)
  command.mockReset()
  command.mockImplementation((tool, args) => {
    if (tool === '/usr/bin/xcrun' && Array.isArray(args)) {
      const output = String(args[args.indexOf('--output-directory') + 1])
      expect(args).toContainEqual('-')
      const app = join(output, 'temporary', CUA_APPLICATION)
      for (const name of ['Info.plist', 'MacOS/hua-cua-native', 'Resources/HuaComputerUse.icns', '_CodeSignature/CodeResources']) {
        const file = join(app, 'Contents', name)
        mkdirSync(dirname(file), { recursive: true })
        if (name === 'Resources/HuaComputerUse.icns') writeFileSync(file, icon)
        else writeFileSync(file, `${String(args[args.indexOf('--arch') + 1])} ${name}`)
      }
      chmodSync(join(app, 'Contents/MacOS/hua-cua-native'), 0o755)
      sealCuaApplication(output, app)
    }
    return Buffer.alloc(0)
  })
  const sha256 = { arm64: '', x64: '' }
  mkdirSync(join(downloads, 'cua-macos'), { recursive: true })
  for (const arch of ['arm64', 'x64'] as const) {
    await buildMacOSCua(arch, native, published)
    const record = JSON.parse(readFileSync(join(published, `${arch}.json`), 'utf8')) as { sourceDigest: string; sha256: string }
    expect(record.sourceDigest).toBe(macOSCuaSourceDigest(native))
    sha256[arch] = record.sha256
    // The download cache is addressed by checksum, so a seeded entry stands for a completed download.
    cpSync(join(published, `hua-computer-use-darwin-${arch}.tar.gz`), join(downloads, 'cua-macos', record.sha256))
  }
  const pinned: MacOSCuaLock = { sourceDigest: macOSCuaSourceDigest(native), sha256 }
  command.mockClear()
  const stage = async (arch: MacOSCuaArch, selected = pinned) => {
    await prepareMacOSCua(root, arch, native, downloads, selected)
    return packagedMacOSCua(root, arch)
  }
  return { root, native, provider, downloads, pinned, stage, command }
}

it.skipIf(process.platform === 'win32')('rejects a signed helper with stale artwork even when its archive matches the lock', async () => {
  const { stage } = await fixture('old icon')
  await expect(stage('arm64')).rejects.toThrow('icon differs from the pinned source artwork')
})

it.skipIf(process.platform === 'win32')('stages the published bytes for each architecture across Desktop updates without compiling', async () => {
  const { provider, stage, command } = await fixture()
  const first = await stage('arm64')
  const original = readFileSync(first)
  writeFileSync(join(provider, 'package.json'), '{"version":"2.0.0"}')
  expect(readFileSync(await stage('arm64'))).toEqual(original)
  const intel = await stage('x64')
  expect(intel).toContain('darwin-x64')
  expect(existsSync(first)).toBe(false)
  expect(command).not.toHaveBeenCalledWith('/usr/bin/xcrun', expect.anything(), expect.anything())
  expect(command).toHaveBeenCalledWith('/usr/bin/codesign', ['--verify', '--strict', expect.any(String)])
  expect(command).toHaveBeenCalledWith('/usr/bin/lipo', [first, '-verify_arch', 'arm64'])
  expect(command).toHaveBeenCalledWith('/usr/bin/lipo', [intel, '-verify_arch', 'x86_64'])
})

it.skipIf(process.platform === 'win32')('fails instead of rebuilding when the pinned asset does not match or is missing', async () => {
  const { native, downloads, pinned, stage, command } = await fixture()
  const corrupt = { ...pinned, sha256: { ...pinned.sha256, arm64: createHash('sha256').update('published').digest('hex') } }
  writeFileSync(join(downloads, 'cua-macos', corrupt.sha256.arm64), 'replaced')
  await expect(stage('arm64', corrupt)).rejects.toHaveProperty('cause.message', 'primary runtime download: checksum mismatch for '
    + `https://github.com/HUAHUAI23/hua/releases/download/hua-cua-${pinned.sourceDigest}/hua-computer-use-darwin-arm64.tar.gz`)

  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })))
  onTestFinished(() => { vi.unstubAllGlobals() })
  rmSync(downloads, { recursive: true })
  await expect(stage('x64')).rejects.toThrow(`releases/download/hua-cua-${pinned.sourceDigest}/hua-computer-use-darwin-x64.tar.gz`)

  writeFileSync(join(native, 'Sources/Main.swift'), 'new helper')
  await expect(stage('x64')).rejects.toThrow(/differ from the pinned helper/u)
  expect(command).not.toHaveBeenCalled()
})

it.skipIf(process.platform === 'win32')('rejects missing and modified packaged executables and failed signature checks', async () => {
  const { root, stage, command } = await fixture()
  const file = await stage('x64')
  writeFileSync(file, 'changed')
  expect(() => packagedMacOSCua(root, 'x64')).toThrow(/digest/u)
  rmSync(file)
  expect(() => packagedMacOSCua(root, 'x64')).toThrow(/hua-cua-native/u)
  command.mockImplementationOnce(() => Buffer.alloc(0)).mockImplementationOnce(() => { throw new Error('invalid signature') })
  await expect(stage('x64')).rejects.toThrow('invalid signature')
})

// Changing helper sources requires publishing a new release with the manual workflow before packaging can succeed.
it.skipIf(process.platform === 'win32')('pins the release built from the committed helper sources', () => {
  expect(lock.sourceDigest).toBe(macOSCuaSourceDigest(resolve('packages/experimental/cua-macos/native')))
})
