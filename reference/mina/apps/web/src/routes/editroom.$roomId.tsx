import { createFileRoute, Link } from '@tanstack/react-router'
import '../features/agent-capabilities/production/register'
import { EditPanel } from '../features/agent-capabilities/production/panels/EditPanel'
import { SessionProvider, useSessionController } from '../features/agent-session/components/session-context'
import { useMessages } from '../app/i18n-provider'

export const Route = createFileRoute('/editroom/$roomId')({ component: RoomRoute })
function RoomRoute() {
  const { roomId } = Route.useParams()
  return (
    <SessionProvider key={roomId} id={roomId}>
      <Studio />
    </SessionProvider>
  )
}
function Studio() {
  const c = useSessionController(),
    m = useMessages()
  const session = c.session,
    artifact = session?.artifacts.find((a) => a.kind === 'edit')
  if (c.loading) return <main className="grid h-dvh place-items-center">{m.agent_studio_loading()}</main>
  if (!session || session.agentKey !== 'editroom' || !artifact)
    return (
      <main className="grid h-dvh place-items-center">
        <Link to="/agents">
          {m.agent_session_missing()} · {m.agent_back_to_plaza()}
        </Link>
      </main>
    )
  return (
    <EditPanel
      session={session}
      artifact={artifact}
      onReviewEditing={c.setEditingGate}
      onConfirmBrief={(item) => c.update({ confirmBrief: [item] })}
      onPoint={c.point}
      onAsk={c.ask}
      onEstimate={c.estimate}
      onAct={c.act}
    />
  )
}
