/**
 * Where an answer may offer to take the person. The server names a destination; the web app
 * decides how it opens. A page registers the destinations only it can open (the canvas
 * assistant), so the help assistant never imports the page.
 */
import type { WebMessages } from '../../../lib/i18n-messages'

type Route = '/account/ai-credentials' | '/account/agent' | '/account/billing' | '/account/membership' | '/account/settings'
  | '/projects' | '/script' | '/agents' | '/chat' | '/market' | '/community'

export const HELP_ROUTES: Record<string, Route> = {
  'account.ai_credentials': '/account/ai-credentials',
  'account.models': '/account/agent',
  'account.billing': '/account/billing',
  'account.membership': '/account/membership',
  'account.settings': '/account/settings',
  projects: '/projects',
  'script.workbench': '/script',
  agents: '/agents',
  chat: '/chat',
  market: '/market',
  community: '/community',
}

const actions = new Map<string, () => void>()

/** A page offers a destination while it is mounted; the returned function withdraws it. */
export const registerHelpDestination = (key: string, open: () => void): (() => void) => {
  actions.set(key, open)
  return () => { if (actions.get(key) === open) actions.delete(key) }
}
export const helpDestinationAction = (key: string): (() => void) | undefined => actions.get(key)

export const helpDestinationLabel = (m: WebMessages, key: string): string => {
  switch (key) {
    case 'account.ai_credentials': return m.help_go_ai_credentials()
    case 'account.models': return m.help_go_models()
    case 'account.billing': return m.help_go_billing()
    case 'account.membership': return m.help_go_membership()
    case 'account.settings': return m.help_go_settings()
    case 'projects': return m.help_go_projects()
    case 'script.workbench': return m.help_go_script()
    case 'agents': return m.help_go_agents()
    case 'chat': return m.help_go_chat()
    case 'market': return m.help_go_market()
    case 'community': return m.help_go_community()
    case 'canvas_assistant.open': return m.help_go_canvas_assistant()
    default: return key
  }
}

/** The page that resolves a refusal, for document search mode's recovery action. */
export const recoveryDestination = (code: string): string | undefined => {
  if (/MEMBERSHIP/.test(code)) return 'account.membership'
  if (/CREDIT|BALANCE|BILLING/.test(code)) return 'account.billing'
  if (/CREDENTIAL|PROVIDER_NOT_CONFIGURED|PLATFORM_AI|BYOK|API_KEY/.test(code)) return 'account.ai_credentials'
  if (/MODEL/.test(code)) return 'account.models'
  return undefined
}
