import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowRight, Ticket } from 'lucide-react'

import { useI18n } from '../../../app/i18n-provider'
import { getInviteOverview } from '../api/growth.client'
import { growthKeys } from '../api/growth-keys'
import { formatReward } from '../domain/quota-format'

/** Enough holes for the widest page; the row clips whatever does not fit. */
const SPROCKETS = Array.from({ length: 64 }, (_, index) => index)

/** A row of sprocket holes: the edge of a strip of film, punched out of the banner's tone. */
function FilmEdge() {
  return <span aria-hidden="true" className="flex h-3 items-center gap-2.5 overflow-hidden px-3">
    {SPROCKETS.map(index => <span key={index} className="h-1.5 w-2.5 shrink-0 rounded-xs bg-surface-container-lowest" />)}
  </span>
}

/**
 * The one invitation on the membership page, drawn as a frame of film: inviting someone is
 * bringing another person into the production. What it promises follows the policy — a reward
 * for both sides only while invitation rewards are on, otherwise simply an invitation.
 */
export function MembershipInviteBanner() {
  const { messages: m, locale } = useI18n()
  const overview = useQuery({ queryKey: growthKeys.inviteOverview(), queryFn: getInviteOverview, staleTime: 60_000 }).data
  if (!overview) return null
  const { policy } = overview
  const title = policy.enabled ? m.membership_invite_reward_title() : m.membership_invite_plain_title()
  const detail = policy.enabled
    ? m.membership_invite_reward_detail({
        trigger: policy.rewardTrigger === 'phone_verified' ? m.growth_trigger_phone_verified_short() : m.growth_trigger_registration_short(),
        mine: formatReward(policy.inviterReward, locale, m),
        theirs: formatReward(policy.inviteeReward, locale, m),
      })
    : m.membership_invite_plain_detail()
  return <Link to="/account/invites" className="group grid rounded-md bg-muted py-1 transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
    <FilmEdge />
    <span className="flex items-center gap-4 px-5 py-3.5 max-sm:px-4">
      <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-background text-foreground-secondary">
        <Ticket className="size-5 -rotate-12" />
      </span>
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="text-sm font-medium text-foreground">{title}</span>
        <span className="text-xs leading-5 text-muted-foreground">{detail}</span>
      </span>
      <span className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground transition-colors group-hover:border-input max-sm:hidden">
        {m.membership_invite_action()}<ArrowRight aria-hidden="true" className="size-4 transition-transform group-hover:translate-x-0.5" />
      </span>
    </span>
    <FilmEdge />
  </Link>
}
