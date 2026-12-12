import { useQuery } from '@tanstack/react-query'

import { communityKeys, getAdminCommunity } from '../api/community.client'
import { validityStanding } from '../domain/validity'

/** For administrators: a shown code has run out or is about to, so the rail marks the page. */
export const useCommunityNeedsAttention = (admin: boolean): boolean => {
  const view = useQuery({ queryKey: communityKeys.admin(), queryFn: getAdminCommunity, enabled: admin, staleTime: 5 * 60_000 })
  const now = Date.now()
  return (view.data?.channels ?? []).some(channel => channel.enabled && channel.image
    && ['expired', 'expiring'].includes(validityStanding(channel.validity, channel.image.updatedAt, now).state))
}
