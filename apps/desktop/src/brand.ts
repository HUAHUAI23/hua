import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

/** Product identity consumed by the shell and packaging configuration. */
export interface DesktopBrand {
  readonly productName: string
  readonly appId: string
  readonly protocol: string
  readonly dataDirectory: string
  readonly dataEnvironmentVariable: string
  readonly profile: string
  readonly artifactName: string
  readonly byokOnly: boolean
  readonly updatesEnabled: boolean
  readonly updatePolicyPath: string
  readonly assets: Readonly<Record<'icon' | 'iconSvg' | 'mark' | 'markDark' | 'mono' | 'menu' | 'menuRetina' | 'tray', string>>
  readonly licenseNotice: string
}

const packagedResourcesPath = (process as NodeJS.Process & { readonly resourcesPath?: string }).resourcesPath
const packagedPath = packagedResourcesPath && join(packagedResourcesPath, 'brand.json')
const path = packagedPath && existsSync(packagedPath)
  ? packagedPath
  : resolve(import.meta.dirname, '../../../hua/brand/brand.json')

const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
if (typeof parsed !== 'object' || parsed === null) throw new Error('desktop: invalid brand configuration')

/** Product identity loaded from the bundled or workspace brand configuration. */
export const brand = parsed as DesktopBrand
