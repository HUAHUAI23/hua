/**
 * Verify that Hua's Client Remote contributions mount cleanly on the real Client API Gateway
 * without namespace-service method collisions (such as `connections/remove`) or duplicate
 * `$mount` registrations across shipped client plugins.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { apply as applyRemote, inject as remoteInject } from '@deepseek-ai/dsh-api-gateway/client'
import { installConnection } from '@deepseek-ai/dsh-client-connection/client'
import type { InvocationDescriptor, TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'

/** One remote specifier mounted by multiple shipped Hua client plugins. */
export interface DuplicateRemoteMount {
  readonly remoteSpecifier: string
  readonly packages: readonly string[]
}

/** One `@Remote` method discovered in source files. */
export interface SourceRemoteMethod {
  readonly file: string
  readonly packageName: string
  readonly namespace: string
  readonly method: string
}

interface PackageManifest {
  readonly name?: string
  readonly exports?: Readonly<Record<string, unknown>>
}

const ROOT = resolve(import.meta.dirname, '../..')

function listHuaPackageDirs(sourceRoot: string): string[] {
  const packagesRoot = join(sourceRoot, 'hua', 'packages')
  if (!existsSync(packagesRoot)) return []
  const dirs: string[] = []
  for (const group of readdirSync(packagesRoot, { withFileTypes: true })) {
    if (!group.isDirectory()) continue
    const groupDir = join(packagesRoot, group.name)
    for (const entry of readdirSync(groupDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const pkgDir = join(groupDir, entry.name)
      if (existsSync(join(pkgDir, 'package.json'))) dirs.push(pkgDir)
    }
  }
  return dirs.sort((left, right) => left.localeCompare(right))
}

function collectFiles(directory: string, extensions: ReadonlySet<string>): string[] {
  if (!existsSync(directory)) return []
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) return collectFiles(path, extensions)
    const dot = entry.name.lastIndexOf('.')
    if (dot === -1) return []
    return extensions.has(entry.name.slice(dot)) ? [path] : []
  })
}

function readPackageManifest(pkgDir: string): PackageManifest {
  return JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8')) as PackageManifest
}

function readShippedHuaPackages(sourceRoot: string): ReadonlySet<string> {
  const patchPath = join(sourceRoot, 'hua', 'bundle', 'hua-base', 'cordis.patch.yml')
  const source = readFileSync(patchPath, 'utf8')
  const packages = new Set<string>()
  for (const match of source.matchAll(/^\s*name:\s*['"](@hua\/[^'"]+)['"]\s*$/gmu)) {
    const pkg = match[1]
    if (pkg !== undefined) packages.add(pkg)
  }
  return packages
}

function isRemoteContribution(value: unknown): value is TypertRemoteContribution {
  if (typeof value !== 'object' || value === null) return false
  return 'package' in value && typeof value.package === 'string'
    && 'descriptors' in value && Array.isArray(value.descriptors)
}

/**
 * Mount all supplied Remote contributions onto a single real Client Remote service.
 * Rejects on any namespace-service method conflict or duplicate direct/scoped endpoint.
 * @param contributions - Remote descriptor bundles to mount together.
 * @returns Resolves after all contributions mount and dispose cleanly.
 */
export async function verifyRemoteContributions(
  contributions: readonly TypertRemoteContribution[],
): Promise<void> {
  const ctx = new Context()
  try {
    await ctx.plugin(TypertRegistry)
    installConnection(ctx, {
      interactions: 'none',
      transport: {
        rpc: {
          call: () => Promise.reject(new Error('verify-client-remotes: offline connection')),
          async *open() {
            // Unreachable: verification mounts descriptors without invoking streams.
          },
        },
      },
    })
    await ctx.plugin({ inject: remoteInject, apply: applyRemote })
    for (const contribution of contributions) {
      await ctx.remote.$mount(contribution)
    }
  } finally {
    await ctx.fiber.dispose()
  }
}

/**
 * Create a minimal direct Remote descriptor suitable for verifying method-name availability
 * against the real Client API Gateway `RemoteNamespaceService`.
 * @param packageName - Package owning the descriptor.
 * @param namespace - Remote namespace name on `ctx.remote.<namespace>`.
 * @param method - Remote method name to test.
 * @returns A minimal direct {@link InvocationDescriptor}.
 */
