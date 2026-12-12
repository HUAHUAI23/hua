import { useEffect, useRef } from 'react'
import { Link, createFileRoute, useNavigate } from '@tanstack/react-router'
import { Loader2 } from 'lucide-react'

import { useMessages } from '../app/i18n-provider'
import { getErrorMessage } from '../lib/http'
import { useAcceptInvite } from '../features/collaboration/api/use-collaboration'

export const Route = createFileRoute('/join/$token')({
  component: JoinRoute,
})

function JoinRoute() {
  const m = useMessages()
  // The token rides in the path (not the query) so it survives the login
  // redirect for logged-out invitees without nested-query encoding loss.
  const { token } = Route.useParams()
  const navigate = useNavigate()
  const acceptInvite = useAcceptInvite()
  const { data, isSuccess, mutate } = acceptInvite
  const attempted = useRef(false)

  // Fire the accept exactly once per mount.
  useEffect(() => {
    if (attempted.current) {
      return
    }
    attempted.current = true
    mutate(token)
  }, [mutate, token])

  // Navigate after success. Use the typed route + params (a concrete `to`
  // string does not resolve to the `$workflowId`/`$projectId` route).
  useEffect(() => {
    if (!isSuccess || !data) {
      return
    }
    if (data.resourceType === 'workflow') {
      void navigate({ params: { workflowId: data.resourceId }, replace: true, to: '/canvas/$workflowId' })
    } else {
      void navigate({ params: { projectId: data.resourceId }, replace: true, to: '/projects/$projectId' })
    }
  }, [data, isSuccess, navigate])

  return (
    <div className="grid min-h-[60dvh] place-items-center">
      <div className="flex flex-col items-center gap-3 text-center">
        {acceptInvite.isError ? (
          <p className="m-0 text-sm text-destructive">{getErrorMessage(acceptInvite.error, m.collaboration_join_failed())}</p>
        ) : isSuccess && data ? (
          <>
            <p className="m-0 text-sm text-foreground-secondary">{m.collaboration_join_success()}</p>
            {/* Manual fallback in case the automatic redirect is blocked. */}
            {data.resourceType === 'workflow' ? (
              <Link
                className="text-sm font-medium text-primary hover:underline"
                params={{ workflowId: data.resourceId }}
                replace
                to="/canvas/$workflowId"
              >
                {m.collaboration_join_open()}
              </Link>
            ) : (
              <Link
                className="text-sm font-medium text-primary hover:underline"
                params={{ projectId: data.resourceId }}
                replace
                to="/projects/$projectId"
              >
                {m.collaboration_join_open()}
              </Link>
            )}
          </>
        ) : (
          <>
            <Loader2 aria-hidden className="size-5 animate-spin text-foreground-secondary" />
            <p className="m-0 text-sm text-foreground-secondary">{m.collaboration_join_pending()}</p>
          </>
        )}
      </div>
    </div>
  )
}
