import { useI18n } from '../../../app/i18n-provider'
import type { MarketEmptyStep } from './market-empty-state'

/** How selling works, told the same way on every page that invites it. */
export function useSellSteps(settlementDays: number | undefined): MarketEmptyStep[] {
  const { messages: m } = useI18n()
  return [
    { title: m.market_sell_step_pick_title(), description: m.market_sell_step_pick_description() },
    { title: m.market_sell_step_review_title(), description: m.market_sell_step_review_description() },
    {
      title: m.market_sell_step_income_title(),
      description: settlementDays ? m.market_sell_step_income_description({ days: settlementDays }) : m.market_sell_step_income_now(),
    },
  ]
}
