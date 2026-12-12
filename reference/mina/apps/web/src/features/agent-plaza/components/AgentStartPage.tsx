import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import type { AgentAutonomy } from '@mina/contracts/modules/agent-kernel'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Spinner } from '@mina/ui/components/spinner'

import { useMessages } from '../../../app/i18n-provider'
import { SessionComposer, type AgentComposerSubmission } from '../../agent-session/components/SessionComposer'
import { sessionSetup } from '../../agent-session/domain/panel-registry'
import { LanguageModelSwitcher } from '../../language-models/components/LanguageModelSwitcher'
import { agentKeys } from '../api/agent-keys'
import { agentsClient } from '../api/agents-client'
import { messageByKey } from '../domain/agent-copy'
import { AutonomyPicker } from './AutonomyPicker'
import { BudgetField } from './BudgetField'

/**
 * Where a session with one agent begins (docs/design/agent-plaza/05 §2): one input, three quiet
 * choices, a few starting points. Sending the first message opens the session.
 */
export function AgentStartPage({ agentKey }: { agentKey: string }) {
  const m = useMessages()
  const navigate = useNavigate()
  const client = useQueryClient()
  const agents = useQuery({ queryKey: agentKeys.catalog(), queryFn: agentsClient.catalog, staleTime: 60_000 })
  const agent = agents.data?.find(candidate => candidate.key === agentKey)
  const [text, setText] = useState('')
  const [autonomy, setAutonomy] = useState<AgentAutonomy>()
  const [budget, setBudget] = useState<number>()
  const [model, setModel] = useState<string | null>(null)
  // Opened only when a file needs a conversation to be read in, before the first message.
  const [draft, setDraft] = useState<{ id: string; threadId: string }>()
  const opening = useRef<Promise<void> | undefined>(undefined)
  // A pack whose workspace starts from the person's choices asks for them before the session begins,
  // as a new canvas does; the choice is offered again from where it was left last time.
  const setupPack = agent?.packs.find(pack => sessionSetup(pack))
  const setup = setupPack ? sessionSetup(setupPack) : undefined
  const [setupValue, setSetupValue] = useState<unknown>()
  const [setupOpen, setSetupOpen] = useState(false)
  const [setupConfirmed, setSetupConfirmed] = useState(false)
  const [setupStarting, setSetupStarting] = useState(false)
  const waiting = useRef<((confirmed: boolean) => void) | undefined>(undefined)
  // The dialog confirms in the same tick it changes the value, before a render: read the latest here.
  const latest = useRef<unknown>(undefined)
  const chosen = setupValue ?? setup?.initial()
  const choose = (next: unknown) => { latest.current = next; setSetupValue(next) }
  const level = autonomy ?? agent?.defaults.autonomy ?? 'checkpoint'

  if (agents.isPending) return <div className="grid h-full place-items-center"><Spinner className="size-5 text-muted-foreground" /></div>
  if (!agent) return <div className="grid h-full place-items-center p-6">
    <div className="grid justify-items-center gap-3 text-center">
      <p className="m-0 text-sm text-muted-foreground">{m.agent_missing()}</p>
      <Button asChild size="sm" variant="outline"><Link to="/agents"><ArrowLeft />{m.agent_back_to_plaza()}</Link></Button>
    </div>
  </div>

  const ensureThread = (): Promise<void> => opening.current ??= agentsClient.sessions.create({ agentKey, mode: 'task', ...(model ? { model } : {}) })
    .then(({ session }) => { setDraft({ id: session.id, threadId: session.threadId }) })
    .catch(error => { opening.current = undefined; throw error })

  const confirmSetup = (confirmed: boolean) => {
    if (confirmed) setSetupConfirmed(true)
    setSetupOpen(false)
    setSetupStarting(false)
    waiting.current?.(confirmed)
    waiting.current = undefined
  }

  const submit = async ({ text: body, attachments }: AgentComposerSubmission): Promise<void | false> => {
    if (setup && setupPack && !setupConfirmed) {
      // The settings come before the first message, the way a new canvas asks for them before it opens.
      setSetupOpen(true)
      setSetupStarting(true)
      const confirmed = await new Promise<boolean>(resolve => { waiting.current = resolve })
      if (!confirmed) return false
    }
    const picked = latest.current ?? chosen
    if (setup) setup.remember(picked)
    const setupInput = setupPack && picked !== undefined ? { setup: { [setupPack]: picked } } : {}
    const pickedSettings = setup?.sessionSettings?.(picked)
    const settingsInput = pickedSettings && Object.keys(pickedSettings).length ? { settings: pickedSettings } : {}
    const parts = [...(body ? [{ type: 'text' as const, text: body }] : []), ...attachments]
    const message = { parts, clientMessageId: crypto.randomUUID() }
    let sessionId = draft?.id
    if (sessionId) {
      await agentsClient.sessions.update(sessionId, { autonomy: level, ...(budget !== undefined ? { budgetCredits: budget } : {}), ...(model ? { model } : {}), ...settingsInput, ...setupInput })
      await agentsClient.sessions.send(sessionId, message)
    } else {
      sessionId = (await agentsClient.sessions.create({ agentKey, mode: 'task', autonomy: level, ...(budget !== undefined ? { budgetCredits: budget } : {}), ...(model ? { model } : {}), ...settingsInput, ...setupInput, message })).session.id
    }
    void client.invalidateQueries({ queryKey: agentKeys.sessions() })
    await navigate({ to: '/agents/s/$sessionId', params: { sessionId } })
  }

  return <div className="flex h-full min-h-0 flex-col overflow-y-auto bg-background px-4 text-foreground">
    <div className="mx-auto my-auto grid w-full max-w-3xl gap-8 pt-6 pb-16">
      <div className="grid gap-2 text-center">
        <h1 className="m-0 text-xl font-semibold tracking-tight">{messageByKey(m, agent.titleMessageKey)}</h1>
        <p className="m-0 text-sm text-muted-foreground">{messageByKey(m, agent.descriptionMessageKey)}</p>
      </div>
      <SessionComposer threadId={draft?.threadId} ensureThread={ensureThread} running={false} autoFocus roomy text={text} onTextChange={setText}
        placeholder={m.agent_start_placeholder()} onSubmit={submit}
        leading={<>
          <AutonomyPicker value={level} onChange={setAutonomy} />
          <BudgetField value={budget} onChange={setBudget} />
          <div className="min-w-0 max-sm:hidden"><LanguageModelSwitcher use="canvas" value={model ?? undefined} onChange={next => setModel(next)} /></div>
          {setup ? <setup.Setup value={chosen} onChange={choose} open={setupOpen} starting={setupStarting}
            onOpenChange={open => { if (open) setSetupOpen(true); else confirmSetup(false) }} onConfirm={() => confirmSetup(true)} /> : null}
        </>} />
      {agent.starters.length ? <div className="flex flex-wrap justify-center gap-2">
        {agent.starters.map(starter => <Button key={starter.labelMessageKey} size="sm" variant="outline" className="text-foreground-secondary"
          onClick={() => setText(messageByKey(m, starter.textMessageKey))}>{messageByKey(m, starter.labelMessageKey)}</Button>)}
      </div> : null}
    </div>
  </div>
}
