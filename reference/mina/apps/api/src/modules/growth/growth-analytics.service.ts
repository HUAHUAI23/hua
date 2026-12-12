import { GrowthAnalyticsQuerySchema, GrowthMemberQuerySchema, type GrowthAnalyticsQuery, type GrowthMemberQuery } from '@mina/contracts/modules/growth'
import type { AuthActor } from '../accounts/auth-context'
import { assertOperator } from '../accounts/authorization'
import type { GrowthAnalyticsRepository } from './growth-analytics.repository'

export class GrowthAnalyticsService {
  constructor(private readonly repository: GrowthAnalyticsRepository, private readonly now = () => new Date()) {}

  overview(actor: AuthActor, raw: GrowthAnalyticsQuery) {
    assertOperator(actor)
    const query = GrowthAnalyticsQuerySchema.parse(raw)
    const now = this.now()
    const to = query.range === 'custom' ? query.to! : now.toISOString().slice(0, 10)
    const days = query.range === '7d' ? 7 : query.range === '90d' ? 90 : 30
    const from = query.range === 'custom' ? query.from! : new Date(Date.parse(to) - (days - 1) * 86_400_000).toISOString().slice(0, 10)
    return this.repository.overview({ from, to, asOf: now.toISOString(), environment: query.environment })
  }

  members(actor: AuthActor, raw: GrowthMemberQuery) {
    assertOperator(actor)
    return this.repository.members(GrowthMemberQuerySchema.parse(raw), this.now().toISOString())
  }
}
