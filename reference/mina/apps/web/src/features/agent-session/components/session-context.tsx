import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AgentCostEstimate, AgentGate, AgentJob, AgentSession, ResolveAgentGate, ResolveAgentUnknown, UpdateAgentSession } from '@mina/contracts/modules/agent-kernel'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { agentKeys } from '../../agent-plaza/api/agent-keys'
import { agentsClient } from '../../agent-plaza/api/agents-client'
import { useSession, useSessionEvents, useSessionMessages, writeSession, writeSessionMessages } from '../api/use-session'
import { threadClient } from '../api/thread-client'
import { useSessionRecordBackfill } from '../api/use-session-records'
import type { WorkspaceAction } from '../domain/panel-registry'
import { forPerson, refusalForPerson } from '../domain/action-errors'
import { isGenerating, referencedRecords } from '../domain/transcript'
import type { AgentComposerSubmission, ComposerSelection } from './SessionComposer'

interface SessionController {
  id: string
  session: AgentSession | undefined
  missing: boolean
  loading: boolean
  messages: readonly ChatMessage[]
  hasOlder: boolean
  loadingOlder: boolean
  loadOlder(): Promise<void>
  gate(id: string): AgentGate | undefined
  job(id: string): AgentJob | undefined
  /** The reply being written now, if any. */
  generating: ChatMessage | undefined
  /** The workspace panel shown; `undefined` closes it. */
  panel: string | undefined
  openPanel(panel: string | undefined): void
  selection: readonly ComposerSelection[]
  point(selection: ComposerSelection): void
  unpoint(selection: ComposerSelection): void
  send(submission: AgentComposerSubmission): Promise<void>
  /** Sends a message about the given items, whatever the composer holds. */
  ask(input: { text: string; selection: readonly ComposerSelection[] }): Promise<boolean>
  estimate(action: WorkspaceAction): Promise<{ estimate?: AgentCostEstimate | undefined; refusal?: string | undefined }>
  act(action: WorkspaceAction): Promise<{ status: string; summary: string } | undefined>
  stop(cancelJobs: boolean): void
  retry(messageId: string): void
  resolve(gateId: string, decision: ResolveAgentGate): Promise<void>
  reconcileUnknown(callId: string, decision: ResolveAgentUnknown): Promise<boolean>
  update(patch: UpdateAgentSession): Promise<boolean>
  resolving: string | undefined
}

const Context = createContext<SessionController | undefined>(undefined)

export const useSessionController = (): SessionController => {
  const value = useContext(Context)
  if (!value) throw new Error('useSessionController must be used inside SessionProvider.')
  return value
}

