/**
 * Validate Cordis Loader entry metadata and package resolution.
 *
 * The Loader interpolates a plugin entry's `config` (after declared injections
 * activate, against that plugin context) and the entry `disabled` field (at
 * every mount decision, against the loader context). Every other entry
 * metadata field stays static, so an expression there remains truthy data and
 * silently changes composition. Shipped and test-only dsh overlays resolve
 * named plugins from the CLI application's owning manifest; package-owned
 * Loader fixtures resolve from their package manifest.
 */

import { existsSync, globSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { Script } from 'node:vm'
import ts from 'typescript'
import type { DshBundleManifest } from '../packages/util/package-manifest/src/types.ts'
import { bundlePatchFiles, bundlePatchPaths } from '../packages/boot/app-boot/src/profile.ts'
import { cordisConfigFiles } from './cordis-config-files.ts'
import { contextKeyMap } from './cordis-walk.ts'
import { isAgentPresetEntry, presetDefinitions, isCordisGroupEntry, isJsExpr, loadCordisYaml } from './cordis-yaml.ts'

export interface PackageManifest {
  name?: string
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
  dsh?: { bundle?: DshBundleManifest }
}

export interface PluginReference {
  file: string
  name: string
}

const root = resolve(import.meta.dirname, '..')
// These overlays are consumed by the built dsh app, so their bare specifiers
// resolve from apps/cli.
const appOverlayFiles = new Set([
  ...globSync('apps/cli/config/examples/**/*.yml', { cwd: root }),
])
const metadataFields = ['id', 'name', 'group', 'inject', 'intercept', 'isolate'] as const

/** The adaptive directory picker package (mounts a backend row at boot). */
const CHOOSER_PACKAGE = '@deepseek-ai/dsh-host-directory-picker-auto'

/**
 * The packages the chooser mounts by runtime string (mirror of its exported
 * `BACKEND_PACKAGES`), invisible to yml-row scanning: a composition mounting
 * the chooser must resolve every one, or keyless Linux CI (which only ever
 * resolves `browse`) hides a dropped `-native` dependency until a macOS boot.
 * The chooser's browser face mounts no package by name; both picking surfaces
 * are ordinary roster rows the yml scan already sees.
 */
const CHOOSER_BACKEND_PACKAGES = [
  '@deepseek-ai/dsh-host-directory-picker-native',
  '@deepseek-ai/dsh-host-directory-picker-browse',
]
/** Runtime-neutral shared contract packages (hua/docs/01-architecture.md §2) never touch Cordis Context. */
const HUA_RUNTIME_NEUTRAL_PACKAGES = new Set(['@hua/contracts', '@hua/ids', '@hua/provider-callers'])
/** M4 Hua packages that are not yet wired into the product profile and must not cause false alarms. */
const HUA_UNWIRED_M4_PACKAGES = new Set(['@hua/entitlement'])
const errors: string[] = []
const pluginReferences: PluginReference[] = []

if (import.meta.main) {
  const files = cordisConfigFiles(root)

  for (const file of files) {
    const document = loadCordisYaml(readFileSync(resolve(root, file), 'utf8'))
    if (!isUnknownArray(document)) {
      errors.push(`${file}: root must be a Loader entry array`)
      continue
    }
    for (let index = 0; index < document.length; index++) {
      validateEntry(document[index], file, `[${index}]`)
    }
  }

  errors.push(...validateAppResolution())
  errors.push(...validatePackageTestResolution())
  errors.push(...packageTestFixtureDependencyErrors())
  errors.push(...validateSourcePlaneResolution())
  errors.push(...validatePresetPlaneSeparation())
  errors.push(...validateClientHalvesDeclared())
  errors.push(...validateHuaProfileServiceProviders())

  if (errors.length > 0) {
    console.error('verify-cordis-config: invalid Loader metadata or plugin package resolution:')
    for (const error of errors) console.error(`- ${error}`)
    process.exitCode = 1
  } else {
    console.log(`verify-cordis-config: ${files.length} config files passed.`)
  }
}

/**
 * A browser plugin must declare the browser half it ships.
 *
 * The browser roster is discovered by scanning composed packages for a
 * `dsh.client` block, and the node half of a surface plugin is an empty
 * `apply`. A `packages/client` package that exports `./client` without that
 * block therefore composes, activates, and contributes nothing — its bundle is
 * never served and no error is raised anywhere. The mismatch is invisible in
 * the composition file, so it is checked against the manifests instead. Only
 * this group is checked: a Host package's `./client` export is the typed wire
 * face its browser consumers import, not a plugin the roster serves.
 * @returns one violation per client package whose `./client` export and
 * `dsh.client` declaration disagree.
 */
function validateClientHalvesDeclared(): string[] {
  return globSync('packages/client/*/package.json', { cwd: root }).flatMap((manifestPath) => {
    const manifest = readManifest(manifestPath) as PackageManifest & {
      exports?: Record<string, unknown>
      dsh?: { client?: unknown }
    }
    const shipsClient = manifest.exports !== undefined && Object.hasOwn(manifest.exports, './client')
    const declaresClient = manifest.dsh?.client !== undefined
    if (shipsClient === declaresClient) return []
    return [shipsClient
      ? `${manifestPath}: exports "./client" but declares no dsh.client, so its browser half is never served`
      : `${manifestPath}: declares dsh.client but exports no "./client" entry to serve`]
  })
}

/**
 * No shipped agent preset may repeat an unscoped row the host composition still runs.
 * Root tool registries select through the mounting scope and may appear on both planes.
 *
 * A preset contributes what ONE session adds to the host's registries. A row
 * active on both planes is therefore mounted twice — once per process and once
 * per session — and what that costs depends on what the row does: a provider
 * behind an `isolate` realm shadows the host's for its own consumers, so a host
 * contributor to that service reaches nobody; a row that registers into a host
 * singleton registers once per live session, so the second one collides.
 *
 * Both failure modes have occurred. A preset-local provider once shadowed the
 * host route that its consumer needed, and a host-registry contribution once
 * registered again for every live session until the second registration threw.
 * Neither changes a tool catalog, so no catalog assertion can see them — and the
 * shipped presets are near-copies of each other, so a fix applied to three of
 * four is the normal failure.
 * @returns one diagnostic per preset row that is also active on the host plane.
 */
function validatePresetPlaneSeparation(): string[] {
  const problems: string[] = []
  // The shipped Web surface is two bundle layers over an empty root; the web
  // layer is its host patch followed by one patch file per shipped preset.
  const hostFile = 'packages/bundle/base/cordis.patch.yml'
  const overlayDir = 'packages/bundle/web-app'
  const overlayManifest = JSON.parse(readFileSync(resolve(root, overlayDir, 'package.json'), 'utf8')) as { dsh: { bundle: DshBundleManifest } }
  const overlayFiles = bundlePatchFiles(overlayManifest.dsh.bundle).map(file => `${overlayDir}/${file.replace(/^\.\//, '')}`)
  const disabled = new Set<string>()
  const overlayRows = new Set<string>()
  for (const file of overlayFiles) {
    for (const entry of loadEntries(file)) {
      if (!isRecord(entry)) continue
      if (entry.disabled === true && typeof entry.id === 'string') disabled.add(entry.id)
    }
    for (const id of rowIds(file)) overlayRows.add(id)
  }
  // The overlay's own inserts are host-plane too; its disables take them back out.
  const active = new Set([...rowIds(hostFile), ...overlayRows].filter(id => !disabled.has(id)))
  for (const file of overlayFiles) {
    for (const definition of presetDefinitions(loadEntries(file))) {
      for (const id of exclusivePlaneRowIds(definition.plugins)) {
        if (active.has(id)) problems.push(`${file}#${definition.id}: row "${id}" is also active in the host composition; a row belongs to exactly one plane`)
      }
    }
  }
  return problems
}

/** Every entry of one config file, or an empty list when it is not an entry array. */
function loadEntries(file: string): unknown[] {
  const document = loadCordisYaml(readFileSync(resolve(root, file), 'utf8'))
  return isUnknownArray(document) ? document : []
}

/**
 * Row ids declared anywhere in one config file, including inside group `config`
 * lists — a preset nests most of its rows in `isolate` groups.
 * @param file - repository-relative config path.
 * @returns the declared ids.
 */
function rowIds(file: string): Set<string> {
  return exclusivePlaneRowIds(loadEntries(file))
}

/**
 * Collect rows that cannot be shared between the host and a preset.
 * @param rows - parsed Loader entries, including inserts and groups.
 * @returns ids excluding the executor plugins whose registrations are scope-owned.
 */
export function exclusivePlaneRowIds(rows: unknown): Set<string> {
  const ids = new Set<string>()
  const walk = (value: unknown): void => {
    if (isUnknownArray(value)) {
      for (const item of value) walk(item)
      return
    }
    if (!isRecord(value)) return
    if (typeof value.id === 'string' && typeof value.name === 'string'
      && value.name !== '@deepseek-ai/dsh-tool-registry-native'
      && value.name !== '@deepseek-ai/dsh-tool-registry-ptc') ids.add(value.id)
    walk(value.insert)
    if (isCordisGroupEntry(value)) walk(value.config)
  }
  walk(rows)
  return ids
}

function validateEntry(value: unknown, file: string, path: string): void {
  if (!isRecord(value)) {
    errors.push(`${file}${path}: entry must be an object`)
    return
  }
  recordPlugin(value, file)
  validateMetadata(value, file, path)
  if (isCordisGroupEntry(value)) {
    for (let index = 0; index < value.config.length; index++) {
      validateEntry(value.config[index], file, `${path}.config[${index}]`)
    }
  }
  if (isAgentPresetEntry(value)) {
    for (let index = 0; index < value.config.plugins.length; index++) validateEntry(value.config.plugins[index], file, `${path}.config.plugins[${index}]`)
  }
  if (isUnknownArray(value.insert)) {
    for (let index = 0; index < value.insert.length; index++) {
      validateEntry(value.insert[index], file, `${path}.insert[${index}]`)
    }
  }
  if (value.name !== '@deepseek-ai/cordis-plugin-include') return
  const config = value.config
  if (!isRecord(config) || !isUnknownArray(config.patches)) return
  for (let index = 0; index < config.patches.length; index++) {
    const patch = config.patches[index]
    const patchPath = `${path}.config.patches[${index}]`
    if (!isRecord(patch)) continue
    recordPlugin(patch, file)
    validateMetadata(patch, file, patchPath)
    if (!isUnknownArray(patch.insert)) continue
    for (let insertIndex = 0; insertIndex < patch.insert.length; insertIndex++) {
      validateEntry(patch.insert[insertIndex], file, `${patchPath}.insert[${insertIndex}]`)
    }
  }
}

function recordPlugin(entry: Record<string, unknown>, file: string): void {
  if (typeof entry.name === 'string') pluginReferences.push({ file, name: entry.name })
}

function validateAppResolution(): string[] {
  const violations: string[] = []
  const bundleManifests = bundleManifestPaths()
  // App overlays (and any config left under apps/cli/config) resolve from the
  // dsh app's own dependency surface — the runtime resolution mirrors it.
  const appManifest = readManifest('apps/cli/package.json')
  const appDependencies = {
    ...appManifest.dependencies,
    // Runtime resolution includes every in-box bundle's own dependencies.
    // Optional Profile bundles stay outside the app installation until that
    // Profile installs them.
    ...Object.fromEntries(globSync('packages/bundle/*/package.json', { cwd: root })
      .flatMap(file => Object.entries(readManifest(file).dependencies ?? {}))),
  }
  const shipped = new Set(globSync('*.cordis.yml', { cwd: resolve(root, 'apps/cli/config') })
    .map(file => `apps/cli/config/${file}`))
  const appReferences = pluginReferences.filter(reference => shipped.has(reference.file) || appOverlayFiles.has(reference.file))
  violations.push(...missingPluginDependencies(
    appReferences,
    appDependencies,
    'apps/cli/package.json dependencies or a bundle manifest',
  ))
  const appTestReferences = pluginReferences.filter(reference => reference.file.startsWith('apps/cli/tests/'))
  violations.push(...missingPluginDependencies(
    appTestReferences,
    { ...appManifest.dependencies, ...appManifest.devDependencies },
    'apps/cli/package.json dependencies or devDependencies',
  ))
  // Each bundle's patch rows must resolve from that bundle's own dependencies:
  // per-layer resolution anchors on the bundle package directory.
  for (const manifestPath of bundleManifests) {
    const bundleDir = manifestPath.replace(/\/package\.json$/, '')
    const manifest = readManifest(manifestPath)
    const bundle = manifest.dsh?.bundle
    if (bundle === undefined) continue
    const patchFiles = new Set(bundlePatchPaths(resolve(root, bundleDir), bundle)
      .map(file => relative(root, file).replaceAll('\\', '/')))
    const references = pluginReferences.filter(reference => patchFiles.has(reference.file))
    violations.push(...bundlePluginDependencyErrors(manifestPath, manifest, references))
  }
  return violations
}

/**
 * Package-owned Loader fixtures resolve named plugins from their package's
 * dependency surface, not from a repository-level test umbrella.
 * @returns one violation per configured package absent from the owner manifest.
 */
function validatePackageTestResolution(): string[] {
  const referencesByManifest = new Map<string, PluginReference[]>()
  for (const reference of pluginReferences) {
    const manifestPath = packageTestManifestPath(reference.file)
    if (manifestPath === undefined) continue
    const references = referencesByManifest.get(manifestPath) ?? []
    references.push(reference)
    referencesByManifest.set(manifestPath, references)
  }
  return [...referencesByManifest].flatMap(([manifestPath, references]) =>
    packageTestPluginDependencyErrors(manifestPath, readManifest(manifestPath), references))
}

/**
 * Validate the named plugins one package-owned Loader fixture resolves.
 * Self-references use Node package self-resolution; every other package must
 * be an ordinary production or test dependency of the owner.
 * @param manifestPath Repository-relative owner manifest path.
 * @param manifest Parsed owner manifest.
 * @param references Named plugin references from owner-local test configs.
 * @returns Missing dependency diagnostics.
 */
export function packageTestPluginDependencyErrors(
  manifestPath: string,
  manifest: PackageManifest,
  references: readonly PluginReference[],
): string[] {
  return missingPluginDependencies(
    references.filter(reference => packageNameFromSpecifier(reference.name) !== manifest.name),
    { ...manifest.dependencies, ...manifest.devDependencies },
    `${manifestPath} dependencies or devDependencies`,
  )
}

/**
 * Validate imports made by fixture modules adjacent to package-owned Loader
 * configs. These files execute as plain Node/tsx children, so a stale root
 * `node_modules` link must not hide an undeclared dependency.
 * @param repoRoot Repository root to scan.
 * @returns Missing dependency diagnostics.
 */
export function packageTestFixtureDependencyErrors(repoRoot: string = root): string[] {
  const fixtureDirectories = new Set(cordisConfigFiles(repoRoot)
    .filter(file => packageTestManifestPath(file) !== undefined)
    .map(file => dirname(file).replaceAll('\\', '/')))
  if (fixtureDirectories.size === 0) {
    return ['package test fixture dependency scan found no package-owned Loader configs']
  }
  const referencesByManifest = new Map<string, PluginReference[]>()
  let fixtureModuleCount = 0
  for (const fixtureDirectory of fixtureDirectories) {
    const files = globSync([
      `${fixtureDirectory}/**/*.ts`,
      `${fixtureDirectory}/**/*.mjs`,
    ], { cwd: repoRoot })
    fixtureModuleCount += files.length
    for (const file of files) {
      const manifestPath = packageTestManifestPath(file)
      if (manifestPath === undefined) continue
      const references = referencesByManifest.get(manifestPath) ?? []
      const source = readFileSync(resolve(repoRoot, file), 'utf8')
      for (const imported of ts.preProcessFile(source, true, true).importedFiles) {
        references.push({ file: file.replaceAll('\\', '/'), name: imported.fileName })
      }
      referencesByManifest.set(manifestPath, references)
    }
  }
  if (fixtureModuleCount === 0) {
    return ['package test fixture dependency scan found no fixture modules beside Loader configs']
  }
  return [...referencesByManifest].flatMap(([manifestPath, references]) =>
    packageTestPluginDependencyErrors(
      manifestPath,
      readManifest(manifestPath, repoRoot),
      references,
    ))
}

/** Owner manifest for a package-local test path. */
function packageTestManifestPath(file: string): string | undefined {
  const match = /^(packages\/[^/]+\/[^/]+)\/tests(?:\/|$)/.exec(file.replaceAll('\\', '/'))
  return match?.[1] === undefined ? undefined : `${match[1]}/package.json`
}

/**
 * Discover workspace Bundle packages from their manifest declaration.
 * @param repoRoot Repository root to scan.
 * @returns Sorted slash-normalized repository-relative package manifest paths.
 */
export function bundleManifestPaths(repoRoot: string = root): string[] {
  return globSync(['packages/*/*/package.json', 'hua/bundle/*/package.json'], { cwd: repoRoot })
    .filter(path => readManifest(path, repoRoot).dsh?.bundle?.patch !== undefined)
    .map(path => path.replaceAll('\\', '/'))
    .sort()
}

/**
 * Validate plugin packages referenced by one Bundle patch.
 * @param manifestPath Repository-relative Bundle manifest path.
 * @param manifest Parsed Bundle manifest.
 * @param references Plugin rows read from the Bundle package directory.
 * @returns Missing production dependency diagnostics.
 */
export function bundlePluginDependencyErrors(
  manifestPath: string,
  manifest: PackageManifest,
  references: readonly PluginReference[],
): string[] {
  return missingPluginDependencies(
    // A Bundle may mount its own package (for example, its provider or runtime row).
    references.filter(reference => packageNameFromSpecifier(reference.name) !== manifest.name),
    { ...manifest.dependencies, ...manifest.optionalDependencies },
    `${manifestPath} dependencies or optionalDependencies`,
  )
}

/**
 * Decide whether one resolved configured specifier stays in the source plane.
 * @param packageDirectory - Absolute directory of the workspace package the specifier names.
 * @param resolvedFileName - File the tsconfig `paths` facade resolved the specifier to, or undefined when it did not resolve.
 * @returns Whether the file is a `.ts`/`.tsx` source of that package or any file under its `src/`, such as the
 *   hand-written `src/index.js` Host entry that tsx loads for a package root mapped to `src`; a declaration or
 *   JavaScript file under built `lib/`, or a file of another package, is the artifact-plane fallback.
 */
export function resolvesToPackageSource(packageDirectory: string, resolvedFileName: string | undefined): boolean {
  if (resolvedFileName === undefined) return false
  const inside = (directory: string): boolean => {
    const path = relative(directory, resolvedFileName)
    return path !== '' && !path.startsWith('..') && !isAbsolute(path)
  }
  if (!inside(packageDirectory)) return false
  return inside(join(packageDirectory, 'src')) || (/\.tsx?$/u.test(resolvedFileName) && !resolvedFileName.endsWith('.d.ts'))
}

/**
 * Every configured specifier of a local workspace package must resolve through
 * the tsconfig `paths` facade into that package's `src/`. The `dsh` source
 * launch (tsx) and vitest resolve in the source plane; without a `paths` match
 * they fall back to package `exports`, which reach built `lib/` — present on a
 * built dev tree, absent on a clean one — so a missing mapping boots locally
 * yet breaks every clean checkout.
 */
function validateSourcePlaneResolution(): string[] {
  const violations: string[] = []
  const localPackages = localPackageDirectories()
  const config = ts.readConfigFile(resolve(root, 'tsconfig.base.json'), path => ts.sys.readFile(path))
  if (config.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'))
  }
  const { options, errors: optionErrors } = ts.convertCompilerOptionsFromJson(
    (config.config as { compilerOptions?: unknown }).compilerOptions,
    root,
    'tsconfig.base.json',
  )
  if (optionErrors.length > 0) {
    throw new Error(optionErrors.map(error => ts.flattenDiagnosticMessageText(error.messageText, '\n')).join('\n'))
  }
  // convertCompilerOptionsFromJson leaves `pathsBasePath` unset, so relative
  // `paths` targets resolve against the host's current directory; anchor it to
  // the repository root to keep the gate cwd-independent.
  const host: ts.ModuleResolutionHost = {
    fileExists: path => ts.sys.fileExists(path),
    readFile: path => ts.sys.readFile(path),
    directoryExists: path => ts.sys.directoryExists(path),
    getCurrentDirectory: () => root,
  }
  const containingFile = resolve(root, 'scripts/verify-cordis-config.ts')
  const locationsBySpecifier = new Map<string, { readonly directory: string; readonly files: Set<string> }>()
  for (const reference of pluginReferences) {
    const packageName = packageNameFromSpecifier(reference.name)
    const directory = packageName === undefined ? undefined : localPackages.get(packageName)
    if (directory === undefined) continue
    const locations = locationsBySpecifier.get(reference.name) ?? { directory, files: new Set<string>() }
    locations.files.add(reference.file)
    locationsBySpecifier.set(reference.name, locations)
  }
  for (const [specifier, { directory, files: locations }] of locationsBySpecifier) {
    const resolved = ts.resolveModuleName(specifier, containingFile, options, host).resolvedModule
    if (resolvesToPackageSource(directory, resolved?.resolvedFileName)) continue
    violations.push(`${[...locations].join(', ')}: ${specifier} does not resolve to workspace source through tsconfig.base.json paths (add a mapping so the tsx source launch does not depend on built lib/)`)
  }
  return violations
}

function missingPluginDependencies(
  references: readonly PluginReference[],
  dependencies: Readonly<Record<string, string>>,
  dependencyOwner: string,
): string[] {
  const requiredPackages = new Map<string, Set<string>>()
  const require = (packageName: string, file: string): void => {
    const locations = requiredPackages.get(packageName) ?? new Set<string>()
    locations.add(file)
    requiredPackages.set(packageName, locations)
  }
  for (const reference of references) {
    const packageName = packageNameFromSpecifier(reference.name)
    if (packageName === undefined) continue
    require(packageName, reference.file)
    if (packageName === CHOOSER_PACKAGE) {
      for (const backend of CHOOSER_BACKEND_PACKAGES) require(backend, reference.file)
    }
  }
  return [...requiredPackages].flatMap(([packageName, locations]) => packageName in dependencies
    ? []
    : `${[...locations].join(', ')}: ${packageName} must be declared in ${dependencyOwner}`)
}

function readManifest(path: string, repoRoot: string = root): PackageManifest {
  return JSON.parse(readFileSync(resolve(repoRoot, path), 'utf8')) as PackageManifest
}

function localPackageDirectories(): Map<string, string> {
  const manifests = globSync([
    'packages/*/*/package.json',
    'hua/packages/*/*/package.json',
    'hua/bundle/*/package.json',
    'vendor/*/package.json',
    'vendor/im/*/package.json',
  ], { cwd: root })
  const packages = new Map<string, string>()
  for (const manifestPath of manifests) {
    const manifest = readManifest(manifestPath)
    if (manifest.name !== undefined) packages.set(manifest.name, resolve(root, dirname(manifestPath)))
  }
  return packages
}

function packageNameFromSpecifier(specifier: string): string | undefined {
  if (specifier.startsWith('.') || specifier.startsWith('/') || /^[a-z][a-z+.-]*:/i.test(specifier)) return undefined
  const segments = specifier.split('/')
  if (specifier.startsWith('@')) {
    return segments.length >= 2 ? `${segments[0]}/${segments[1]}` : undefined
  }
  return segments[0] || undefined
}

function validateMetadata(entry: Record<string, unknown>, file: string, path: string): void {
  for (const problem of metadataExpressionErrors(entry, path)) {
    errors.push(`${file}${problem}`)
  }
}

/**
 * Expression-node diagnostics for one entry. `disabled` is the single
 * interpolated metadata field: its own `!!js` expression node is allowed and
 * must parse, while expressions nested below it stay truthy data; every other
 * metadata field must stay fully static.
 * @param entry - one loader entry (or patch row).
 * @param path - the entry's diagnostic path prefix.
 * @returns one diagnostic per offending expression.
 */
export function metadataExpressionErrors(entry: Record<string, unknown>, path: string): string[] {
  const problems: string[] = []
  for (const field of metadataFields) {
    if (!(field in entry)) continue
    const expressionPaths: string[] = []
    collectExpressionPaths(entry[field], `${path}.${field}`, expressionPaths)
    for (const expressionPath of expressionPaths) problems.push(`${expressionPath}: !!js is not interpolated here`)
  }
  const disabled = entry.disabled
  if (disabled !== undefined) {
    if (isJsExpr(disabled)) {
      const detail = disabledExpressionProblem(disabled.__jsExpr)
      if (detail !== undefined) problems.push(`${path}.disabled${detail}`)
    } else {
      // A non-expression value gates on Boolean() at mount; an expression
      // nested anywhere below it never evaluates, so it must stay literal.
      const expressionPaths: string[] = []
      collectExpressionPaths(disabled, `${path}.disabled`, expressionPaths)
      for (const expressionPath of expressionPaths) problems.push(`${expressionPath}: !!js is not interpolated here`)
    }
  }
  return problems
}

/**
 * Parse-only validation of a `disabled` expression: the Loader evaluates it
 * at every mount decision, and a syntax error would fail the boot — rejecting
 * it here moves that failure to the earliest resolvable point.
 * @param expression - the `!!js` expression text.
 * @returns the diagnostic suffix, or `undefined` when the expression parses.
 */
function disabledExpressionProblem(expression: string): string | undefined {
  try {
    // Compilation only — constructing a Script does not execute its source.
    new Script(`(${expression})`)
    return undefined
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return `: disabled expression does not parse: ${detail}`
  }
}

function collectExpressionPaths(value: unknown, path: string, output: string[]): void {
  if (isJsExpr(value)) {
    output.push(path)
    return
  }
  if (isUnknownArray(value)) {
    for (let index = 0; index < value.length; index++) collectExpressionPaths(value[index], `${path}[${index}]`, output)
    return
  }
  if (!isRecord(value)) return
  for (const [key, child] of Object.entries(value)) collectExpressionPaths(child, `${path}.${key}`, output)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object'
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value)
}

