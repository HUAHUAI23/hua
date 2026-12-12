import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

interface BoundaryViolation {
  file: string
  message: string
}

const rootDir = process.cwd()

const sourceExtensions = new Set(['.ts', '.tsx'])

const extensionOf = (filePath: string): string => {
  const index = filePath.lastIndexOf('.')
  return index === -1 ? '' : filePath.slice(index)
}

const listSourceFiles = (dir: string): string[] => {
  const entries = readdirSync(dir)
  const files: string[] = []

  for (const entry of entries) {
    const path = join(dir, entry)
    const stat = statSync(path)
    if (stat.isDirectory()) {
      files.push(...listSourceFiles(path))
      continue
    }
    if (sourceExtensions.has(extensionOf(path))) {
      files.push(path)
    }
  }

  return files
}

const read = (filePath: string): string => readFileSync(filePath, 'utf8')

const toRelative = (filePath: string): string => relative(rootDir, filePath)

const hasImportFrom = (source: string, specifier: string): boolean =>
  source.includes(`from '${specifier}'`) || source.includes(`from "${specifier}"`)

const hasImportMatching = (source: string, pattern: RegExp): boolean => pattern.test(source)

const violations: BoundaryViolation[] = []

const addViolation = (file: string, message: string): void => {
  violations.push({ file: toRelative(file), message })
}

