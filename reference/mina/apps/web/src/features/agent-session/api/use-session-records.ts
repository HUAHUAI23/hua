import { useEffect, useMemo, useRef, useState } from 'react'
import { AGENT_SESSION_RECORD_PAGE, type AgentGate, type AgentJob, type AgentSession } from '@mina/contracts/modules/agent-kernel'

import { agentsClient } from '../../agent-plaza/api/agents-client'

interface Records { sessionId: string; gates: ReadonlyMap<string, AgentGate>; jobs: ReadonlyMap<string, AgentJob> }

const chunks = (ids: readonly string[]): string[][] => {
  const result: string[][] = []
  for (let index = 0; index < ids.length; index += AGENT_SESSION_RECORD_PAGE) result.push(ids.slice(index, index + AGENT_SESSION_RECORD_PAGE))
  return result
}

/**
 * Gates and jobs the conversation shows that the session read no longer carries (it carries the
 * open and running ones and only the recent settled ones). Each is read once by id; only settled
 * ones are kept, since a settled gate or job never changes, and an open or running one is always
 * in the session read itself.
 */
export function useSessionRecordBackfill(sessionId: string, session: AgentSession | undefined, referenced: { gates: readonly string[]; jobs: readonly string[] }): Records {
  const [records, setRecords] = useState<Records>(() => ({ sessionId, gates: new Map(), jobs: new Map() }))
  const requested = useRef({ sessionId, ids: new Set<string>() })
  if (requested.current.sessionId !== sessionId) requested.current = { sessionId, ids: new Set() }
  const current = useMemo<Records>(() => records.sessionId === sessionId ? records : { sessionId, gates: new Map(), jobs: new Map() }, [records, sessionId])

  useEffect(() => {
    if (!session || session.id !== sessionId) return
    const want = <T extends { id: string }>(kind: 'gate' | 'job', ids: readonly string[], carried: readonly T[], total: number, kept: ReadonlyMap<string, unknown>) => {
      // Nothing exists beyond what the read carries: an id not there yet is a record still being written.
      if (total <= carried.length) return []
      const present = new Set(carried.map(item => item.id))
      return ids.filter(id => !present.has(id) && !kept.has(id) && !requested.current.ids.has(`${kind}:${id}`))
    }
    const gates = want('gate', referenced.gates, session.gates, session.records.gates, current.gates)
    const jobs = want('job', referenced.jobs, session.jobs, session.records.jobs, current.jobs)
    if (!gates.length && !jobs.length) return
    for (const id of gates) requested.current.ids.add(`gate:${id}`)
    for (const id of jobs) requested.current.ids.add(`job:${id}`)
    const merge = (patch: { gates?: AgentGate[]; jobs?: AgentJob[] }) => setRecords(previous => {
      const base = previous.sessionId === sessionId ? previous : { sessionId, gates: new Map(), jobs: new Map() }
      const nextGates = new Map(base.gates), nextJobs = new Map(base.jobs)
      for (const gate of patch.gates ?? []) if (gate.status !== 'open') nextGates.set(gate.id, gate)
      for (const job of patch.jobs ?? []) if (job.status !== 'running') nextJobs.set(job.id, job)
      return { sessionId, gates: nextGates, jobs: nextJobs }
    })
    // A failed read is forgotten so a later change of the conversation can ask again.
    const forget = (kind: 'gate' | 'job', ids: readonly string[]) => { for (const id of ids) requested.current.ids.delete(`${kind}:${id}`) }
    for (const ids of chunks(gates)) {
      void agentsClient.sessions.gates(sessionId, { ids }).then(page => merge({ gates: page.items }), () => forget('gate', ids))
    }
    for (const ids of chunks(jobs)) {
      void agentsClient.sessions.jobs(sessionId, { ids }).then(page => merge({ jobs: page.items }), () => forget('job', ids))
    }
  }, [current.gates, current.jobs, referenced, session, sessionId])

  return current
}
