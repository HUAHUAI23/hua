import { HelpAreaSchema, type HelpArea, type HelpLocale } from '@mina/contracts/modules/product-help'

import type { WebMessages } from '../../../../lib/i18n-messages'

export const HELP_LOCALES: readonly HelpLocale[] = ['zh-Hans', 'en']
export const HELP_AREAS: readonly HelpArea[] = HelpAreaSchema.options

export const localeLabel = (m: WebMessages, locale: HelpLocale) => locale === 'en' ? m.help_admin_locale_en() : m.help_admin_locale_zh()

export const areaLabel = (m: WebMessages, area: HelpArea): string => ({
  general: m.help_area_general(), home: m.help_area_home(), projects: m.help_area_projects(), canvas: m.help_area_canvas(),
  'studio.script': m.help_area_studio_script(), 'studio.production': m.help_area_studio_production(), 'script.workbench': m.help_area_script_workbench(),
  agents: m.help_area_agents(), chat: m.help_area_chat(), market: m.help_area_market(), assets: m.help_area_assets(),
  'account.ai_credentials': m.help_area_ai_credentials(), 'account.models': m.help_area_models(), 'account.billing': m.help_area_billing(),
  'account.membership': m.help_area_membership(), 'account.settings': m.help_area_settings(), community: m.help_area_community(), admin: m.help_area_admin(),
} satisfies Record<HelpArea, string>)[area]
