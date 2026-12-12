import { useNavigate } from '@tanstack/react-router'
import { LogOut, ShieldAlert } from 'lucide-react'

import { Button } from '@mina/ui/components/button'

import { useMessages } from './i18n-provider'
import { useAuth } from '../features/auth/components/auth-provider'

/**
 * Says, on every screen, that this session was opened by an administrator's
 * support link rather than by the account owner. Without it a support session
 * is indistinguishable from the real thing — which is how an operator forgets
 * which account they are typing into, and how a user who was handed the link
 * has no idea a support session is still open.
 */
export function ImpersonationBanner() {
  const m = useMessages()
  const navigate = useNavigate()
  const { logout, session, user } = useAuth()

  if (!session?.impersonatedByUserId) {
    return null
  }

  const name = user?.displayName || user?.username || user?.email || user?.id || ''

  return (
    <div
      className="flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 border-b border-warning/30 bg-warning/10 px-3 py-1.5"
      role="status"
    >
      <ShieldAlert aria-hidden="true" className="size-4 shrink-0 text-warning" />
      <span className="min-w-0 flex-1 truncate text-xs text-warning">
        {m.impersonation_banner_label({ name })}
      </span>
      <Button
        className="shrink-0"
        onClick={() => {
          logout()
          void navigate({ to: '/login' })
        }}
        size="xs"
        type="button"
        variant="outline"
      >
        <LogOut aria-hidden="true" />
        {m.impersonation_banner_exit()}
      </Button>
    </div>
  )
}
