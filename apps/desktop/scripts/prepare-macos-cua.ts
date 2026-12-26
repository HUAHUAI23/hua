/** Prepare one immutable Hua helper for the target Desktop runtime. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { cuaApplicationDigest, readCuaApplication } from '../../../scripts/cua-helper/payload.ts'

type Arch = 'arm64' | 'x64'
const provider = 'node_modules/@deepseek-ai/dsh-cua-macos'

// Only inputs consumed by SwiftPM and build_app.py affect the ad-hoc identity.
function sourceDigest(native: string): string {
  const hash = createHash('sha256').update(cuaApplicationDigest(join(native, 'Sources')))
  for (const name of ['Package.swift', 'build_app.py', 'Info.plist', 'HuaComputerUse.icns', 'LICENSE.cua-driver', 'LICENSE.computer-use-icon']) {
    hash.update(name).update(createHash('sha256').update(readFileSync(join(native, name))).digest())
  }
  return hash.digest('hex')
}

function verify(directory: string, arch: Arch) {
  const { application, bundle } = readCuaApplication(directory)
  execFileSync('/usr/bin/lipo', ['-verify_arch', arch === 'x64' ? 'x86_64' : arch, join(application, 'Contents/MacOS/hua-cua-native')])
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', application])
  return { application, bundle }
}

/**
 * Publish only a verified generation. A broken cache entry fails packaging instead of changing the user's permission identity.
 * @param root - Materialized Desktop runtime.
 * @param arch - Target architecture.
 * @param native - Swift package containing the release builder and its inputs.
 * @param downloads - Desktop cache shared across package versions.
 */
export function prepareMacOSCua(root: string, arch: Arch, native: string, downloads: string): void {
  if (!lstatSync(join(root, provider, 'package.json')).isFile()) throw new Error('Missing macOS Computer Use provider')
  const cache = join(downloads, 'cua-macos', arch)
  const digest = sourceDigest(native)
  const selected = join(cache, digest)
  let bundle: string
  if (existsSync(selected)) {
    bundle = verify(selected, arch).bundle
  } else {
    mkdirSync(cache, { recursive: true })
    const work = mkdtempSync(join(cache, '.build-'))
    try {
      const output = join(work, 'output')
      execFileSync('/usr/bin/xcrun', ['python3', join(native, 'build_app.py'), '--identity', '-', '--variant', 'release',
        '--arch', arch === 'x64' ? 'x86_64' : arch, '--scratch-path', join(work, 'swift'), '--output-directory', output],
      { stdio: 'inherit', timeout: 600_000 })
      bundle = verify(output, arch).bundle
      if (sourceDigest(native) !== digest) throw new Error('Computer Use sources changed during packaging')
      renameSync(output, selected)
    } finally { rmSync(work, { recursive: true, force: true }) }
  }
  const bin = join(root, provider, 'native/bin')
  // The local provider tarball can include developer generations and other architectures.
  rmSync(bin, { recursive: true, force: true })
  const destination = join(bin, `darwin-${arch}`)
  cpSync(selected, destination, { recursive: true })
  if (readCuaApplication(destination).bundle !== bundle) throw new Error('Computer Use helper changed while staging')
  console.log(`Hua Computer Use ${arch}: source ${digest}, bundle ${bundle}`)
}

/**
 * Check the actual unpacked generation after Electron packaging or installation.
 * @param root - Unpacked Desktop runtime under app.asar.unpacked/dsh.
 * @param arch - Target architecture.
 * @param prepared - Original runtime, when checking an assembled application.
 * @returns Verified helper executable on disk.
 */
export function packagedMacOSCua(root: string, arch: Arch, prepared?: string): string {
  const path = join(provider, 'native/bin', `darwin-${arch}`)
  const directory = join(root, path)
  const { application, bundle } = verify(directory, arch)
  if (prepared && readCuaApplication(join(prepared, path)).bundle !== bundle) {
    throw new Error('Packaged Computer Use helper differs from the prepared application')
  }
  return join(application, 'Contents/MacOS/hua-cua-native')
}
