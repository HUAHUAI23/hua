import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AgentDirectAction, AgentGate, AgentJob, AgentSession, ResolveAgentGate, ResolveAgentUnknown, UpdateAgentSession } from '@mina/contracts/modules/agent-kernel'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { ApiClientError, getErrorMessage } from '../../../lib/http'
import { agentKeys } from '../../agent-plaza/api/agent-keys'
import { agentsClient } from '../../agent-plaza/api/agents-client'
import { useSession, useSessionEvents, useSessionMessages, writeSession, writeSessionMessages } from '../api/use-session'
import { threadClient } from '../api/thread-client'
import { useSessionRecordBackfill } from '../api/use-session-records'
import type { WorkspacePanelProps } from '../domain/panel-registry'
import { ActionRequests, planReference, requestsGeneration } from '../domain/action-requests'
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
  estimate: WorkspacePanelProps['onEstimate']
  act: WorkspacePanelProps['onAct']
  stop(cancelJobs: boolean): void
  retry(messageId: string): void
  resolve(gateId: string, decision: ResolveAgentGate): Promise<void>
  reconcileUnknown(callId: string, decision: ResolveAgentUnknown): Promise<boolean>
  update(patch: UpdateAgentSession): Promise<boolean>
  resuming: boolean
  endedGoal: 'completed' | 'cancelled' | undefined
  editingGate: string | undefined
  setEditingGate(id: string | undefined): void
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
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  // A tab can be backgrounded or have a disconnected socket. Propagate the ids
  // of acknowledged decisions only. No message text or credentials cross tabs.
  const channel = useRef<BroadcastChannel | undefined>(undefined)
  const acknowledged = useRef(new Set<string>())
  const uncertain = useRef<{ key: string; clientMessageId: string; ids: string[] } | undefined>(undefined)
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return
    const peer = new BroadcastChannel('mina:decisions:' + id)
    channel.current = peer
    peer.onmessage = ({ data }) => {
      if (!Array.isArray(data) || !data.every(item => typeof item === 'string')) return
      for (const key of data) acknowledged.current.add(key)
      setHidden(old => new Set([...old, ...data]))
      void client.invalidateQueries({ queryKey: agentKeys.session(id) })
      void client.invalidateQueries({ queryKey: [...agentKeys.all, 'workspace', id] })
    }
    return () => { peer.close(); channel.current = undefined }
  }, [client, id])
  const messagePending = useRef(false)
  const resolvingNow = useRef<string | undefined>(undefined)
  const lastDecision = useRef<{ id: string; at: number } | undefined>(undefined)
  const session = useMemo(() => {
    const current = query.data
    if (!current || !hidden.size) return current
    const gates = current.gates.filter(gate => gate.status !== 'open' || !hidden.has(gate.id))
    return { ...current, gates, openGates: gates.filter(gate => gate.status === 'open').length }
  }, [hidden, query.data])
  const history = useSessionMessages(id, session?.threadId)
  useSessionEvents(id, session?.threadId)
  const [panel, setPanel] = useState<string>()
  const [selection, setSelection] = useState<ComposerSelection[]>([])
  const [editingGate, setEditingGate] = useState<string>()
  const [resolving, setResolving] = useState<string>()
  const fail = useCallback((error: unknown) => { toast.error(getErrorMessage(error, m.agent_action_failed())) }, [m])

  const messages = useMemo(() => history.data?.items ?? [], [history.data])
  // The session read carries live and recent records; older ones the conversation shows are read by id.
  const requests = useMemo(() => new ActionRequests(id), [id])
  const refreshAfterConflict = useCallback((error: unknown) => {
    if (error instanceof ApiClientError && error.status === 409) {
      void client.invalidateQueries({ queryKey: agentKeys.session(id) })
      void client.invalidateQueries({ queryKey: [...agentKeys.all, 'workspace', id] })
    }
  }, [client, id])
  const referenced = useMemo(() => referencedRecords(messages), [messages])
  const earlier = useSessionRecordBackfill(id, session, referenced)
  const gates = useMemo(() => new Map([...earlier.gates, ...(session?.gates ?? []).map(gate => [gate.id, gate] as const)]), [earlier.gates, session?.gates])
  const jobs = useMemo(() => new Map([...earlier.jobs, ...(session?.jobs ?? []).map(job => [job.id, job] as const)]), [earlier.jobs, session?.jobs])
  const update = useMutation({ mutationFn: (patch: UpdateAgentSession) => agentsClient.sessions.update(id, patch), onSuccess: next => writeSession(client, next) })

  // Only a send withdraws decisions. Keep the original cache until the server acknowledges
  // the message so a failed submission can restore controls without undoing newer decisions.
  const postMessage = useCallback(async (input: Parameters<typeof agentsClient.sessions.send>[1]) => {
    if (messagePending.current) throw new Error(m.agent_send_failed())
    messagePending.current = true
    const current = client.getQueryData<AgentSession>(agentKeys.session(id))
    const key = JSON.stringify([id, input.parts, input.focus])
    const retry = uncertain.current?.key === key ? uncertain.current : undefined
    const clientMessageId = retry?.clientMessageId ?? crypto.randomUUID()
    const ids = retry?.ids ?? (current?.gates ?? []).filter(gate => gate.status === 'open').map(gate => gate.id)
    const confirm = () => {
      uncertain.current = undefined
      if (ids.length) {
        for (const gate of ids) acknowledged.current.add(gate)
        channel.current?.postMessage(ids)
      }
    }
    const restore = () => setHidden(old => new Set([...old].filter(gate => acknowledged.current.has(gate) || !ids.includes(gate))))
    if (ids.length) setHidden(old => new Set([...old, ...ids]))
    try {
      const result = await agentsClient.sessions.send(id, { ...input, clientMessageId })
      writeSession(client, result.session)
      confirm()
      if (result.session.threadId) void threadClient.get(result.session.threadId, result.messageId)
        .then(message => writeSessionMessages(client, id, [message])).catch(() => undefined)
    } catch (error) {
      if (error instanceof ApiClientError && error.status < 500 && !retry) {
        restore()
      } else {
        // A lost response can still mean success. A retry of the same input must
        // keep its identity and may only withdraw the original set of decisions.
        uncertain.current = { key, clientMessageId, ids }
        const [latest, history] = await Promise.all([
          agentsClient.sessions.get(id).catch(() => undefined),
          current?.threadId ? threadClient.list(current.threadId, {}).catch(() => undefined) : undefined,
        ])
        if (latest) writeSession(client, latest)
        const received = history?.items.find(message => message.role === 'user' && message.clientMessageId === clientMessageId)
        if (received) {
          writeSessionMessages(client, id, [received])
          confirm()
          void client.invalidateQueries({ queryKey: agentKeys.session(id) })
          return
        }
        if (latest && history) restore()
      }
      void client.invalidateQueries({ queryKey: agentKeys.session(id) })
      throw error
    } finally { messagePending.current = false }
  }, [client, id, m])

  const value = useMemo<SessionController>(() => ({
    id, session, missing: Boolean(query.error) && !session, loading: query.isPending || (Boolean(session) && history.isPending),
    messages, hasOlder: history.hasOlder, loadingOlder: history.loadingOlder, loadOlder: history.loadOlder,
    gate: gateId => {
      const gate = gates.get(gateId)
      return gate?.status === 'open' && (hidden.has(gateId) || !session?.gates.some(item => item.id === gateId)) ? undefined : gate
    }, job: jobId => jobs.get(jobId),
    generating: messages.findLast(isGenerating),
    panel, openPanel: setPanel, selection,
    point: item => setSelection(current => current.some(entry => entry.kind === item.kind && entry.id === item.id) ? current : [...current, item].slice(-12)),
    unpoint: item => setSelection(current => current.filter(entry => !(entry.kind === item.kind && entry.id === item.id))),
    send: async ({ text, attachments }) => {
      const parts = [...(text ? [{ type: 'text' as const, text }] : []), ...attachments]
      await postMessage({ parts,
        ...(panel || selection.length ? { focus: { ...(panel ? { panel } : {}), ...(selection.length ? { selection } : {}) } } : {}) })
      setSelection([])
    },
    ask: async ({ text, selection: items }) => {
      try {
        await postMessage({ parts: [{ type: 'text', text }],
          focus: { ...(panel ? { panel } : {}), ...(items.length ? { selection: [...items].slice(-12) } : {}) } })
        return true
      } catch (error) { fail(error); return false }
    },
    estimate: async (action, refresh = false) => {
      let request: AgentDirectAction | undefined
      try {
        request = await requests.identify(action, session?.executionPlans, refresh)
        const { tool, args, clientRequestId } = request
        const known = session?.executionPlans?.find(plan => plan.clientRequestId === clientRequestId)
        if (known && known.status !== 'proposed') return { sessionId: id, request, executionPlan: known }
        const price = refusalForPerson(m, await requests.once('quote', request, () =>
          agentsClient.sessions.estimateAction(id, { tool, args, clientRequestId, ...(session?.control ? { expected: session.control } : {}) })))
        if (requestsGeneration(tool)) await requests.finished(request)
        if (price.gateId || price.refusalCode === 'review_required') {
          await client.invalidateQueries({ queryKey: agentKeys.session(id) })
          if (price.gateId && client.getQueryData<AgentSession>(agentKeys.session(id))?.gates.some(gate => gate.id === price.gateId && gate.status === 'open')) {
            if (window.matchMedia('(max-width: 1023px)').matches || document.querySelector('[data-slot="dialog-overlay"]')) setPanel(undefined)
            requestAnimationFrame(() => document.querySelector(`[data-open-gate="${CSS.escape(price.gateId!)}"]`)?.scrollIntoView({ block: 'nearest' }))
          }
        }
        return { ...price, sessionId: id, unavailable: price.refusalCode === 'execution_unavailable',
          request: price.executionPlan ? { ...request, executionPlan: planReference(price.executionPlan) } : request }
      } catch (error) {
        refreshAfterConflict(error)
        const known = error instanceof ApiClientError && error.status < 500 && error.code.startsWith('AGENT_')
        if (known && request && requestsGeneration(request.tool)) await requests.finished(request)
        return { sessionId: id, request: request ?? action, retry: !known, unavailable: known && error.code === 'AGENT_EXECUTION_UNAVAILABLE',
          refusal: known ? error.message : m.agent_execution_load_failed() }
      }
    },
    act: async action => {
      try {
        const request = await requests.identify(action, session?.executionPlans)
        const response = await requests.once('submit', request, () => agentsClient.sessions.runAction(id, request))
        writeSession(client, response.session)
        void client.invalidateQueries({ queryKey: [...agentKeys.all, 'workspace', id] })
        if (!['unknown_outcome', 'pending'].includes(response.result.status)) await requests.finished(request)
        return forPerson(m, response.result)
      } catch (error) {
        refreshAfterConflict(error)
        if (error instanceof ApiClientError && error.status < 500 && error.code.startsWith('AGENT_')) {
          return { status: 'error', summary: error.message, ...(error.code === 'AGENT_EXECUTION_UNAVAILABLE' ? { code: 'execution_unavailable' as const } : {}) }
        }
        toast.error(m.agent_execution_unknown())
        void client.invalidateQueries({ queryKey: agentKeys.session(id) })
        return undefined
      }
    },
    stop: cancelJobs => { void agentsClient.sessions.stop(id, cancelJobs, session?.control)
      .then(next => writeSession(client, next)).catch(error => { refreshAfterConflict(error); fail(error) }) },
    retry: messageId => {
      if (!session) return
      void threadClient.retry(session.threadId, messageId).then(message => writeSessionMessages(client, id, [message])).catch(fail)
    },
    resolve: async (gateId, decision) => {
      if (editingGate === gateId || messagePending.current || resolvingNow.current || hidden.has(gateId) || gates.get(gateId)?.status !== 'open') return
      // A second tap at the previous button's coordinates must not accept the next decision.
      if (lastDecision.current && lastDecision.current.id !== gateId && Date.now() - lastDecision.current.at < 450) return
      resolvingNow.current = gateId
      setResolving(gateId)
      const plan = gates.get(gateId)?.payload.executionPlan
      const input = decision.decision === 'approve' && plan ? { ...decision, executionPlan: planReference(plan) } : decision
      try {
        writeSession(client, await agentsClient.sessions.resolveGate(id, gateId, input))
        acknowledged.current.add(gateId)
        channel.current?.postMessage([gateId])
        lastDecision.current = { id: gateId, at: Date.now() }
        setHidden(old => new Set([...old, gateId]))
        void client.invalidateQueries({ queryKey: [...agentKeys.all, 'workspace', id] })
      } catch (error) {
        refreshAfterConflict(error)
        void client.invalidateQueries({ queryKey: agentKeys.session(id) })
        fail(error)
      } finally { resolvingNow.current = undefined; setResolving(undefined) }
    },
    reconcileUnknown: async (callId, decision) => {
      try { writeSession(client, await agentsClient.sessions.resolveUnknown(id, callId, decision)); return true } catch (error) { fail(error); return false }
    },
    update: async patch => { try { await update.mutateAsync({ ...(session?.control ? { expected: session.control } : {}), ...patch }); return true } catch (error) { refreshAfterConflict(error); fail(error); return false } },
    resuming: update.isPending && (update.variables?.resume === true || update.variables?.paused === false),
    endedGoal: session?.workMode === 'task' && (session.objective?.status === 'completed' || session.objective?.status === 'cancelled')
      ? session.objective.status : undefined,
    editingGate, setEditingGate, resolving,
  }), [editingGate, client, fail, gates, hidden, postMessage, m, requests, refreshAfterConflict, history.hasOlder, history.isPending, history.loadOlder, history.loadingOlder, id, jobs, messages, panel, query.error, query.isPending, resolving, selection, session, update])

  return <Context.Provider value={value}>{children}</Context.Provider>
}
