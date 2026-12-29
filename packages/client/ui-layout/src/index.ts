/** Host loader entry for the browser-only layout plugin. */

import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

/** Initial navigation geometry projected to the browser. */
export interface Config {
  /** Start with the narrow navigation column and hide it completely when collapsed. */
  compactSidebar: Volatile<boolean>
}

/** Sidebar preset for this profile. */
export const Config = z.object({ compactSidebar: z.boolean().default(false).volatile() })

/** Provides no host-side behavior. */
export function apply(): void {}
