import { Link } from '@tanstack/react-router'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { usePublicAiPlatformSettings, useSwitchToPlatformAi } from '../../account/hooks/use-ai-credentials'
import type { MembershipBlock } from '../domain/membership-recovery'

/**
 * The two ways out of a membership refusal, side by side: get or upgrade a membership, or
 * (while the platform's own AI is on) move the refused work onto it. Switching retries when
 * the caller can, so the author never has to find the setting or press generate again.
 */
export function MembershipRecoveryActions({ block, onRetry, size = 'sm', className }: {
  block: MembershipBlock
  onRetry?: (() => void) | undefined
  size?: 'xs' | 'sm'
  className?: string
}) {
  const m = useMessages()
  const platform = usePublicAiPlatformSettings()
  const switchToPlatform = useSwitchToPlatformAi()
  const platformOn = platform.data?.creditBillingEnabled === true
  const usePlatform = () => switchToPlatform.mutate(block.capability, {
    onSuccess: () => {
      toast.success(onRetry ? m.membership_recovery_switched_retrying() : m.membership_recovery_switched())
      onRetry?.()
    },
    onError: error => toast.error(getErrorMessage(error)),
  })
  return <div className={cn('flex flex-wrap items-center gap-2', className)}>
    <Button size={size} asChild>
      <Link to="/account/membership">{block.reason === 'required' ? m.membership_recovery_join() : m.membership_recovery_upgrade()}</Link>
    </Button>
    {platformOn ? <Button size={size} variant="outline" disabled={switchToPlatform.isPending} title={m.membership_recovery_use_platform_hint()} onClick={usePlatform}>
      {switchToPlatform.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
      {m.membership_recovery_use_platform()}
    </Button> : null}
  </div>
}
