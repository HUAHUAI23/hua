import { useEffect, useRef, useState } from 'react'
import { createFileRoute, useNavigate } from '@tanstack/react-router'

import { Button } from '@mina/ui/components/button'

import { useMessages } from '../app/i18n-provider'
import { redeemImpersonationLink } from '../features/admin/api/admin-impersonation.client'
import { useAuth } from '../features/auth/components/auth-provider'
import { getErrorMessage } from '../lib/http'

export const Route = createFileRoute('/impersonate/$token')({
  component: ImpersonateRoute,
})

/**
 * The other end of an administrator's support sign-in link. The token is spent
 * the moment this loads — one link, one session — so the exchange runs once and
 * the URL is replaced immediately, keeping a single-use credential out of the
 * history entry and off the next screen's referrer.
 */
function ImpersonateRoute() {
  const { token } = Route.useParams()
  const m = useMessages()
  const navigate = useNavigate()
  const { setAuthenticatedSession } = useAuth()
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined)
  const redeemed = useRef(false)

  useEffect(() => {
    if (redeemed.current) {
      return
    }
    redeemed.current = true

    void redeemImpersonationLink(token)
      .then((auth) => {
        setAuthenticatedSession(auth)
        void navigate({ replace: true, to: '/projects' })
      })
      .catch((error: unknown) => {
        setErrorMessage(getErrorMessage(error, m.impersonate_redeem_failed()))
      })
  }, [m, navigate, setAuthenticatedSession, token])

  return (
    <div className="grid h-dvh place-items-center bg-background px-6">
      <div className="grid max-w-sm gap-3 text-center">
        <h1 className="m-0 text-base font-semibold text-foreground">{m.impersonate_redeem_title()}</h1>
        {errorMessage ? (
          <>
            <p className="m-0 text-sm leading-6 text-destructive">{errorMessage}</p>
            <Button
              className="justify-self-center"
              onClick={() => void navigate({ to: '/login' })}
              type="button"
              variant="outline"
            >
              {m.impersonate_redeem_back()}
            </Button>
          </>
        ) : (
          <p className="m-0 text-sm text-muted-foreground">{m.impersonate_redeem_pending()}</p>
        )}
      </div>
    </div>
  )
}
