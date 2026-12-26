/** Build one architecture's helper release asset. Only the manual "Hua Computer Use helper" workflow publishes the result. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { c as createTar } from 'tar'
import { macOSCuaAsset, macOSCuaSourceDigest, verifyMacOSCua, type MacOSCuaArch } from './prepare-macos-cua.ts'

/**
 * Compile, ad-hoc sign, verify, and archive the helper.
 * @param arch - Target architecture.
 * @param native - Swift package containing the release builder and its inputs.
 * @param output - Directory receiving the archive and `<arch>.json` with its source digest and SHA-256.
 * @returns Resolves after both files are written.
 */
export async function buildMacOSCua(arch: MacOSCuaArch, native: string, output: string): Promise<void> {
  const sourceDigest = macOSCuaSourceDigest(native)
  const work = mkdtempSync(join(tmpdir(), 'hua-cua-build-'))
  try {
    const application = join(work, 'output')
    execFileSync('/usr/bin/xcrun', ['python3', join(native, 'build_app.py'), '--identity', '-', '--variant', 'release',
      '--arch', arch === 'x64' ? 'x86_64' : arch, '--scratch-path', join(work, 'swift'), '--output-directory', application],
    { stdio: 'inherit', timeout: 600_000 })
    const { bundle } = verifyMacOSCua(application, arch)
    if (macOSCuaSourceDigest(native) !== sourceDigest) throw new Error('Computer Use sources changed during the build')
    mkdirSync(output, { recursive: true })
    const archive = join(output, macOSCuaAsset(sourceDigest, arch).file)
    // node-tar stores no macOS extended attributes, which would otherwise extract as extra AppleDouble files.
    await createTar({ file: archive, cwd: application, gzip: true, portable: true }, ['current.json', bundle])
    const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex')
    writeFileSync(join(output, `${arch}.json`), `${JSON.stringify({ sourceDigest, sha256 })}\n`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { arch: { type: 'string' }, output: { type: 'string' } } })
  if ((values.arch !== 'arm64' && values.arch !== 'x64') || !values.output) throw new Error('Usage: build-macos-cua.ts --arch arm64|x64 --output <directory>')
  await buildMacOSCua(values.arch, resolve(import.meta.dirname, '../../../packages/experimental/cua-macos/native'), resolve(values.output))
}
