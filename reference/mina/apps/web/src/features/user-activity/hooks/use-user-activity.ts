import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type { UserActivityQuery, UserActivityUserQuery, UserActivityVisitUsersQuery } from '@mina/contracts/modules/admin'
import { useAuth } from '../../auth/components/auth-provider'
import { getUserActivityOverview, listUserActivityUsers, listUserActivityVisitors } from '../api/user-activity.client'
import { userActivityKeys } from '../api/user-activity-keys'
import { adminAccessOf } from '../../admin/domain/admin-access'

export function useUserActivityOverview(query: UserActivityQuery, enabled = true) {
  const { user } = useAuth()
  return useQuery({ queryKey: userActivityKeys.overview(query), queryFn: () => getUserActivityOverview(query),
    enabled: enabled && adminAccessOf(user?.role).operate, staleTime: 30_000, refetchOnWindowFocus: false })
}

export function useUserActivityUsers(query: Omit<UserActivityUserQuery, 'cursor'>, enabled = true) {
  const { user } = useAuth()
  return useInfiniteQuery({ queryKey: userActivityKeys.users(query),
    queryFn: ({ pageParam }) => listUserActivityUsers({ ...query, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: undefined as string | undefined, getNextPageParam: page => page.nextCursor,
    enabled: enabled && adminAccessOf(user?.role).operate, staleTime: 30_000, refetchOnWindowFocus: false,
  })
}

export function useUserActivityVisitors(query: Omit<UserActivityVisitUsersQuery, 'cursor'>, enabled = true) {
  const { user } = useAuth()
  return useInfiniteQuery({ queryKey: userActivityKeys.visitors(query),
    queryFn: ({ pageParam }) => listUserActivityVisitors({ ...query, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: undefined as string | undefined, getNextPageParam: page => page.nextCursor,
    enabled: enabled && adminAccessOf(user?.role).operate, staleTime: 30_000, refetchOnWindowFocus: false,
  })
}
