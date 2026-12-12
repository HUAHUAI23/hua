import type { InvitePolicyConfig } from '@mina/contracts/modules/growth'
import { Gift } from 'lucide-react'

import { useI18n } from '../../../app/i18n-provider'
import { formatReward } from '../domain/quota-format'

/** Exactly what the sign-up card shows a visitor who came with a link or a valid code. */
export function InviteBannerPreview({ policy, inviterName }: { policy: Pick<InvitePolicyConfig, 'enabled' | 'inviteeReward' | 'rewardTrigger'>; inviterName?: string | undefined }) {
  const { messages: m, locale } = useI18n()
  // With rewards off the invitation is still recorded; the visitor only learns who invited them.
  const hasReward = policy.enabled && policy.inviteeReward.image + policy.inviteeReward.video + policy.inviteeReward.token > 0
  return <div className="flex gap-3 rounded-md border border-border bg-background px-3.5 py-3">
    <Gift aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
    <div className="grid gap-0.5 text-xs leading-5">
      <span className="font-medium text-foreground">{inviterName ? m.growth_banner_invited_by({ name: inviterName }) : m.growth_banner_invited()}</span>
      {hasReward ? <span className="text-foreground-secondary">
        {policy.rewardTrigger === 'phone_verified'
          ? m.growth_banner_reward_phone({ reward: formatReward(policy.inviteeReward, locale, m) })
          : m.growth_banner_reward_registration({ reward: formatReward(policy.inviteeReward, locale, m) })}
      </span> : null}
      {hasReward ? <span className="text-muted-foreground">{m.growth_banner_disclaimer()}</span> : null}
    </div>
  </div>
}
