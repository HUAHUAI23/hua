/** Pack the @hua workspace packages reachable from the Desktop and command-line Hua bundles. */

import { globSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import * as yaml from 'js-yaml'
import { pnpmInvocation } from '../../../scripts/pnpm-invocation.ts'
import { runConcurrent } from '../../../scripts/release/process.ts'
import { tarballName, type ReleaseMember } from '../../../scripts/release/families.ts'
import { tarballFiles } from '../../../scripts/release/tarball.ts'

const REPOSITORY_ROOT = resolve(import.meta.dirname, '..', '..', '..')
const ROOT_PACKAGES = ['@hua/hua-base', '@hua/hua-run'] as const
const DEPENDENCY_SECTIONS = ['dependencies', 'peerDependencies', 'optionalDependencies'] as const

function packageMembers(root: string): Map<string, ReleaseMember> {
  const workspace = yaml.load(readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')) as { packages: string[] }
  const members = new Map<string, ReleaseMember>()
  for (const path of globSync(workspace.packages.map(pattern => `${pattern}/package.json`), { cwd: root }).sort()) {
    const manifest = JSON.parse(readFileSync(join(root, path), 'utf8')) as Record<string, unknown>
    if (typeof manifest.name !== 'string' || !manifest.name.startsWith('@hua/')) continue
    if (typeof manifest.version !== 'string') continue
    members.set(manifest.name, {
      directory: path.slice(0, -'/package.json'.length), name: manifest.name,
      version: manifest.version, manifest,
    })
  }
  return members
}

/**
 * Collect concrete package-relative runtime files declared in `exports`, `main`, and `dsh.bundle.patch`.
 * @param manifest - Package manifest object.
 * @returns Sorted package-relative POSIX file paths required in the packed tarball.
 */
export function requiredRuntimePackageFiles(manifest: Readonly<Record<string, unknown>>): string[] {
  const targets = new Set<string>()
  const add = (value: unknown): void => {
    if (typeof value !== 'string') return
    const normalized = value.replaceAll('\\', '/').replace(/^\.\//u, '')
    if (normalized === '' || normalized.includes('*')) return
    targets.add(normalized)
  }
  const walkExports = (value: unknown): void => {
    if (typeof value === 'string') {
      add(value)
      return
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return
    for (const [key, nested] of Object.entries(value)) {
      if (key === 'types') continue
      walkExports(nested)
    }
  }
  walkExports(manifest.exports)
  add(manifest.main)
  const dsh = manifest.dsh
  if (dsh !== null && typeof dsh === 'object' && !Array.isArray(dsh) && 'bundle' in dsh) {
    const bundle = (dsh as { bundle?: unknown }).bundle
    if (bundle !== null && typeof bundle === 'object' && !Array.isArray(bundle) && 'patch' in bundle) {
      const patch = (bundle as { patch?: unknown }).patch
      if (typeof patch === 'string') add(patch)
      else if (Array.isArray(patch)) for (const item of patch) add(item)
    }
  }
  return [...targets].sort()
}

/**
 * Verify that a packed npm tarball contains every declared runtime entry file.
 * @param name - Package name for diagnostics.
 * @param manifest - Package manifest object.
 * @param archiveFiles - Paths listed in the packed tarball (rooted at `package/`).
 */
export function assertPackedRuntimeFiles(
  name: string,
  manifest: Readonly<Record<string, unknown>>,
  archiveFiles: readonly string[],
): void {
  const present = new Set(archiveFiles.map(file => file.replaceAll('\\', '/')))
  const missing = requiredRuntimePackageFiles(manifest).filter(file => !present.has(`package/${file}`))
  if (missing.length > 0) {
    throw new Error(
      `desktop Hua pack: ${name} tarball omits declared runtime file(s): ${missing.join(', ')} (check package.json "files")`,
    )
  }
}

/**
 * Select the workspace package closure needed by the Hua bundles.
 * @param root - Repository root directory.
 * @returns Sorted Hua runtime package descriptors.
 */
export function selectHuaRuntimePackages(root: string): ReleaseMember[] {
  const members = packageMembers(root)
  const selected = new Map<string, ReleaseMember>()
  const visit = (name: string): void => {
    if (selected.has(name)) return
    const member = members.get(name)
    if (member === undefined) throw new Error(`desktop Hua pack: workspace dependency ${name} is missing`)
    selected.set(name, member)
    for (const section of DEPENDENCY_SECTIONS) {
      const dependencies = member.manifest[section]
      if (dependencies === undefined) continue
      if (dependencies === null || typeof dependencies !== 'object' || Array.isArray(dependencies)) {
        throw new Error(`desktop Hua pack: ${name} has invalid ${section}`)
      }
      for (const dependency of Object.keys(dependencies)) {
        if (!dependency.startsWith('@hua/')) continue
        if (!members.has(dependency)) throw new Error(`desktop Hua pack: workspace dependency ${dependency} is missing`)
        visit(dependency)
      }
    }
  }
  for (const name of ROOT_PACKAGES) visit(name)
  return [...selected.values()].sort((left, right) => left.name.localeCompare(right.name))
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { out: { type: 'string' } }, allowPositionals: false })
  if (values.out === undefined) throw new Error('usage: pack-hua-runtime.ts --out <package staging directory>')
  const destination = resolve(REPOSITORY_ROOT, values.out)
  const members = selectHuaRuntimePackages(REPOSITORY_ROOT)
  rmSync(destination, { recursive: true, force: true })
  mkdirSync(destination, { recursive: true })
  const invocation = pnpmInvocation([
    'pack', '--recursive', '--workspace-concurrency=1',
    ...members.map(member => `--filter=./${member.directory}`),
    '--pack-destination', destination,
  ])
  await runConcurrent(invocation.command, invocation.args, { cwd: REPOSITORY_ROOT })
  const produced = readdirSync(destination).filter(file => file.endsWith('.tgz')).sort()
  const expectedFiles = members.map(tarballName).sort()
  if (JSON.stringify(produced) !== JSON.stringify(expectedFiles)) {
    const missing = expectedFiles.filter(file => !produced.includes(file))
    const unexpected = produced.filter(file => !expectedFiles.includes(file))
    throw new Error(`desktop Hua pack: tarball set differs from runtime closure (missing ${missing.join(', ') || 'none'}; unexpected ${unexpected.join(', ') || 'none'})`)
  }
  for (const member of members) {
    const tarball = join(destination, tarballName(member))
    assertPackedRuntimeFiles(member.name, member.manifest, tarballFiles(tarball))
  }
  console.log(`desktop Hua pack: ${String(members.length)} runtime package(s) in ${destination}`)
}

if (import.meta.main) await main()