/** One open session: its state, its conversation, and everything the person can do to it. */
export function SessionProvider({ id, children }: { id: string; children: ReactNode }) {
  const m = useMessages()
  const client = useQueryClient()
  const query = useSession(id)
  const session = query.data
  const history = useSessionMessages(id, session?.threadId)
  useSessionEvents(id, session?.threadId)
  const [panel, setPanel] = useState<string>()
  const [selection, setSelection] = useState<ComposerSelection[]>([])
  const [resolving, setResolving] = useState<string>()
  const fail = useCallback((error: unknown) => { toast.error(getErrorMessage(error, m.agent_action_failed())) }, [m])

  const messages = useMemo(() => history.data?.items ?? [], [history.data])
  // The session read carries live and recent records; older ones the conversation shows are read by id.
  const referenced = useMemo(() => referencedRecords(messages), [messages])
  const earlier = useSessionRecordBackfill(id, session, referenced)
  const gates = useMemo(() => new Map([...earlier.gates, ...(session?.gates ?? []).map(gate => [gate.id, gate] as const)]), [earlier.gates, session?.gates])
  const jobs = useMemo(() => new Map([...earlier.jobs, ...(session?.jobs ?? []).map(job => [job.id, job] as const)]), [earlier.jobs, session?.jobs])
  const update = useMutation({ mutationFn: (patch: UpdateAgentSession) => agentsClient.sessions.update(id, patch), onSuccess: next => writeSession(client, next) })

  const value = useMemo<SessionController>(() => ({
    id, session, missing: Boolean(query.error) && !session, loading: query.isPending || (Boolean(session) && history.isPending),
    messages, hasOlder: history.hasOlder, loadingOlder: history.loadingOlder, loadOlder: history.loadOlder,
    gate: gateId => gates.get(gateId), job: jobId => jobs.get(jobId),
    generating: messages.findLast(isGenerating),
    panel, openPanel: setPanel, selection,
    point: item => setSelection(current => current.some(entry => entry.kind === item.kind && entry.id === item.id) ? current : [...current, item].slice(-12)),
    unpoint: item => setSelection(current => current.filter(entry => !(entry.kind === item.kind && entry.id === item.id))),
    send: async ({ text, attachments }) => {
      const parts = [...(text ? [{ type: 'text' as const, text }] : []), ...attachments]
      const result = await agentsClient.sessions.send(id, { parts, clientMessageId: crypto.randomUUID(),
        ...(panel || selection.length ? { focus: { ...(panel ? { panel } : {}), ...(selection.length ? { selection } : {}) } } : {}) })
      writeSession(client, result.session)
      setSelection([])
      // The sender's own socket skips its events, so the message it just wrote is read back once.
      if (result.session.threadId) void threadClient.get(result.session.threadId, result.messageId).then(message => writeSessionMessages(client, id, [message])).catch(() => undefined)
    },
    ask: async ({ text, selection: items }) => {
      try {
        const result = await agentsClient.sessions.send(id, { parts: [{ type: 'text', text }], clientMessageId: crypto.randomUUID(),
          focus: { ...(panel ? { panel } : {}), ...(items.length ? { selection: [...items].slice(-12) } : {}) } })
        writeSession(client, result.session)
        if (result.session.threadId) void threadClient.get(result.session.threadId, result.messageId).then(message => writeSessionMessages(client, id, [message])).catch(() => undefined)
        return true
      } catch (error) { fail(error); return false }
    },
    estimate: async action => {
      try { return refusalForPerson(m, await agentsClient.sessions.estimateAction(id, action)) } catch (error) { return { refusal: getErrorMessage(error, m.agent_action_failed()) } }
    },
    act: async action => {
      try {
        const response = await agentsClient.sessions.runAction(id, { ...action, clientRequestId: crypto.randomUUID() })
        writeSession(client, response.session)
        void client.invalidateQueries({ queryKey: [...agentKeys.all, 'workspace', id] })
        return forPerson(m, response.result)
      } catch (error) { fail(error); return undefined }
    },
    stop: cancelJobs => { void agentsClient.sessions.stop(id, cancelJobs).then(next => writeSession(client, next)).catch(fail) },
    retry: messageId => {
      if (!session) return
      void threadClient.retry(session.threadId, messageId).then(message => writeSessionMessages(client, id, [message])).catch(fail)
    },
    resolve: async (gateId, decision) => {
      setResolving(gateId)
      try { writeSession(client, await agentsClient.sessions.resolveGate(id, gateId, decision)) } catch (error) { fail(error) } finally { setResolving(undefined) }
    },
    reconcileUnknown: async (callId, decision) => {
      try { writeSession(client, await agentsClient.sessions.resolveUnknown(id, callId, decision)); return true } catch (error) { fail(error); return false }
    },
    update: async patch => { try { await update.mutateAsync(patch); return true } catch (error) { fail(error); return false } },
    resolving,
  }), [client, fail, gates, m, history.hasOlder, history.isPending, history.loadOlder, history.loadingOlder, id, jobs, messages, panel, query.error, query.isPending, resolving, selection, session, update])

  return <Context.Provider value={value}>{children}</Context.Provider>
}
