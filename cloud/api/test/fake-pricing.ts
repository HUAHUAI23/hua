import type { PricingRule } from '../src/contracts/billing.ts'
import type { Model, Pricing, Quote, Usage } from '../src/contracts/ledger.ts'
import { metrics, quoteAt } from '../src/pricing/quote.ts'
export { checked, measure } from '../src/pricing/quote.ts'

export class FakePricing implements Pricing {
  private baseVersion = 1n
  private configuredAt: number
  readonly rules = new Map<string, PricingRule>()

  constructor(private readonly now: Date) {
    this.configuredAt = now.getTime()
    for (const [task_kind, entries] of Object.entries(metrics)) {
      for (const metric of entries) {
        this.rules.set(metric, {
          task_kind, metric, provider: 'fake', model: 'default', tier: 'free',
          unit: metric === 'milliseconds' ? '1000' : '1', unit_price: metric === 'input_tokens' ? '2' : '1',
          starts_at: '1970-01-01T00:00:00Z', ends_at: null,
        })
      }
    }
  }

  /** Each scheduled boundary after the last write has its own place in the version sequence. */
  private versionAt(time: number) {
    let version = this.baseVersion
    for (const rule of this.rules.values()) {
      for (const date of [rule.starts_at, rule.ends_at]) {
        if (!date) continue
        const at = Date.parse(date)
        if (this.configuredAt < at && at <= time) version++
      }
    }
    return version
  }

  setRule(id: string, rule: PricingRule) {
    const now = this.now.getTime()
    this.baseVersion = this.versionAt(now) + 1n
    this.configuredAt = now
    this.rules.set(id, rule)
  }

  async quote(model: Model, tier: string, limits: Usage): Promise<Quote> {
    return this.snapshot(model, tier, limits)
  }

  snapshot(model: Model, tier: string, limits: Usage): Quote {
    return quoteAt([...this.rules.values()], model, tier, limits, this.now.getTime(), this.configuredAt,
      time => this.versionAt(time))
  }
}
