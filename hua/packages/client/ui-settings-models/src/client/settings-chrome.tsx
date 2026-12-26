/** Changes to the baseline settings window: a distinct icon per Hua page, and no document button outside the desktop app. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  IconPluginPinwheelOutlineMedium, IconGaugeOutlineMedium, IconLayersOutlineMedium, IconListPenOutlineMedium,
} from '@deepseek-ai/dsh-client-ui-primitives/client'

function ModelsIcon() { return <IconLayersOutlineMedium size={16} /> }
function UsageIcon() { return <IconGaugeOutlineMedium size={16} /> }
function PromptsIcon() { return <IconListPenOutlineMedium size={16} /> }
function ExtensionsIcon() { return <IconPluginPinwheelOutlineMedium size={16} /> }
function NoDocumentAction() { return null }

/** Navigation icon per settings section ID. */
const SECTION_ICONS = {
  'hua-models': ModelsIcon,
  'hua-usage': UsageIcon,
  'hua-prompts': PromptsIcon,
  'hua-extensions': ExtensionsIcon,
} as const

/**
 * Register the section icons and, in a browser, shadow the baseline "open configuration file" action.
 * @param ctx - Client Cordis context.
 */
export function registerSettingsChrome(ctx: Context): void {
  for (const [id, Icon] of Object.entries(SECTION_ICONS)) {
    ctx.slots.inject('settings.section.icon', () => ctx.slots.register({ name: 'settings.section.icon', id }, Icon))
  }
  // Only the desktop app can open a local file; its preload exposes this global.
  if ('dshDesktop' in globalThis) return
  ctx.slots.inject('settings.action', () => ctx.slots.register({
    name: 'settings.action', id: 'open-document', order: 0, priority: -1,
  }, NoDocumentAction))
}
