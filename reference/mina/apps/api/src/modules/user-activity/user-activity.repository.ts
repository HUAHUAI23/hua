import type { UserActivityOverview, UserActivityUserQuery, UserActivityUsersResponse, UserActivityVisitUsersQuery, UserActivityVisitUsersResponse } from '@mina/contracts/modules/admin'

export interface UserActivityWindow { from: string; to: string; asOf: string }

export interface UserActivityRepository {
  overview(window: UserActivityWindow): Promise<UserActivityOverview>
  users(query: UserActivityUserQuery, asOf: string): Promise<UserActivityUsersResponse>
  recordVisit(userId: string): Promise<void>
  visitUsers(query: UserActivityVisitUsersQuery): Promise<UserActivityVisitUsersResponse>
}
