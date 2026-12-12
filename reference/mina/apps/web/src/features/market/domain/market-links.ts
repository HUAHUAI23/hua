import type { MarketKind } from '@mina/contracts/modules/market'

/** Where a held package is put to use: the method library, or the studio's prompt packages. */
export const marketUseLink = (kind: MarketKind) => kind === 'script'
  ? { to: '/script/methods' } as const
  : { to: '/account/agent', search: { tab: 'packages' } } as const
