/**
 * Verify that Hua's Client Remote contributions mount cleanly on the real Client API Gateway
 * without namespace-service method collisions (such as `connections/remove`) or duplicate
 * `$mount` registrations across shipped client plugins, and that every `ctx.remote.<namespace>`
 * a shipped client plugin reads is covered by an `inject` declaration.
 *
 * The generated Remote declarations own the argument count: an authored optional parameter is a
 * required position accepting `undefined`, so a call that omits it fails type checking.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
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

/** One `ctx.remote.<namespace>` read that no enclosing plugin scope declares. */
export interface UndeclaredClientRemote {
  readonly file: string
  readonly line: number
  readonly namespace: string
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

/** Module-scope declarations and relative imports of one client source file. */
interface ClientModule {
  readonly source: ts.SourceFile
  readonly declarations: ReadonlyMap<string, ts.Node>
  readonly imports: ReadonlyMap<string, { readonly file: string; readonly name: string }>
}

function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node
  while (ts.isAsExpression(current) || ts.isParenthesizedExpression(current)
    || ts.isNonNullExpression(current) || ts.isSatisfiesExpression(current)) {
    current = current.expression
  }
  return current
}

/** Service names of an `inject` value: string elements of an array, or keys of a config map. */
function injectNames(node: ts.Expression | undefined): string[] {
  if (node === undefined) return []
  const value = unwrapExpression(node)
  if (ts.isArrayLiteralExpression(value)) {
    return value.elements.flatMap(element => ts.isStringLiteralLike(element) ? [element.text] : [])
  }
  if (ts.isObjectLiteralExpression(value)) {
    return value.properties.flatMap(property =>
      property.name !== undefined && (ts.isStringLiteralLike(property.name) || ts.isIdentifier(property.name))
        ? [property.name.text]
        : [])
  }
  return []
}

function resolveClientFile(from: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined
  const base = resolve(dirname(from), specifier)
  return [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]
    .find(file => /\.tsx?$/u.test(file) && existsSync(file))
}

function parseClientModule(file: string): ClientModule {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
  const declarations = new Map<string, ts.Node>()
  const imports = new Map<string, { file: string; name: string }>()
  for (const statement of source.statements) {
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name !== undefined) {
      declarations.set(statement.name.text, statement)
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.initializer !== undefined) {
          declarations.set(declaration.name.text, declaration.initializer)
        }
      }
    } else if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const target = resolveClientFile(file, statement.moduleSpecifier.text)
      const named = statement.importClause?.namedBindings
      if (target === undefined || named === undefined || !ts.isNamedImports(named)) continue
      for (const element of named.elements) {
        imports.set(element.name.text, { file: target, name: (element.propertyName ?? element.name).text })
      }
    }
  }
  return { source, declarations, imports }
}

/** Whether an expression reads the Remote service: `<context>.remote`, or a variable initialized with it. */
function isRemoteService(node: ts.Expression, aliases: ReadonlySet<string>): boolean {
  const value = unwrapExpression(node)
  if (ts.isIdentifier(value)) return aliases.has(value.text)
  return ts.isPropertyAccessExpression(value) && value.name.text === 'remote'
}

/**
 * Report every `ctx.remote.<namespace>` read in one client package whose plugin scope does not
 * declare `remote.<namespace>`. Cordis resolves such a read through the `inject` of the enclosing
 * plugin fibers and throws when none names it. Declarations accumulate from the entry module's
 * `inject` export, through `ctx.inject([...], callback)` and `static inject`, into every
 * same-package function the scope references. `ctx.get('remote.<namespace>')` reads without a
 * declaration by design and is not reported.
 */
