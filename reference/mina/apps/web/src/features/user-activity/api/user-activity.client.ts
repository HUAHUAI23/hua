import {
  UserActivityOverviewResponseSchema,
  UserActivityUsersResponseSchema,
  UserActivityVisitUsersResponseSchema,
  UserActivityVisitReportResponseSchema,
  type UserActivityQuery,
  type UserActivityUserQuery,
  type UserActivityVisitUsersQuery,
} from '@mina/contracts/modules/admin'
import { apiClient } from '../../../lib/api-client'
import { readJson } from '../../../lib/http'

const admin = apiClient.api.admin['user-activity']
const visits = apiClient.api['user-activity']

export const getUserActivityOverview = async (query: UserActivityQuery) =>
  (await readJson(await admin.overview.$get({ query }), UserActivityOverviewResponseSchema)).item

export const listUserActivityUsers = async (query: UserActivityUserQuery) =>
  readJson(await admin.users.$get({ query }), UserActivityUsersResponseSchema)

export const reportUserActivityVisit = async () =>
  readJson(await visits.visit.$post({}), UserActivityVisitReportResponseSchema)

export const listUserActivityVisitors = async (query: UserActivityVisitUsersQuery) =>
  readJson(await admin.visitors.$get({ query }), UserActivityVisitUsersResponseSchema)