export function createProbeDescriptor(
  packageName: string,
  namespace: string,
  method: string,
): InvocationDescriptor {
  return {
    id: `${packageName}#${namespace}/${method}`,
    service: `${namespace}Remote`,
    namespace,
    method,
    invocation: { kind: 'direct' },
    parameters: [],
    result: {
      mode: 'strict',
      typeSymbol: `${packageName}#${namespace}/${method}:result`,
      create: () => ({ parse: (value: unknown) => value }),
    },
  }
}

/**
 * Scan shipped Hua Host sources (from `hua/bundle/hua-base/cordis.patch.yml`) for `@Remote`
 * declarations and return their namespace and method names.
 * Works on a clean source checkout without built `lib/` artifacts.
 * @param sourceRoot - Repository root to scan.
 * @returns Discovered `@Remote` declarations in deterministic path order.
 */
export function collectSourceRemoteMethods(sourceRoot = ROOT): readonly SourceRemoteMethod[] {
  const shipped = readShippedHuaPackages(sourceRoot)
  const discovered: SourceRemoteMethod[] = []
  const remotePattern = /@Remote(?:\(([^)]*)\))?\s+(?:(?:public|private|protected|async|static)\s+)*(?:\*\s*)?([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/gu
  const namespacePattern = /super\(\s*[^,]+,\s*['"]([^'"]+)['"](?:\s*,\s*\{\s*namespace:\s*['"]([^'"]+)['"])?/gu

  for (const pkgDir of listHuaPackageDirs(sourceRoot)) {
    const manifest = readPackageManifest(pkgDir)
    const packageName = manifest.name
    if (packageName === undefined || !shipped.has(packageName)) continue
    for (const file of collectFiles(join(pkgDir, 'src'), new Set(['.ts']))) {
      const source = readFileSync(file, 'utf8')
      if (!source.includes('@Remote')) continue
      const namespaces = [...source.matchAll(namespacePattern)]
        .map(match => ({ index: match.index, namespace: match[2] ?? match[1] ?? '' }))
        .filter(entry => entry.namespace !== '')
      for (const match of source.matchAll(remotePattern)) {
        const position = match.index
        const arg = (match[1] ?? '').trim()
        let method = match[2] ?? ''
        const stringArg = /^['"]([^'"]+)['"]$/u.exec(arg)
        const namedArg = /\bname:\s*['"]([^'"]+)['"]/u.exec(arg)
        if (stringArg?.[1] !== undefined) method = stringArg[1]
        else if (namedArg?.[1] !== undefined) method = namedArg[1]
        let namespace = 'unknown'
        for (const entry of namespaces) {
          if (entry.index <= position) namespace = entry.namespace
        }
        discovered.push({
          file: relative(sourceRoot, file),
          packageName,
          namespace,
          method,
        })
      }
    }
  }
  return discovered
}

/**
 * Verify that no `@Remote` method declared in Hua sources conflicts with `RemoteNamespaceService`
 * or collides with another Hua package's endpoint.
 * @param sourceRoot - Repository root to scan.
 * @returns The checked source methods when all pass.
 */
export async function verifySourceRemoteMethods(sourceRoot = ROOT): Promise<readonly SourceRemoteMethod[]> {
  const methods = collectSourceRemoteMethods(sourceRoot)
  const grouped = new Map<string, InvocationDescriptor[]>()
  for (const entry of methods) {
    const list = grouped.get(entry.packageName) ?? []
    list.push(createProbeDescriptor(entry.packageName, entry.namespace, entry.method))
    grouped.set(entry.packageName, list)
  }
  const contributions: TypertRemoteContribution[] = [...grouped.entries()].map(([pkg, descriptors]) => ({
    package: pkg,
    descriptors,
  }))
  await verifyRemoteContributions(contributions)
  return methods
}

/**
 * Scan shipped Hua client plugins from `hua/bundle/hua-base/cordis.patch.yml` for duplicate
 * `ctx.remote.$mount(...)` calls targeting the same `./remote` package.
 * Works on a clean source checkout without built `lib/` artifacts.
 * @param sourceRoot - Repository root to scan.
 * @returns Every remote package mounted by more than one shipped Hua client plugin.
 */
export function findDuplicateClientRemoteMounts(sourceRoot = ROOT): readonly DuplicateRemoteMount[] {
  const shipped = readShippedHuaPackages(sourceRoot)
  const mountsByRemote = new Map<string, Set<string>>()

  for (const pkgDir of listHuaPackageDirs(sourceRoot)) {
    const manifest = readPackageManifest(pkgDir)
    const packageName = manifest.name
    if (packageName === undefined || !shipped.has(packageName)) continue
    const clientDir = join(pkgDir, 'src', 'client')
    if (!existsSync(clientDir)) continue

    for (const file of collectFiles(clientDir, new Set(['.ts', '.tsx']))) {
      const source = readFileSync(file, 'utf8')
      const importedRemotes = new Map<string, string>()
      for (const match of source.matchAll(/import\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+from\s+['"]([^'"]+\/remote)['"]/gu)) {
        const identifier = match[1]
        const specifier = match[2]
        if (identifier !== undefined && specifier !== undefined) importedRemotes.set(identifier, specifier)
      }
      if (importedRemotes.size === 0) continue
      for (const match of source.matchAll(/\$mount\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\)/gu)) {
        const identifier = match[1]
        const specifier = identifier === undefined ? undefined : importedRemotes.get(identifier)
        if (specifier === undefined) continue
        const owners = mountsByRemote.get(specifier) ?? new Set<string>()
        owners.add(packageName)
        mountsByRemote.set(specifier, owners)
      }
    }
  }

  return [...mountsByRemote.entries()]
    .filter(([, owners]) => owners.size > 1)
    .map(([remoteSpecifier, owners]) => ({
      remoteSpecifier,
      packages: [...owners].sort((left, right) => left.localeCompare(right)),
    }))
    .sort((left, right) => left.remoteSpecifier.localeCompare(right.remoteSpecifier))
}

/**
 * Load every built `./remote` descriptor exported by shipped Hua packages in `hua-base`.
 * @param sourceRoot - Repository root to scan.
 * @param options - When `requireBuilt` is true, missing built artifacts throw.
 * @returns Loaded remote contributions in deterministic package order.
 */
export async function loadBuiltHuaRemoteContributions(
  sourceRoot = ROOT,
  options: { readonly requireBuilt?: boolean } = {},
): Promise<readonly TypertRemoteContribution[]> {
  const shipped = readShippedHuaPackages(sourceRoot)
  const requireBuilt = options.requireBuilt ?? true
  const contributions: TypertRemoteContribution[] = []

  for (const pkgDir of listHuaPackageDirs(sourceRoot)) {
    const manifest = readPackageManifest(pkgDir)
    if (manifest.name === undefined || !shipped.has(manifest.name)) continue
    if (manifest.exports === undefined || !('./remote' in manifest.exports)) continue
    const remoteFile = join(pkgDir, 'lib', 'typert.remote-client.js')
    if (!existsSync(remoteFile)) {
      if (requireBuilt) {
        throw new Error(`verify-client-remotes: missing built remote descriptor ${relative(sourceRoot, remoteFile)}`)
      }
      continue
    }
    const loaded = await import(pathToFileURL(remoteFile).href) as {
      default?: unknown
      TYPERT_REMOTE?: unknown
    }
    const contribution = loaded.default ?? loaded.TYPERT_REMOTE
    if (!isRemoteContribution(contribution)) {
      throw new Error(`verify-client-remotes: invalid remote descriptor export in ${relative(sourceRoot, remoteFile)}`)
    }
    contributions.push(contribution)
  }

  return contributions
}

async function main(): Promise<void> {
  const sourceMethods = await verifySourceRemoteMethods(ROOT)
  const duplicates = findDuplicateClientRemoteMounts(ROOT)
  if (duplicates.length > 0) {
    for (const duplicate of duplicates) {
      console.error(
        `verify-client-remotes: ${duplicate.remoteSpecifier} is mounted by multiple shipped client plugins: ${duplicate.packages.join(', ')}`,
      )
    }
    process.exitCode = 1
    return
  }
  const contributions = await loadBuiltHuaRemoteContributions(ROOT, { requireBuilt: true })
  await verifyRemoteContributions(contributions)
  const totalDescriptors = contributions.reduce((sum, entry) => sum + entry.descriptors.length, 0)
  console.log(
    `verify-client-remotes: ${String(contributions.length)} built remote bundles (${String(totalDescriptors)} descriptors) and ${String(sourceMethods.length)} source @Remote methods mounted with zero conflicts`,
  )
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
