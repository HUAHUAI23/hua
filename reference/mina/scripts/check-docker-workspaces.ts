import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

interface RootManifest {
  packageManager?: string
  workspaces?: { packages?: string[] } | string[]
}

const rootDir = process.cwd()

const read = (filePath: string): string => readFileSync(filePath, 'utf8')

const workspacePatternsOf = (manifest: RootManifest): string[] => {
  const workspaces = manifest.workspaces
  if (Array.isArray(workspaces)) return workspaces
  return workspaces?.packages ?? []
}

const expandPattern = (pattern: string): string[] => {
  if (!pattern.endsWith('/*')) return existsSync(join(rootDir, pattern, 'package.json')) ? [pattern] : []

  const dir = pattern.slice(0, -2)
  const absolute = join(rootDir, dir)
  if (!existsSync(absolute)) return []

  return readdirSync(absolute, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(absolute, entry.name, 'package.json')))
    .map((entry) => `${dir}/${entry.name}`)
}

const rootManifest = JSON.parse(read(join(rootDir, 'package.json'))) as RootManifest
const workspaceDirs = workspacePatternsOf(rootManifest).flatMap(expandPattern).sort()

const dockerfile = read(join(rootDir, 'Dockerfile'))
const bunVersion = rootManifest.packageManager?.match(/^bun@([\d.]+)$/)?.[1]
const dockerBunVersion = dockerfile.match(/^ARG BUN_VERSION=(\S+)$/m)?.[1]
if (!bunVersion || dockerBunVersion !== bunVersion) {
  throw new Error(`Dockerfile Bun ${dockerBunVersion} must match packageManager ${rootManifest.packageManager}.`)
}
const installStageCount = dockerfile.split('\n').filter((line) => /^RUN\s+bun install\b/.test(line)).length

const missing: string[] = []
for (const dir of workspaceDirs) {
  const manifestPath = `${dir}/package.json`
  const copied = dockerfile.split('\n').filter((line) => line.startsWith(`COPY ${manifestPath} `)).length
  if (copied < installStageCount) {
    missing.push(manifestPath)
  }
}

if (missing.length > 0) {
  console.error('Dockerfile workspace check failed:')
  console.error(
    `Each of the ${installStageCount} \`bun install\` stages needs every workspace manifest, or \`--frozen-lockfile\` fails to resolve the workspace.`,
  )
  for (const manifestPath of missing) {
    console.error(`- missing \`COPY ${manifestPath} ${manifestPath}\``)
  }
  process.exit(1)
}

console.log(`Dockerfile workspace check passed (${workspaceDirs.length} workspaces, ${installStageCount} install stages).`)
