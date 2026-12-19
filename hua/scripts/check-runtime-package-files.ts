import { selectHuaRuntimePackages } from '../../apps/desktop/scripts/pack-hua-runtime.ts'
import { missingRuntimeFiles } from '../../scripts/hua-runtime-package-files.ts'

/**
 * Verify that every Hua runtime entry point is covered by its package files list.
 * @param root - Repository root directory.
 */
export function verifyRuntimePackageFiles(root: string): void {
  const failures: string[] = []
  for (const member of selectHuaRuntimePackages(root)) {
    const manifest = member.manifest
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