interface HuaPackageRecord {
  readonly name: string
  readonly dir: string
  readonly hasClient: boolean
}

interface HuaServiceClassInfo {
  readonly className: string
  readonly file: string
  readonly isClient: boolean
  readonly serviceKey: string
  readonly remoteNamespace?: string
}

/**
 * Verify that every Hua service (`ctx.<service>`) and Hua Remote namespace
 * (`remote.<namespace>`) waited on by any mounted `@hua/ui-*` or `@hua/tool-*`
 * plugin in `hua/bundle/hua-base/cordis.patch.yml` is provided by at least one
 * mounted plugin in that product composition. `@hua/entitlement` belongs to M4
 * and is excluded before wiring.
 * @param repoRoot - Repository root containing `hua/bundle/hua-base/cordis.patch.yml` and `hua/packages/`.
 * @returns One diagnostic per unprovided Hua service or Remote namespace.
 */
export function validateHuaProfileServiceProviders(repoRoot: string = root): string[] {
  const patchRel = 'hua/bundle/hua-base/cordis.patch.yml'
  const patchPath = resolve(repoRoot, patchRel)
  if (!existsSync(patchPath)) return []

  const huaPackages = new Map<string, HuaPackageRecord>()
  for (const manifestRel of globSync('hua/packages/*/*/package.json', { cwd: repoRoot }).sort()) {
    const raw = JSON.parse(readFileSync(resolve(repoRoot, manifestRel), 'utf8')) as PackageManifest & {
      exports?: Record<string, unknown>
      dsh?: { client?: unknown; bundle?: DshBundleManifest }
    }
    if (typeof raw.name !== 'string') continue
    const dir = resolve(repoRoot, dirname(manifestRel))
    const hasClient = raw.dsh?.client !== undefined || (raw.exports !== undefined && Object.hasOwn(raw.exports, './client'))
    huaPackages.set(raw.name, { name: raw.name, dir, hasClient })
  }

  const textCache = new Map<string, string>()
  const readText = (absFile: string): string => {
    const cached = textCache.get(absFile)
    if (cached !== undefined) return cached
    const text = readFileSync(absFile, 'utf8')
    textCache.set(absFile, text)
    return text
  }

  const sourceCache = new Map<string, ts.SourceFile>()
  const parseSource = (absFile: string): ts.SourceFile => {
    const cached = sourceCache.get(absFile)
    if (cached !== undefined) return cached
    const parsed = ts.createSourceFile(absFile, readText(absFile), ts.ScriptTarget.Latest, false)
    sourceCache.set(absFile, parsed)
    return parsed
  }

  const isClientFile = (pkgDir: string, absFile: string): boolean => {
    const rel = relative(pkgDir, absFile).replaceAll('\\', '/')
    return rel === 'src/client.ts' || rel === 'src/client.tsx' || rel.startsWith('src/client/')
  }

  const ownerCache = new Map<string, HuaPackageRecord | null>()
  const ownerPackageOfFile = (absFile: string): HuaPackageRecord | undefined => {
    const cached = ownerCache.get(absFile)
    if (cached !== undefined) return cached ?? undefined
    for (const pkg of huaPackages.values()) {
      const rel = relative(pkg.dir, absFile)
      if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) {
        ownerCache.set(absFile, pkg)
        return pkg
      }
    }
    ownerCache.set(absFile, null)
    return undefined
  }

  const declaredHostServices = new Set<string>()
  const declaredClientServices = new Set<string>()
  const declaredRemoteNamespaces = new Set<string>()
  const serviceClassesByName = new Map<string, HuaServiceClassInfo[]>()
  const declarationPrefilter = /@deepseek-ai\/cordis|extends\s+(?:[\w$]+\.)*(?:Service|TypertRemoteService)\b/u

  for (const pkg of huaPackages.values()) {
    if (HUA_UNWIRED_M4_PACKAGES.has(pkg.name)) continue
    const files = globSync(['src/**/*.ts', 'src/**/*.tsx'], { cwd: pkg.dir }).sort()
    for (const fileRel of files) {
      const absFile = resolve(pkg.dir, fileRel)
      if (!declarationPrefilter.test(readText(absFile))) continue
      const clientFace = isClientFile(pkg.dir, absFile)
      const sf = parseSource(absFile)

      for (const stmt of sf.statements) {
        if (ts.isModuleDeclaration(stmt)
          && ts.isStringLiteral(stmt.name)
          && stmt.name.text === '@deepseek-ai/cordis'
          && stmt.body
          && ts.isModuleBlock(stmt.body)) {
          for (const key of contextKeyMap(stmt.body, sf).keys()) {
            if (clientFace) declaredClientServices.add(key)
            else declaredHostServices.add(key)
          }
        }

        if (ts.isClassDeclaration(stmt) && stmt.name !== undefined) {
          const classInfo = extractHuaServiceClass(stmt, absFile, clientFace)
          if (classInfo !== undefined) {
            const list = serviceClassesByName.get(classInfo.className) ?? []
            list.push(classInfo)
            serviceClassesByName.set(classInfo.className, list)
            if (clientFace) {
              declaredClientServices.add(classInfo.serviceKey)
            } else {
              declaredHostServices.add(classInfo.serviceKey)
              if (classInfo.remoteNamespace !== undefined) {
                declaredRemoteNamespaces.add(`remote.${classInfo.remoteNamespace}`)
              }
            }
          }
        }
      }
    }
  }

  const resolveCandidateFile = (basePath: string): string | undefined => {
    const stripped = basePath.replace(/\.(?:[cm]?js|tsx?)$/u, '')
    const candidates = [
      basePath,
      `${stripped}.ts`,
      `${stripped}.tsx`,
      join(basePath, 'index.ts'),
      join(basePath, 'index.tsx'),
    ]
    for (const candidate of candidates) {
      if (existsSync(candidate) && /\.(?:ts|tsx)$/u.test(candidate) && !candidate.endsWith('.d.ts')) {
        return candidate
      }
    }
    return undefined
  }

  const resolveHuaSpecifier = (specifier: string, fromFile?: string): string | undefined => {
    if (specifier.startsWith('.')) {
      if (fromFile === undefined) return undefined
      return resolveCandidateFile(resolve(dirname(fromFile), specifier))
    }
    const pkgName = packageNameFromSpecifier(specifier)
    if (pkgName === undefined || HUA_UNWIRED_M4_PACKAGES.has(pkgName) || HUA_RUNTIME_NEUTRAL_PACKAGES.has(pkgName)) {
      return undefined
    }
    const pkg = huaPackages.get(pkgName)
    if (pkg === undefined) return undefined
    const subpath = specifier.slice(pkgName.length).replace(/^\//u, '')
    if (subpath === '') {
      return resolveCandidateFile(join(pkg.dir, 'src'))
    }
    if (subpath === 'remote' || subpath === 'typert') return undefined
    if (subpath === 'client') {
      return resolveCandidateFile(join(pkg.dir, 'src', 'client'))
    }
    return resolveCandidateFile(join(pkg.dir, 'src', subpath))
  }

  const fileDeclaresPluginRuntime = (sf: ts.SourceFile): boolean => {
    for (const stmt of sf.statements) {
      if (ts.isExportAssignment(stmt)) return true
      const exported = ts.canHaveModifiers(stmt)
        && ts.getModifiers(stmt)?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword) === true
      if (!exported) continue
      if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === 'apply') return true
      if (ts.isClassDeclaration(stmt)
        && ts.getModifiers(stmt)?.some(mod => mod.kind === ts.SyntaxKind.DefaultKeyword) === true) {
        return true
      }
      if (ts.isVariableStatement(stmt)) {
        for (const decl of stmt.declarationList.declarations) {
          if (ts.isIdentifier(decl.name) && decl.name.text === 'apply') return true
        }
      }
    }
    return false
  }

  const resolveRuntimeEntryFiles = (entryFile: string, clientPlane: boolean): string[] => {
    const visited = new Set<string>()
    const runtimeEntries: string[] = []
    const walk = (file: string): void => {
      if (visited.has(file)) return
      visited.add(file)
      const owner = ownerPackageOfFile(file)
      if (owner !== undefined && isClientFile(owner.dir, file) !== clientPlane) return
      const sf = parseSource(file)
      if (fileDeclaresPluginRuntime(sf)) {
        runtimeEntries.push(file)
        return
      }
      for (const stmt of sf.statements) {
        if (!ts.isExportDeclaration(stmt) || stmt.isTypeOnly || !stmt.moduleSpecifier || !ts.isStringLiteral(stmt.moduleSpecifier)) {
          continue
        }
        const shouldFollow = stmt.exportClause === undefined
          || (ts.isNamedExports(stmt.exportClause)
            && stmt.exportClause.elements.some(el => !el.isTypeOnly && el.name.text === 'apply'))
        if (!shouldFollow) continue
        const target = resolveHuaSpecifier(stmt.moduleSpecifier.text, file)
        if (target !== undefined) walk(target)
      }
    }
    walk(entryFile)
    return runtimeEntries.length > 0 ? runtimeEntries : [entryFile]
  }

  const reachableCache = new Map<string, string[]>()
  const collectReachableRuntimeFiles = (entryFile: string, clientPlane: boolean): string[] => {
    const cacheKey = `${clientPlane ? 'client' : 'host'}:${entryFile}`
    const cached = reachableCache.get(cacheKey)
    if (cached !== undefined) return cached
    const seeds = resolveRuntimeEntryFiles(entryFile, clientPlane)
    const visited = new Set<string>()
    const queue = [...seeds]
    while (queue.length > 0) {
      const current = queue.shift()
      if (current === undefined || visited.has(current)) continue
      const owner = ownerPackageOfFile(current)
      if (owner === undefined || HUA_UNWIRED_M4_PACKAGES.has(owner.name)) continue
      if (isClientFile(owner.dir, current) !== clientPlane) continue
      visited.add(current)
      const sf = parseSource(current)
      for (const stmt of sf.statements) {
        if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
        const clause = stmt.importClause
        if (clause?.phaseModifier === ts.SyntaxKind.TypeKeyword) continue
        if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings) && !clause.name) {
          const hasValueImport = clause.namedBindings.elements.some(el => !el.isTypeOnly)
          if (!hasValueImport) continue
        }
        const resolved = resolveHuaSpecifier(stmt.moduleSpecifier.text, current)
        if (resolved === undefined || visited.has(resolved)) continue
        const resolvedOwner = ownerPackageOfFile(resolved)
        if (resolvedOwner === undefined) continue
        // Across packages, follow plugin/helper runtime roots alongside local module imports.
        if (resolvedOwner.name !== owner.name) {
          for (const seed of resolveRuntimeEntryFiles(resolved, clientPlane)) queue.push(seed)
        }
        queue.push(resolved)
      }
    }
    const result = [...visited]
    reachableCache.set(cacheKey, result)
    return result
  }

  const mountedHostSpecifiers = new Set<string>()
  const mountedClientSpecifiers = new Set<string>()
  const mountedPresetSpecifiers = new Set<string>()

  const collectMountedFromYaml = (nodes: unknown): void => {
    if (!isUnknownArray(nodes)) return
    for (const item of nodes) {
      if (!isRecord(item) || item.disabled === true) continue
      if (typeof item.name === 'string') {
        mountedHostSpecifiers.add(item.name)
        const pkgName = packageNameFromSpecifier(item.name)
        if (pkgName !== undefined && item.name === pkgName && huaPackages.get(pkgName)?.hasClient === true) {
          mountedClientSpecifiers.add(`${pkgName}/client`)
        }
      }
      if (isUnknownArray(item.insert)) collectMountedFromYaml(item.insert)
      if (isCordisGroupEntry(item)) collectMountedFromYaml(item.config)
      if (isRecord(item.config)) {
        for (const listKey of ['plugins', 'directorPlugins'] as const) {
          const childList = item.config[listKey]
          if (!isUnknownArray(childList)) continue
          for (const child of childList) {
            if (isRecord(child) && child.disabled !== true && typeof child.name === 'string') {
              mountedPresetSpecifiers.add(child.name)
            }
          }
        }
      }
    }
  }

  collectMountedFromYaml(loadCordisYaml(readFileSync(patchPath, 'utf8')))

  const providedHostServices = new Set<string>()
  const providedPresetServices = new Set<string>()
  const providedClientServices = new Set<string>()
  const providedRemoteNamespaces = new Set<string>()

  const recordProvidedFromFiles = (
    files: readonly string[],
    clientPlane: boolean,
    serviceSink: Set<string>,
  ): void => {
    const fileSet = new Set(files)
    const activateClassName = (className: string, importedPackages: ReadonlySet<string>): void => {
      const candidates = serviceClassesByName.get(className) ?? []
      for (const candidate of candidates) {
        if (candidate.isClient !== clientPlane) continue
        const candidateOwner = ownerPackageOfFile(candidate.file)?.name
        if (!fileSet.has(candidate.file) && (candidateOwner === undefined || !importedPackages.has(candidateOwner))) {
          continue
        }
        serviceSink.add(candidate.serviceKey)
        if (!clientPlane && candidate.remoteNamespace !== undefined) {
          providedRemoteNamespaces.add(`remote.${candidate.remoteNamespace}`)
        }
      }
    }

    const providerPrefilter = /\.provide\s*\(|\.plugin\s*\(|\bnew\s+[\w$]|\bdefault\b/u
    for (const file of files) {
      if (!providerPrefilter.test(readText(file))) continue
      const sf = parseSource(file)
      const importedPackages = new Set<string>()
      for (const stmt of sf.statements) {
        if (ts.isImportDeclaration(stmt)
          && ts.isStringLiteral(stmt.moduleSpecifier)
          && stmt.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword) {
          const pkgName = packageNameFromSpecifier(stmt.moduleSpecifier.text)
          if (pkgName !== undefined) importedPackages.add(pkgName)
        }
        if (ts.isClassDeclaration(stmt)
          && stmt.name !== undefined
          && ts.getModifiers(stmt)?.some(mod => mod.kind === ts.SyntaxKind.DefaultKeyword) === true) {
          activateClassName(stmt.name.text, importedPackages)
        }
      }
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
          const method = node.expression.name.text
          if (method === 'provide') {
            const firstArg = node.arguments[0]
            if (firstArg !== undefined && ts.isStringLiteral(firstArg)) {
              serviceSink.add(firstArg.text)
            }
          } else if (method === 'plugin') {
            const target = rightmostIdentifier(node.arguments[0])
            if (target !== undefined) activateClassName(target, importedPackages)
          }
        } else if (ts.isNewExpression(node)) {
          const target = rightmostIdentifier(node.expression)
          if (target !== undefined) activateClassName(target, importedPackages)
        }
        ts.forEachChild(node, visit)
      }
      ts.forEachChild(sf, visit)
    }
  }

  for (const specifier of mountedHostSpecifiers) {
    const entry = resolveHuaSpecifier(specifier)
    if (entry === undefined) continue
    recordProvidedFromFiles(collectReachableRuntimeFiles(entry, false), false, providedHostServices)
  }
  for (const specifier of mountedPresetSpecifiers) {
    const entry = resolveHuaSpecifier(specifier)
    if (entry === undefined) continue
    recordProvidedFromFiles(collectReachableRuntimeFiles(entry, false), false, providedPresetServices)
  }
  for (const specifier of mountedClientSpecifiers) {
    const entry = resolveHuaSpecifier(specifier)
    if (entry === undefined) continue
    recordProvidedFromFiles(collectReachableRuntimeFiles(entry, true), true, providedClientServices)
  }

  const isTargetConsumer = (specifier: string): boolean => {
    const pkgName = packageNameFromSpecifier(specifier)
    return pkgName !== undefined && (pkgName.startsWith('@hua/ui-') || pkgName.startsWith('@hua/tool-'))
  }

  const collectWaitedTokens = (files: readonly string[]): Set<string> => {
    const waited = new Set<string>()
    const injectPrefilter = /\binject\b/u
    for (const file of files) {
      if (!injectPrefilter.test(readText(file))) continue
      const sf = parseSource(file)
      for (const stmt of sf.statements) {
        if (ts.isVariableStatement(stmt)
          && ts.getModifiers(stmt)?.some(mod => mod.kind === ts.SyntaxKind.ExportKeyword) === true) {
          for (const decl of stmt.declarationList.declarations) {
            if (ts.isIdentifier(decl.name) && decl.name.text === 'inject' && decl.initializer !== undefined) {
              collectInjectInitializerTokens(decl.initializer, waited)
            }
          }
        }
        if (ts.isClassDeclaration(stmt)) {
          for (const member of stmt.members) {
            if (ts.isPropertyDeclaration(member)
              && ts.getModifiers(member)?.some(mod => mod.kind === ts.SyntaxKind.StaticKeyword) === true
              && ts.isIdentifier(member.name)
              && member.name.text === 'inject'
              && member.initializer !== undefined) {
              collectInjectInitializerTokens(member.initializer, waited)
            }
          }
        }
      }
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node)
          && ts.isPropertyAccessExpression(node.expression)
          && node.expression.name.text === 'inject'
          && !isSlotsReceiver(node.expression.expression)) {
          const firstArg = node.arguments[0]
          if (firstArg !== undefined && ts.isArrayLiteralExpression(firstArg)) {
            collectInjectInitializerTokens(firstArg, waited)
          }
        }
        ts.forEachChild(node, visit)
      }
      ts.forEachChild(sf, visit)
    }
    return waited
  }

  const problems: string[] = []
  const checkConsumer = (
    specifier: string,
    clientPlane: boolean,
    presetPlane: boolean,
  ): void => {
    if (!isTargetConsumer(specifier)) return
    const entry = resolveHuaSpecifier(specifier)
    if (entry === undefined) return
    const waited = collectWaitedTokens(collectReachableRuntimeFiles(entry, clientPlane))
    for (const token of [...waited].sort()) {
      if (clientPlane) {
        if (token.startsWith('remote.')) {
          if (declaredRemoteNamespaces.has(token) && !providedRemoteNamespaces.has(token)) {
            problems.push(`${patchRel}: ${specifier} waits on Hua Remote "${token}", which no mounted plugin provides`)
          }
        } else if (declaredClientServices.has(token) && !providedClientServices.has(token)) {
          problems.push(`${patchRel}: ${specifier} waits on Hua Client service "ctx.${token}", which no mounted plugin provides`)
        }
      } else if (declaredHostServices.has(token)) {
        const available = providedHostServices.has(token) || (presetPlane && providedPresetServices.has(token))
        if (!available) {
          problems.push(`${patchRel}: ${specifier} waits on Hua Host service "ctx.${token}", which no mounted plugin provides`)
        }
      }
    }
  }

  for (const specifier of [...mountedHostSpecifiers].sort()) checkConsumer(specifier, false, false)
  for (const specifier of [...mountedPresetSpecifiers].sort()) checkConsumer(specifier, false, true)
  for (const specifier of [...mountedClientSpecifiers].sort()) checkConsumer(specifier, true, false)

  return problems
}

