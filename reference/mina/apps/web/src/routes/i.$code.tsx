import { createFileRoute, redirect } from '@tanstack/react-router'

import { readStoredAuthSession } from '../features/auth/auth-session'
import { loginPath } from '../features/auth/redirect'
import { rememberInviteCode } from '../features/growth/domain/invite-code-store'

/** An invitation link: remember who sent it, then go straight to sign-up. Renders nothing. */
export const Route = createFileRoute('/i/$code')({
  beforeLoad: ({ params }) => {
    if (readStoredAuthSession()) throw redirect({ to: '/', replace: true })
    rememberInviteCode(params.code)
    throw redirect({ to: loginPath, replace: true })
  },
})
