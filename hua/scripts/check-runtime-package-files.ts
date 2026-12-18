import { selectHuaRuntimePackages } from '../../apps/desktop/scripts/pack-hua-runtime.ts'
import { matchesGlob } from 'node:path'

type PackageManifest = {
  name?: unknown
  main?: unknown
  exports?: unknown
  files?: unknown
}

function runtimeTargets(value: unknown, targets = new Set<string>()): Set<string> {
  if (typeof value === 'string' && value.startsWith('./lib/')) {
    targets.add(value.slice(2))
  } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const nested of Object.values(value)) runtimeTargets(nested, targets)
  }
  return targets
}

function filePatternIncludes(pattern: string, target: string): boolean {
  const normalized = pattern.replace(/^\.\//u, '')
  if (normalized.startsWith('!')) return false
  return target === normalized
    || target.startsWith(normalized.endsWith('/') ? normalized : normalized + '/')
    || matchesGlob(target, normalized)
}

/**
 * Find runtime entry files that are not included by the package's files list.
 * @param manifest - Package manifest object.
 * @returns Missing runtime entry paths.
 */
export function missingRuntimeFiles(manifest: PackageManifest): string[] {
  const targets = runtimeTargets(manifest.exports)
  if (typeof manifest.main === 'string' && manifest.main.startsWith('./lib/')) {
    targets.add(manifest.main.slice(2))
  }
  if (targets.size === 0) return []
  if (!Array.isArray(manifest.files) || !manifest.files.every(value => typeof value === 'string')) {
    return [...targets].sort()
  }
  const files = manifest.files as string[]
  return [...targets].filter(target => {
    const included = files.some(pattern => !pattern.startsWith('!') && filePatternIncludes(pattern, target))
    const excluded = files.some(pattern => pattern.startsWith('!') && matchesGlob(target, pattern.slice(1).replace(/^\.\//u, '')))
    return !included || excluded
  }).sort()
}

/**
 * Verify that every Hua runtime entry point is covered by its package files list.
 * @param root - Repository root directory.
 */
export function verifyRuntimePackageFiles(root: string): void {
  const failures: string[] = []
  for (const member of selectHuaRuntimePackages(root)) {
    const manifest = member.manifest as PackageManifest
    const missing = missingRuntimeFiles(manifest)
    if (missing.length > 0) {
      failures.push(`${member.name}: files omits ${missing.join(', ')}`)
    }
  }
  if (failures.length > 0) {
    throw new Error(`Hua runtime package files check failed\n${failures.map(item => `- ${item}`).join('\n')}`)
  }
  console.log('Hua runtime package files check passed')
}

if (import.meta.main) verifyRuntimePackageFiles(new URL('../..', import.meta.url).pathname)