const apiFiles = listSourceFiles(join(rootDir, 'apps/api/src'))
for (const file of apiFiles) {
  const source = read(file)
  const relativeFile = toRelative(file)

  if (hasImportFrom(source, '@mina/contracts')) {
    addViolation(file, 'API code must import contracts through module subpath exports.')
  }

  if (
    relativeFile.includes('/modules/agent/chains/') &&
    hasImportMatching(source, /\bbuildAsset(?:Manifest|Index|Catalog)\b/)
  ) {
    addViolation(file, 'Agent chains must build asset context through selectAssetContext, not by rendering a manifest directly.')
  }

  if (
    relativeFile.includes('/modules/') &&
    (relativeFile.endsWith('.service.ts') ||
      relativeFile.endsWith('/domain.ts') ||
      relativeFile.endsWith('/pricing.ts') ||
      relativeFile.endsWith('/resources.ts') ||
      relativeFile.endsWith('/retry.ts') ||
      relativeFile.endsWith('/task-config.ts') ||
      relativeFile.endsWith('/media-selection.ts') ||
      relativeFile.endsWith('/run-state.ts')) &&
    hasImportMatching(source, /from ['"]hono(?:\/[^'"]*)?['"]/)
  ) {
    addViolation(file, 'Module services, domain files, and pure utilities must not import Hono.')
  }

  if (
    (relativeFile.endsWith('/domain.ts') ||
      relativeFile.endsWith('/pricing.ts') ||
      relativeFile.endsWith('/resources.ts') ||
      relativeFile.endsWith('/retry.ts') ||
      relativeFile.endsWith('/task-config.ts') ||
      relativeFile.endsWith('/media-selection.ts') ||
      relativeFile.endsWith('/run-state.ts')) &&
    hasImportMatching(source, /from ['"].*(?:\/config\/env|\/db\/|\/providers\/|drizzle-orm|postgres|@aws-sdk)/)
  ) {
    addViolation(file, 'Domain and pure utility files must not import env, db, provider, or vendor infrastructure.')
  }
}

/**
 * Media tasks are layered: a model spec says what a model is, an API format's callers say how to
 * send it, and routing picks the connection. Specs never know a wire format, formats never know each
 * other or the router, so a relay format can be added or changed without touching a model.
 */
const tasksRoot = 'apps/api/src/modules/tasks/'
/** Vendor formats stand alone; a relay's format may build on the vendor format it copies. */
const vendorFormats = new Set(['volcengine-ark', 'google-genai', 'openai-images', 'dev'])
const importSpecifiers = (source: string): string[] => [...source.matchAll(/from ['"]([^'"]+)['"]/g)].map((match) => match[1]!)
for (const file of apiFiles) {
  const relativeFile = toRelative(file)
  if (!relativeFile.startsWith(tasksRoot) || relativeFile.endsWith('.test.ts')) continue
  const area = relativeFile.slice(tasksRoot.length).split('/')
  const resolved = importSpecifiers(read(file))
    .filter((specifier) => specifier.startsWith('.'))
    .map((specifier) => toRelative(join(file, '..', specifier)))
    .filter((target) => target.startsWith(tasksRoot))
    .map((target) => target.slice(tasksRoot.length).split('/'))
  if (area[0] === 'models' && resolved.some((target) => target[0] === 'api-formats' || target[0] === 'routing')) {
    addViolation(file, 'Model specs describe a model only; they must not import API formats or routing.')
  }
  if (area[0] === 'api-formats') {
    const ownFormat = area.length > 2 ? area[1] : undefined
    if (resolved.some((target) => target[0] === 'routing')) {
      addViolation(file, 'API format callers must not import routing; the router calls them.')
    }
    const foreign = resolved.filter((target) => target[0] === 'api-formats' && target.length > 2 && target[1] !== ownFormat)
    if (ownFormat && vendorFormats.has(ownFormat) && foreign.length) {
      addViolation(file, `The ${ownFormat} vendor format must not import another format; share code through api-formats/ itself.`)
    }
    if (ownFormat && !vendorFormats.has(ownFormat) && foreign.some((target) => !vendorFormats.has(target[1]!))) {
      addViolation(file, `The ${ownFormat} relay format may build on a vendor format, never on another relay's.`)
    }
  }
}

/**
 * 真人素材备案 is layered the same way: each upstream's driver talks only to its upstream, and the
 * engine, services and task port reach drivers through the registry alone, so adding an upstream's
 * driver never touches them. The task module itself only knows its port.
 */
const reviewRoot = 'apps/api/src/modules/media-review/'
for (const file of apiFiles) {
  const relativeFile = toRelative(file)
  if (relativeFile.endsWith('.test.ts')) continue
  const resolved = importSpecifiers(read(file))
    .filter((specifier) => specifier.startsWith('.'))
    .map((specifier) => toRelative(join(file, '..', specifier)))
  if (relativeFile.startsWith(tasksRoot) && resolved.some((target) => target.startsWith(reviewRoot))) {
    addViolation(file, 'The task module reaches media review only through task-media-review.port.ts.')
  }
  if (!relativeFile.startsWith(reviewRoot)) continue
  const area = relativeFile.slice(reviewRoot.length).split('/')
  // A driver lives in its own folder; files directly under drivers/ are what drivers share.
  const drivers = resolved.filter((target) => target.startsWith(`${reviewRoot}drivers/`))
    .map((target) => target.slice(reviewRoot.length).split('/'))
    .filter((segments) => segments.length > 2)
    .map((segments) => segments[1])
  if (area[0] === 'drivers') {
    if (drivers.some((driver) => driver !== area[1])) addViolation(file, `The ${area[1]} review driver must not import another driver.`)
    if (resolved.some((target) => target.startsWith(tasksRoot))) addViolation(file, 'Review drivers talk to their upstream only; they must not import the task module.')
  } else if (drivers.length) {
    addViolation(file, 'Media review code reaches drivers through the registry; only app wiring constructs them.')
  }
}

/**
 * Agents are layered (docs/design/agent-plaza/08 §2): the kernel is mechanism only, a capability
 * pack reaches the platform through ports of its own, an agent selects packs, and no platform
 * module knows any of the three. Only app composition sees both sides.
 */
const modulesRoot = 'apps/api/src/modules/'
const agentLayers = new Set(['agent-kernel', 'agent-capabilities', 'agent-apps'])
for (const file of apiFiles) {
  const relativeFile = toRelative(file)
  if (!relativeFile.startsWith(modulesRoot) || relativeFile.endsWith('.test.ts')) continue
  const area = relativeFile.slice(modulesRoot.length).split('/')
  const targets = importSpecifiers(read(file))
    .filter((specifier) => specifier.startsWith('.'))
    .map((specifier) => toRelative(join(file, '..', specifier)))
    .filter((target) => target.startsWith(modulesRoot))
    .map((target) => target.slice(modulesRoot.length).split('/'))
  const layer = area[0]!
  if (!agentLayers.has(layer)) {
    if (targets.some((target) => agentLayers.has(target[0]!))) addViolation(file, 'Platform modules must not import the agent kernel, capability packs or agents.')
    continue
  }
  const publicKernel = (target: string[]): boolean => target[0] === 'agent-kernel' && target[1] === 'public'
  for (const target of targets) {
    if (layer === 'agent-kernel') {
      // Authentication and the operation guard are infrastructure the routes share with every module.
      const routeInfrastructure = area[1] === 'kernel.routes.ts' && (target[0] === 'accounts' || target[0] === 'security')
      if (target[0] !== 'agent-kernel' && !routeInfrastructure) addViolation(file, `The agent kernel must not import the ${target[0]} module; it reaches the platform through its ports.`)
    } else if (layer === 'agent-capabilities') {
      const samePack = target[0] === 'agent-capabilities' && (area.length === 2 || target.length === 2 || target[1] === area[1])
      if (!publicKernel(target) && !samePack) addViolation(file, `A capability pack may import the kernel's public contract and its own files only, not ${target.slice(0, 2).join('/')}.`)
    } else {
      const ownAgent = target[0] === 'agent-apps' && (area.length === 2 || target.length === 2 || target[1] === area[1])
      const packIndex = target[0] === 'agent-capabilities' && target.length === 2
      if (!publicKernel(target) && !ownAgent && !packIndex) addViolation(file, `An agent may import the kernel's public contract, the pack registry and its own files only, not ${target.slice(0, 2).join('/')}.`)
    }
  }
}

const webSrc = join(rootDir, 'apps/web/src')
for (const file of listSourceFiles(webSrc)) {
  const source = read(file)
  if (hasImportMatching(source, /from ['"](?:\.\.\/)*\.\.\/api\/src\//) || source.includes('apps/api/src/')) {
    addViolation(file, 'Web code must not import API implementation internals.')
  }
}

if (violations.length > 0) {
  console.error('API boundary check failed:')
  for (const violation of violations) {
    console.error(`- ${violation.file}: ${violation.message}`)
  }
  process.exit(1)
}

console.log('API boundary check passed.')
