/** Which part of Mina a page belongs to: a fact the help assistant receives, never a filter. */
import type { HelpArea } from '@mina/contracts/modules/product-help'

const ACCOUNT_AREAS: Record<string, HelpArea> = {
  'ai-credentials': 'account.ai_credentials',
  'platform-ai': 'account.ai_credentials',
  agent: 'account.models',
  billing: 'account.billing',
  orders: 'account.billing',
  vouchers: 'account.billing',
  storage: 'account.billing',
  membership: 'account.membership',
  invites: 'account.membership',
}

export const helpAreaOf = (pathname: string): HelpArea => {
  const [first = '', second = ''] = pathname.replace(/^\/+/, '').split('/')
  switch (first) {
    case '': return 'home'
    case 'projects': return 'projects'
    case 'canvas': return 'canvas'
    case 'studio': case 'studio_': return pathname.split('/').length > 3 ? 'studio.production' : 'studio.script'
    case 'script': case 'script_': return 'script.workbench'
    case 'agents': return 'agents'
    case 'chat': case 'chat_': return 'chat'
    case 'market': return 'market'
    case 'assets': return 'assets'
    case 'community': return 'community'
    case 'admin': return 'admin'
    case 'account': return ACCOUNT_AREAS[second] ?? 'account.settings'
    default: return 'general'
  }
}
