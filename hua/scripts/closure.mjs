import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as yaml from 'js-yaml'

const repositoryRoot = resolve(import.meta.dirname, '../..')
const outputPath = resolve(import.meta.dirname, 'closure.json')
const runtimeSections = ['dependencies', 'optionalDependencies', 'peerDependencies']
const fullSections = [...runtimeSections, 'devDependencies']
const workspace = yaml.load(readFileSync(resolve(repositoryRoot, 'pnpm-workspace.yaml'), 'utf8'))

if (!workspace || typeof workspace !== 'object' || !Array.isArray(workspace.packages)) {
  throw new Error('pnpm-workspace.yaml must declare workspace package patterns')
}

const packages = new Map()
for (const pattern of workspace.packages) {
  for (const manifestPath of globSync(`${pattern}/package.json`, { cwd: repositoryRoot }).sort()) {
    const path = manifestPath.slice(0, -'/package.json'.length)
    const manifest = JSON.parse(readFileSync(resolve(repositoryRoot, manifestPath), 'utf8'))
    if (typeof manifest.name === 'string') packages.set(manifest.name, { path, manifest })
  }
}

const roots = new Map()
function addRoot(name, reason, sections = fullSections) {
  if (!packages.has(name)) return
  const existing = roots.get(name)
  if (existing) {
    existing.sections = [...new Set([...existing.sections, ...sections])]
    existing.reason = [...new Set([...existing.reason.split('; '), reason])].join('; ')
    return
  }
  roots.set(name, { name, sections: [...sections], reason })
}

addRoot('@deepseek-ai/dsh', 'Desktop runtime root', runtimeSections)
addRoot('@deepseek-ai/dsh-desktop-host', 'Desktop Host runtime root', runtimeSections)

for (const entry of packages.values()) {
  if (entry.path === 'apps/desktop' || entry.path === 'apps/desktop-host' || entry.path === 'apps/cli') {
    addRoot(entry.manifest.name, `${entry.path} dependencies and devDependencies`)
  }
  if (entry.path === 'apps/desktop-publisher') addRoot(entry.manifest.name, 'M0 explicitly retained desktop publisher')
  if (entry.path.startsWith('hua/')) addRoot(entry.manifest.name, `${entry.path} is a Hua workspace package`)
  if (/^packages\/test-support\/[^/]+$/.test(entry.path)) addRoot(entry.manifest.name, `${entry.path} is used by retained tests`)
  if (/^packages\/bundle\/[^/]+$/.test(entry.path)) addRoot(entry.manifest.name, `${entry.path} is a shipped profile bundle`)
}

const officialBundleSource = readFileSync(resolve(repositoryRoot, 'packages/util/official-bundles/src/bundles.ts'), 'utf8')
for (const match of officialBundleSource.matchAll(/'(@deepseek-ai\/dsh-[^']+)'/g)) {
  addRoot(match[1], 'Named by an official bundle or installation catalog')
}

const sourceGlobs = ['scripts/**/*.{ts,mjs,js,cjs}', 'snapshots/**/*.{ts,mjs,js,cjs}']
const importedNames = new Set()
const packageImport = /(?:from\s*|import\s*\(|import\s*|require\s*\()\s*['"](@(?:deepseek-ai|hua)\/[A-Za-z0-9._-]+)/g
for (const pattern of sourceGlobs) {
  for (const file of globSync(pattern, { cwd: repositoryRoot })) {
    const source = readFileSync(resolve(repositoryRoot, file), 'utf8')
    for (const match of source.matchAll(packageImport)) {
      if (packages.has(match[1])) importedNames.add(match[1])
    }
  }
}
for (const name of [...importedNames].sort()) addRoot(name, 'Imported by scripts or snapshot sources')

const expanded = new Map()
const reachable = new Set()
const reachabilityParents = new Map()
const queue = []
function visit(name, sections, parent = undefined) {
  const entry = packages.get(name)
  if (!entry) return
  if (!reachabilityParents.has(name)) reachabilityParents.set(name, parent)
  const previous = expanded.get(name) ?? new Set()
  const additions = sections.filter(section => !previous.has(section))
  if (additions.length === 0) return
  for (const section of additions) previous.add(section)
  expanded.set(name, previous)
  reachable.add(name)
  queue.push({ name, sections: additions })
}
for (const root of roots.values()) visit(root.name, root.sections)
for (let index = 0; index < queue.length; index += 1) {
  const { name, sections } = queue[index]
  const manifest = packages.get(name).manifest
  for (const section of sections) {
    for (const dependency of Object.keys(manifest[section] ?? {}).sort()) visit(dependency, runtimeSections, name)
  }
}

const workspacePackages = [...packages.entries()]
  .map(([name, entry]) => ({ name, path: entry.path }))
  .sort((left, right) => left.path.localeCompare(right.path))
const reachablePackages = workspacePackages.filter(({ name }) => reachable.has(name))
const removablePackages = workspacePackages
  .filter(({ name, path }) => path.startsWith('packages/') && !reachable.has(name))
  .map(({ name, path }) => ({ name, path, reason: reasonForRemoval(path) }))
const suspiciousRetainedPackages = reachablePackages
  .filter(({ path }) => path.startsWith('packages/experimental/') || path.startsWith('packages/test-support/'))
  .map((entry) => ({ ...entry, reason: reachabilityReason(entry.name) }))
const inventory = {
  schemaVersion: 2,
  roots: [...roots.values()].sort((left, right) => left.name.localeCompare(right.name)),
  workspacePackageCount: workspacePackages.length,
  reachablePackageCount: reachablePackages.length,
  removablePackageCount: removablePackages.length,
  retainedSuspiciousPackageCount: suspiciousRetainedPackages.length,
  reachablePackages,
  removablePackages,
  suspiciousRetainedPackages,
  separatelyReviewedDirectories: [
    { path: 'python', action: 'remove', reason: 'M0 plan excludes the Python runtime from the Hua desktop fork' },
    { path: 'website', action: 'remove', reason: 'M0 delivery target is the desktop application' },
    { path: 'apps/plugin-market-generator', action: 'remove', reason: 'M0 plan excludes the plugin market generator' },
    { path: 'apps/desktop-publisher', action: 'retain', reason: 'M0 explicitly retains the publisher for later reassessment' },
  ],
}
writeFileSync(outputPath, `${JSON.stringify(inventory, null, 2)}\n`)
console.log(`desktop closure: ${inventory.reachablePackageCount}/${inventory.workspacePackageCount} workspace packages, ${inventory.removablePackageCount} removable packages, ${inventory.retainedSuspiciousPackageCount} suspicious retained packages`)

function reasonForRemoval(path) {
  if (path.startsWith('packages/connector/')) return 'Optional external-service connector, not mounted by a retained desktop profile.'
  if (path.startsWith('packages/subagent/')) return 'Optional external-agent integration, not mounted by a retained desktop profile.'
  return `Not reachable from the retained desktop, Hua, profile, test or script roots (${path.split('/')[1]} package group).`
}

function reachabilityReason(name) {
  const chain = []
  let current = name
  while (current) {
    chain.push(current)
    current = reachabilityParents.get(current)
  }
  return `Kept through workspace dependency chain: ${chain.reverse().join(' → ')}`
}
