/** Changes to the baseline settings window: a distinct icon per Hua page, and no document button outside the desktop app. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import {
  IconDataOutlineMedium, IconPluginPinwheelOutlineMedium, IconGaugeOutlineMedium, IconLayersOutlineMedium,
} from '@deepseek-ai/dsh-client-ui-primitives/client'

import { Button } from '@hua/ui-kit/client'
import type { ModelsSettingsLocaleKey } from './locales.ts'
import styles from './settings-models.module.css'

function RemoteAvailability({ t, openAssistant, openGeneration }: {
  t: (key: ModelsSettingsLocaleKey) => string
  openAssistant: () => void
  openGeneration: () => void
}) {
  return <section className={styles.root}>
    <h1 className={styles.title}>{t('remoteTitle')}</h1>
    <p className={styles.listIntro}>{t('remoteUnavailable')}</p>
    <div className={styles.headerActions}>
      <Button onClick={openAssistant}>{t('setupAssistant')}</Button>
      <Button onClick={openGeneration}>{t('setupGeneration')}</Button>
    </div>
  </section>
}

function AssistantIcon() { return <IconDataOutlineMedium size={16} /> }
function ModelsIcon() { return <IconLayersOutlineMedium size={16} /> }
function UsageIcon() { return <IconGaugeOutlineMedium size={16} /> }
function ExtensionsIcon() { return <IconPluginPinwheelOutlineMedium size={16} /> }
function NoDocumentAction() { return null }

/** Navigation icon per settings section ID. */
const SECTION_ICONS = {
  'hua-models': AssistantIcon,
  'hua-generation-models': ModelsIcon,
  'hua-usage': UsageIcon,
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
  const t = ctx.locale.bind('settings.huaModels')
  // A profile with the pairing plugin serves its interactive page at the default priority.
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: 'remote-connection', order: 25, priority: 1,
    label: () => t('remoteTitle'),
    inject: () => ({
      t,
      openAssistant: () => { ctx.emit('settings/open-section', 'hua-models') },
      openGeneration: () => { ctx.emit('settings/open-section', 'hua-generation-models') },
    }),
  }, RemoteAvailability))
  // Only the desktop app can open a local file; its preload exposes this global.
  if ('dshDesktop' in globalThis) return
  ctx.slots.inject('settings.action', () => ctx.slots.register({
    name: 'settings.action', id: 'open-document', order: 0, priority: -1,
  }, NoDocumentAction))
}