function extractHuaServiceClass(
  stmt: ts.ClassDeclaration,
  file: string,
  isClient: boolean,
): HuaServiceClassInfo | undefined {
  if (stmt.name === undefined || stmt.heritageClauses === undefined) return undefined
  let baseKind: 'Service' | 'TypertRemoteService' | undefined
  for (const clause of stmt.heritageClauses) {
    if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue
    for (const typeNode of clause.types) {
      const baseName = rightmostIdentifier(typeNode.expression)
      if (baseName === 'Service' || baseName === 'TypertRemoteService') {
        baseKind = baseName
      }
    }
  }
  if (baseKind === undefined) return undefined

  for (const member of stmt.members) {
    if (!ts.isConstructorDeclaration(member) || member.body === undefined) continue
    for (const bodyStmt of member.body.statements) {
      if (!ts.isExpressionStatement(bodyStmt) || !ts.isCallExpression(bodyStmt.expression)) continue
      const call = bodyStmt.expression
      if (call.expression.kind !== ts.SyntaxKind.SuperKeyword) continue
      const secondArg = call.arguments[1]
      if (secondArg === undefined || !ts.isStringLiteral(secondArg)) continue
      const serviceKey = secondArg.text
      if (baseKind === 'Service') {
        return { className: stmt.name.text, file, isClient, serviceKey }
      }
      let remoteNamespace = serviceKey
      const thirdArg = call.arguments[2]
      if (thirdArg !== undefined && ts.isObjectLiteralExpression(thirdArg)) {
        for (const prop of thirdArg.properties) {
          if (ts.isPropertyAssignment(prop)
            && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))
            && prop.name.text === 'namespace'
            && ts.isStringLiteral(prop.initializer)) {
            remoteNamespace = prop.initializer.text
          }
        }
      }
      return { className: stmt.name.text, file, isClient, serviceKey, remoteNamespace }
    }
  }
  return undefined
}

function collectInjectInitializerTokens(expr: ts.Expression, out: Set<string>): void {
  if (ts.isArrayLiteralExpression(expr)) {
    for (const el of expr.elements) {
      if (ts.isStringLiteral(el)) out.add(el.text)
    }
  } else if (ts.isObjectLiteralExpression(expr)) {
    for (const prop of expr.properties) {
      if ((ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop))
        && (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name))) {
        out.add(prop.name.text)
      }
    }
  }
}

function isSlotsReceiver(expr: ts.Expression): boolean {
  if (ts.isIdentifier(expr)) return expr.text === 'slots'
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text === 'slots'
  return false
}

function rightmostIdentifier(expr: ts.Expression | undefined): string | undefined {
  if (expr === undefined) return undefined
  if (ts.isIdentifier(expr)) return expr.text
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text
  return undefined
}
