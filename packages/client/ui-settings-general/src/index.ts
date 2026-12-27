/** Settings layout and welcome acknowledgement. */
import type {} from '@deepseek-ai/dsh-settings'

import type { Volatile, Context } from '@deepseek-ai/cordis'

import type { SettingsPageSections } from './types.ts'
import z from '@deepseek-ai/schemastery'

/** Runtime preferences projected to the browser. */
export interface Config {
  /** Initial page layout. Profiles without a layout retain the settings dialog. */
  pageSections: Volatile<SettingsPageSections>
  /** Last acknowledged welcome notice version. */
  welcomeNoticeVersion: Volatile<string | undefined>
}

/** Profiles without section ids use the standard dialog. */
export const Config = z.object({
  pageSections: z.object({
    basic: z.array(z.string()),
    models: z.array(z.string()),
    extensions: z.array(z.string()),
  }).volatile(),
  welcomeNoticeVersion: z.string().volatile(),
})

/** The browser consumes the configuration form projection.
 * @param ctx Plugin context used for optional settings presentation.
 */
export function apply(ctx: Context): void {
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
}