function findUndeclaredRemotesInPackage(clientDir: string): readonly UndeclaredClientRemote[] {
  const entry = [join(clientDir, 'index.ts'), join(clientDir, 'index.tsx')].find(file => existsSync(file))
  if (entry === undefined) return []
  const modules = new Map<string, ClientModule>()
  const moduleOf = (file: string): ClientModule => {
    const cached = modules.get(file)
    if (cached !== undefined) return cached
    const parsed = parseClientModule(file)
    modules.set(file, parsed)
    return parsed
  }
  const problems = new Map<string, UndeclaredClientRemote>()
  const reached = new Set<ts.Node>()
  const visited = new Map<ts.Node, Set<string>>()

  const report = (file: string, node: ts.Node, namespace: string, declared: ReadonlySet<string>): void => {
    reached.add(node)
    if (namespace.startsWith('$') || declared.has(`remote.${namespace}`)) return
    const { source } = moduleOf(file)
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
    problems.set(`${file}:${String(line)}:${namespace}`, { file, line, namespace })
  }

  /** Report `node` itself when it selects a namespace from the Remote service. */
  const inspect = (file: string, node: ts.Node, declared: ReadonlySet<string>, aliases: ReadonlySet<string>): void => {
    if (ts.isPropertyAccessExpression(node) && isRemoteService(node.expression, aliases)) {
      report(file, node, node.name.text, declared)
    } else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
      && isRemoteService(node.expression, aliases)) {
      report(file, node, node.argumentExpression.text, declared)
    } else if (ts.isVariableDeclaration(node) && node.initializer !== undefined
      && ts.isObjectBindingPattern(node.name) && isRemoteService(node.initializer, aliases)) {
      for (const element of node.name.elements) {
        const key = element.propertyName ?? element.name
        if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) report(file, element, key.text, declared)
      }
    }
  }

  const aliasesIn = (root: ts.Node, inherited: ReadonlySet<string> = new Set()): ReadonlySet<string> => {
    const aliases = new Set(inherited)
    const collect = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined
        && isRemoteService(node.initializer, aliases)) aliases.add(node.name.text)
      ts.forEachChild(node, collect)
    }
    collect(root)
    return aliases
  }

  const follow = (file: string, name: string, declared: ReadonlySet<string>, seen = new Set<string>()): void => {
    const key = `${file}\0${name}`
    if (seen.has(key)) return
    seen.add(key)
    const module = moduleOf(file)
    const declaration = module.declarations.get(name)
    if (declaration !== undefined) {
      const signature = [...declared].sort().join('\0')
      const signatures = visited.get(declaration) ?? new Set<string>()
      if (signatures.has(signature)) return
      signatures.add(signature)
      visited.set(declaration, signatures)
      walk(file, declaration, declared, aliasesIn(declaration))
      return
    }
    const imported = module.imports.get(name)
    if (imported !== undefined) follow(imported.file, imported.name, declared, seen)
  }

  const walk = (file: string, node: ts.Node, declared: ReadonlySet<string>, aliases: ReadonlySet<string>): void => {
    if (ts.isTypeNode(node)) return
    inspect(file, node, declared, aliases)
    if (ts.isClassLike(node)) {
      const own = node.members.flatMap(member =>
        ts.isPropertyDeclaration(member) && ts.isIdentifier(member.name) && member.name.text === 'inject'
          ? injectNames(member.initializer)
          : [])
      const scoped = new Set([...declared, ...own])
      ts.forEachChild(node, child => { walk(file, child, scoped, aliases) })
      return
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'inject') {
      const [dependencies, ...callbacks] = node.arguments
      const scoped = new Set([...declared, ...injectNames(dependencies)])
      walk(file, node.expression, declared, aliases)
      for (const callback of callbacks) walk(file, callback, scoped, aliases)
      return
    }
    if (ts.isIdentifier(node)) {
      // A member or declaration name is not a reference to the module-scope symbol it may share a name with.
      const isName = 'name' in node.parent && node.parent.name === node && !ts.isShorthandPropertyAssignment(node.parent)
      if (!isName) follow(file, node.text, declared)
      return
    }
    ts.forEachChild(node, child => { walk(file, child, declared, aliases) })
  }

  const base = new Set(injectNames(moduleOf(entry).declarations.get('inject') as ts.Expression | undefined))
  follow(entry, 'apply', base)

  // Reads the scope walk cannot attribute to a plugin scope still need a declaration somewhere in the package.
  const files = collectFiles(clientDir, new Set(['.ts', '.tsx']))
  const anywhere = new Set(base)
  const eachNode = (visit: (file: string, node: ts.Node, aliases: ReadonlySet<string>) => void): void => {
    for (const file of files) {
      const { source } = moduleOf(file)
      const aliases = aliasesIn(source)
      const each = (node: ts.Node): void => {
        visit(file, node, aliases)
        ts.forEachChild(node, each)
      }
      each(source)
    }
  }
  eachNode((_file, node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'inject') {
      for (const name of injectNames(node.arguments[0])) anywhere.add(name)
    } else if (ts.isPropertyDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'inject') {
      for (const name of injectNames(node.initializer)) anywhere.add(name)
    }
  })
  eachNode((file, node, aliases) => {
    if (!reached.has(node)) inspect(file, node, anywhere, aliases)
  })
  return [...problems.values()]
}

/**
 * Scan shipped Hua client plugins from `hua/bundle/hua-base/cordis.patch.yml` for
 * `ctx.remote.<namespace>` reads without a matching `remote.<namespace>` declaration.
 * Works on a clean source checkout without built `lib/` artifacts.
 * @param sourceRoot - Repository root to scan.
 * @returns Undeclared reads in file and line order, with repository-relative paths.
 */
export function findUndeclaredClientRemotes(sourceRoot = ROOT): readonly UndeclaredClientRemote[] {
  const shipped = readShippedHuaPackages(sourceRoot)
  return listHuaPackageDirs(sourceRoot)
    .filter(pkgDir => shipped.has(readPackageManifest(pkgDir).name ?? ''))
    .flatMap(pkgDir => findUndeclaredRemotesInPackage(join(pkgDir, 'src', 'client')))
    .map(problem => ({ ...problem, file: relative(sourceRoot, problem.file) }))
    .sort((left, right) => left.file.localeCompare(right.file) || left.line - right.line)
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
  const undeclared = findUndeclaredClientRemotes(ROOT)
  if (undeclared.length > 0) {
    for (const { file, line, namespace } of undeclared) {
      console.error(
        `verify-client-remotes: ${file}:${String(line)} reads ctx.remote.${namespace} without declaring 'remote.${namespace}'; add it to the enclosing ctx.inject([...]) or the plugin's inject export`,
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
