import { useEffect, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type { GrowthAnalyticsQuery, GrowthMemberQuery, AdminMembershipOrderListQuery } from '@mina/contracts/modules/growth'
import { useAuth } from '../../auth/components/auth-provider'
import { getGrowthOverview, listGrowthMembers, listAdminMembershipOrders } from '../api/growth.client'
import { growthKeys } from '../api/growth-keys'
import { adminAccessOf } from '../../admin/domain/admin-access'

export const useGrowthOverview = (query: GrowthAnalyticsQuery, enabled = true) => {
  const { user } = useAuth()
  return useQuery({ queryKey: [...growthKeys.analytics(), query], queryFn: () => getGrowthOverview(query), enabled: enabled && adminAccessOf(user?.role).operate, staleTime: 30_000 })
}
export const useGrowthMembers = (query: GrowthMemberQuery) => {
  const { user } = useAuth()
  return useInfiniteQuery({ queryKey: [...growthKeys.members(), query],
    queryFn: ({ pageParam }) => listGrowthMembers({ ...query, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: undefined as string | undefined, getNextPageParam: page => page.nextCursor,
    enabled: adminAccessOf(user?.role).operate, placeholderData: previous => previous,
  })
}
export const useGrowthOrders = (query: AdminMembershipOrderListQuery) => {
  const { user } = useAuth()
  return useInfiniteQuery({ queryKey: [...growthKeys.adminOrders(), query],
    queryFn: ({ pageParam }) => listAdminMembershipOrders({ ...query, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: undefined as string | undefined, getNextPageParam: page => page.nextCursor,
    enabled: adminAccessOf(user?.role).operate, placeholderData: previous => previous,
  })
}
export function useSettledFilter(value: string, ms = 300) {
  const [settled, setSettled] = useState(value)
  useEffect(() => { const timer = setTimeout(() => setSettled(value), ms); return () => clearTimeout(timer) }, [value, ms])
  return settled
}
