import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { usePublicAiPlatformSettings, useSwitchToPlatformAi } from '../../account/hooks/use-ai-credentials'
import { errorCodeOf, membershipBlockOf, subscribeMembershipBlocks, type MembershipBlock } from '../domain/membership-recovery'

/** One notice at a time: a second refusal replaces the first instead of stacking. */
const TOAST_ID = 'membership-block'

/**
 * Turns membership refusals that have no inline place of their own into one notice with the
 * actions that resolve them: a request that failed outright (any mutation in the workspace),
 * or a canvas run whose node was refused. Surfaces that explain the refusal inline themselves
 * (a chat reply, a script generation card) never reach this.
 */
export function MembershipBlockNotifier() {
  const m = useMessages()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const platform = usePublicAiPlatformSettings()
  const switchToPlatform = useSwitchToPlatformAi()
  const context = useRef({ m, navigate, platformOn: false, switchToPlatform })
  context.current = { m, navigate, platformOn: platform.data?.creditBillingEnabled === true, switchToPlatform }

  useEffect(() => {
    const show = (block: MembershipBlock, message: string | undefined) => {
      const { m, navigate, platformOn, switchToPlatform } = context.current
      toast.warning(block.reason === 'required' ? m.membership_block_required_title() : m.membership_block_exhausted_title(), {
        id: TOAST_ID,
        duration: 12_000,
        ...(message ? { description: message } : {}),
        action: {
          label: block.reason === 'required' ? m.membership_recovery_join() : m.membership_recovery_upgrade(),
          onClick: () => { void navigate({ to: '/account/membership' }) },
        },
        ...(platformOn ? {
          cancel: {
            label: m.membership_recovery_use_platform(),
            onClick: () => switchToPlatform.mutate(block.capability, {
              onSuccess: () => toast.success(m.membership_recovery_switched()),
              onError: error => toast.error(getErrorMessage(error)),
            }),
          },
        } : {}),
      })
    }
    const unsubscribeBlocks = subscribeMembershipBlocks(show)
    const unsubscribeMutations = queryClient.getMutationCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'error') return
      const block = membershipBlockOf(errorCodeOf(event.action.error))
      if (block) show(block, getErrorMessage(event.action.error))
    })
    return () => {
      unsubscribeBlocks()
      unsubscribeMutations()
    }
  }, [queryClient])

  return null
}
