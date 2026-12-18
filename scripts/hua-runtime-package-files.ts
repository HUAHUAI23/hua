import { matchesGlob } from 'node:path'

type PackageManifest = {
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
  return [...targets].filter((target) => {
    const included = files.some(pattern => !pattern.startsWith('!') && filePatternIncludes(pattern, target))
    const excluded = files.some(pattern => pattern.startsWith('!') && matchesGlob(target, pattern.slice(1).replace(/^\.\//u, '')))
    return !included || excluded
  }).sort()
}
