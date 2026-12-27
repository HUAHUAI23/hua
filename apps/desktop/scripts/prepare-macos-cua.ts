/** Stage the published Hua Computer Use application for the target Desktop runtime. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { x as extractTar } from 'tar'
import { cuaApplicationDigest, readCuaApplication } from '../../../scripts/cua-helper/payload.ts'
import { downloadPrimaryRuntimeAsset } from '../../../scripts/primary-runtime/prepare.ts'

/** Target architecture of one helper application. */
export type MacOSCuaArch = 'arm64' | 'x64'
const provider = 'node_modules/@deepseek-ai/dsh-cua-macos'

/** Published helper archives for one exact set of native sources. */
export interface MacOSCuaLock {
  /** Digest of the Swift package inputs the archives were built from; also names the GitHub release. */
  readonly sourceDigest: string
  /** SHA-256 of each architecture's release asset. */
  readonly sha256: Readonly<Record<MacOSCuaArch, string>>
}

/**
 * Hash the inputs consumed by SwiftPM and build_app.py; only they affect the ad-hoc identity.
 * @param native - Swift package containing the release builder and its inputs.
 * @returns SHA-256 source identity of the helper.
 */
export function macOSCuaSourceDigest(native: string): string {
  const hash = createHash('sha256').update(cuaApplicationDigest(join(native, 'Sources')))
  for (const name of ['Package.swift', 'build_app.py', 'Info.plist', 'HuaComputerUse.icns', 'LICENSE.cua-driver', 'LICENSE.computer-use-icon']) {
    hash.update(name).update(createHash('sha256').update(readFileSync(join(native, name))).digest())
  }
  return hash.digest('hex')
}

/**
 * Locate one architecture's immutable release asset.
 * @param sourceDigest - Source identity of the helper.
 * @param arch - Target architecture.
 * @returns Release tag, asset file name, and public download address.
 */
export function macOSCuaAsset(sourceDigest: string, arch: MacOSCuaArch): { tag: string; file: string; url: string } {
  const tag = `hua-cua-${sourceDigest}`
  const file = `hua-computer-use-darwin-${arch}.tar.gz`
  return { tag, file, url: `https://github.com/HUAHUAI23/hua/releases/download/${tag}/${file}` }
}

/**
 * Check one architecture's application, signature, and receipt.
 * @param directory - Directory holding current.json and the selected generation.
 * @param arch - Expected architecture.
 * @returns Selected application path and its content digest.
 */
export function verifyMacOSCua(directory: string, arch: MacOSCuaArch): { application: string; bundle: string } {
  const { application, bundle } = readCuaApplication(directory)
  execFileSync('/usr/bin/lipo', [join(application, 'Contents/MacOS/hua-cua-native'), '-verify_arch', arch === 'x64' ? 'x86_64' : arch])
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', application])
  return { application, bundle }
}

/**
 * Stage the pinned release asset. Packaging never compiles the helper: rebuilt bytes would change the user's permission identity.
 * @param root - Materialized Desktop runtime.
 * @param arch - Target architecture.
 * @param native - Swift package whose sources the pinned asset must match.
 * @param downloads - Desktop cache shared across package versions.
 * @param lock - Committed source digest and asset checksums.
 * @returns Resolves after the staged application is verified.
 */
export async function prepareMacOSCua(
  root: string, arch: MacOSCuaArch, native: string, downloads: string, lock: MacOSCuaLock,
): Promise<void> {
  if (!lstatSync(join(root, provider, 'package.json')).isFile()) throw new Error('Missing macOS Computer Use provider')
  const digest = macOSCuaSourceDigest(native)
  if (digest !== lock.sourceDigest) {
    throw new Error(`Computer Use sources ${digest} differ from the pinned helper ${lock.sourceDigest}; `
      + 'run the "Hua Computer Use helper" workflow on this branch and commit its macos-cua-lock.json')
  }
  const { url } = macOSCuaAsset(digest, arch)
  let archive: string
  try {
    archive = await downloadPrimaryRuntimeAsset(url, lock.sha256[arch], join(downloads, 'cua-macos'))
  } catch (error) {
    throw new Error(`Cannot obtain the pinned Computer Use helper from ${url}; packaging does not rebuild it`, { cause: error })
  }
  const bin = join(root, provider, 'native/bin')
  // The local provider tarball can include developer generations and other architectures.
  rmSync(bin, { recursive: true, force: true })
  const destination = join(bin, `darwin-${arch}`)
  mkdirSync(destination, { recursive: true })
  await extractTar({ file: archive, cwd: destination, strict: true })
  const { application, bundle } = verifyMacOSCua(destination, arch)
  const icon = readFileSync(join(application, 'Contents/Resources/HuaComputerUse.icns'))
  if (!icon.equals(readFileSync(join(native, 'HuaComputerUse.icns')))) {
    throw new Error(`Computer Use ${arch} icon differs from the pinned source artwork`)
  }
  console.log(`Hua Computer Use ${arch}: source ${digest}, bundle ${bundle}`)
}

/**
 * Check the actual unpacked generation after Electron packaging or installation.
 * @param root - Unpacked Desktop runtime under app.asar.unpacked/dsh.
 * @param arch - Target architecture.
 * @param prepared - Original runtime, when checking an assembled application.
 * @returns Verified helper executable on disk.
 */
export function packagedMacOSCua(root: string, arch: MacOSCuaArch, prepared?: string): string {
  const path = join(provider, 'native/bin', `darwin-${arch}`)
  const { application, bundle } = verifyMacOSCua(join(root, path), arch)
  if (prepared && readCuaApplication(join(prepared, path)).bundle !== bundle) {
    throw new Error('Packaged Computer Use helper differs from the prepared application')
  }
  return join(application, 'Contents/MacOS/hua-cua-native')
}
