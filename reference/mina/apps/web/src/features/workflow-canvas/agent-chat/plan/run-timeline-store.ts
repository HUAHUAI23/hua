import { create } from 'zustand'
import { shallow } from 'zustand/shallow'
import { chatStepAttempt, type ChatMessage, type ChatRunStepEvent, type ChatRunStepKind } from '@mina/contracts/modules/chat'

export type AgentRunStepState = 'running' | 'complete' | 'failed'

export interface AgentRunStepSnapshot {
  data?: ChatRunStepEvent['data']
  /** Wall-clock ms when the step settled; undefined while running. */
  finishedAt?: number
  kind: ChatRunStepKind
  /** Internal event-order watermark used to ignore stale websocket updates. */
  lastEventSequence: number
  /** Tail of the raw model output for llm steps, streamed live. */
  preview?: string
  sequence: number
  startedAt: number
  state: AgentRunStepState
  stepId: string
}

export interface AgentRunTimeline {
  attempt?: number
  messageId?: string
  runId: string
  /** Steps in first-seen order; parallel fan-out steps interleave. */
  steps: AgentRunStepSnapshot[]
  threadId: string
  updatedAt: number
}

interface AgentRunTimelineState {
  activeTimelineByThread: Record<string, string>
  timelineByMessageId: Record<string, AgentRunTimeline>
}

interface AgentRunTimelineActions {
  applyStepEvent(threadId: string, event: ChatRunStepEvent): void
  applyStepEvents(threadId: string, events: ChatRunStepEvent[]): void
  completeThread(threadId: string): void
  clearThread(threadId: string): void
  hydrateMessages(messages: ChatMessage[]): void
}

const stepState = (status: ChatRunStepEvent['status']): AgentRunStepState =>
  status === 'complete' ? 'complete' : status === 'failed' ? 'failed' : 'running'

const timestampMs = (value: string | undefined, fallback = Date.now()): number =>
  value ? new Date(value).getTime() : fallback

// Query cache updates are immutable. A text delta preserves runTimeline identity,
// so do not rebuild every historical step on every preview render.
const timelineCache = new WeakMap<NonNullable<ChatMessage['runTimeline']>, {
  messageId: string; attempt: number | undefined; value: AgentRunTimeline
}>()

/**
 * A committed message has no live work. A step that never reported its
 * outcome (an advisory call cut off by its deadline) did not finish, and
 * must not keep the reply pulsing or polling as if it were still running.
 */
export const settleTimeline = (timeline: AgentRunTimeline): AgentRunTimeline =>
  timeline.steps.some((step) => step.state === 'running')
    ? { ...timeline, steps: timeline.steps.map((step) => step.state === 'running'
        ? { ...step, finishedAt: timeline.updatedAt, state: 'failed' as const }
        : step) }
    : timeline

/** Advisory steps (quality review) never decide whether the run itself failed. */
export const isRunFailureStep = (step: AgentRunStepSnapshot): boolean =>
  step.state === 'failed' && step.data?.advisory !== true

export const timelineFromChatMessage = (message: ChatMessage): AgentRunTimeline | undefined => {
  const timeline = message.runTimeline
  if (!timeline || timeline.steps.length === 0) {
    return undefined
  }
  const attempt = message.generation?.runId === timeline.runId ? message.generation.attempt : undefined
  const cached = timelineCache.get(timeline)
  if (cached?.messageId === message.id && cached.attempt === attempt) return cached.value
  const updatedAt = timestampMs(timeline.updatedAt, timestampMs(message.updatedAt))
  const value: AgentRunTimeline = {
    messageId: message.id,
    attempt: attempt ?? chatStepAttempt({ sequence: Math.max(1, ...timeline.steps.map(step => step.eventSequence)) }),
    runId: timeline.runId,
    steps: timeline.steps.map((step) => ({
      ...(step.data ? { data: step.data } : {}),
      ...(step.finishedAt ? { finishedAt: timestampMs(step.finishedAt, updatedAt) } : {}),
      kind: step.kind,
      lastEventSequence: step.eventSequence,
      ...(step.preview !== undefined ? { preview: step.preview } : {}),
      sequence: step.sequence,
      startedAt: timestampMs(step.startedAt, updatedAt),
      state: step.state,
      stepId: step.stepId,
    })),
    threadId: timeline.threadId,
    updatedAt,
  }
  timelineCache.set(timeline, { messageId: message.id, attempt, value })
  return value
}

/** REST can return new objects for an unchanged snapshot. Compare the flat
 * step metadata too; timestamps alone can hide updates within the same ms. */
const timelinesEqual = (left: AgentRunTimeline, right: AgentRunTimeline): boolean => {
  const { steps: leftSteps, ...leftTimeline } = left
  const { steps: rightSteps, ...rightTimeline } = right
  return shallow(leftTimeline, rightTimeline) && leftSteps.length === rightSteps.length &&
    leftSteps.every((step, index) => {
      const { data: leftData, ...leftStep } = step
      const { data: rightData, ...rightStep } = rightSteps[index]!
      return shallow(leftStep, rightStep) && shallow(leftData, rightData)
    })
}

/** Copy the root maps and each affected timeline only once for a received batch. */
const applySteps = (state: AgentRunTimelineState, threadId: string, events: ChatRunStepEvent[]): AgentRunTimelineState => {
  let timelines = state.timelineByMessageId, active = state.activeTimelineByThread
  const drafts = new Map<string, { timeline: AgentRunTimeline; indices: Map<string, number> }>()
  for (const event of events) {
    if (event.threadId !== threadId) continue
    const messageKey = event.messageId ?? `${threadId}:${event.runId}`
    const current = timelines[messageKey]
    const attempt = chatStepAttempt(event)
    const previousAttempt = current?.attempt ?? chatStepAttempt({ sequence: Math.max(1, ...(current?.steps.map(step => step.lastEventSequence) ?? [])) })
    if (current?.runId === event.runId && attempt < previousAttempt) continue
    const same = current?.runId === event.runId && attempt === previousAttempt
    let draft = drafts.get(messageKey)
    if (!draft || !same) {
      const steps = same ? [...current.steps] : []
      const timeline: AgentRunTimeline = same ? { ...current, attempt, steps } : {
        ...(event.messageId ? { messageId: event.messageId } : {}), runId: event.runId, attempt, threadId, steps, updatedAt: 0,
      }
      draft = { timeline, indices: new Map(steps.map((step, index) => [step.stepId, index])) }
      drafts.set(messageKey, draft)
    }
    const index = draft.indices.get(event.stepId)
    const existing = index === undefined ? undefined : draft.timeline.steps[index]
    if (existing && existing.lastEventSequence >= event.sequence) continue
    if (index === undefined && draft.timeline.steps.length >= 1024) continue
    const state_ = stepState(event.status)
    const timestamp = timestampMs(event.createdAt)
    const next: AgentRunStepSnapshot = {
      ...(event.data ? { data: event.data } : existing?.data ? { data: existing.data } : {}),
      ...(state_ === 'running' ? {} : { finishedAt: timestamp }), kind: event.kind,
      ...(event.preview !== undefined ? { preview: event.preview } : existing?.preview !== undefined ? { preview: existing.preview } : {}),
      lastEventSequence: event.sequence, sequence: existing?.sequence ?? event.sequence,
      startedAt: existing?.startedAt ?? timestamp, state: state_, stepId: event.stepId,
    }
    if (index === undefined) { draft.indices.set(event.stepId, draft.timeline.steps.length); draft.timeline.steps.push(next) }
    else draft.timeline.steps[index] = next
    draft.timeline.updatedAt = Math.max(draft.timeline.updatedAt, timestamp)
    if (timelines === state.timelineByMessageId) timelines = { ...timelines }
    timelines[messageKey] = draft.timeline
    if (active[threadId] !== messageKey) {
      if (active === state.activeTimelineByThread) active = { ...active }
      active[threadId] = messageKey
    }
  }
  return timelines === state.timelineByMessageId ? state : { timelineByMessageId: timelines, activeTimelineByThread: active }
}

export const useAgentRunTimelineStore = create<AgentRunTimelineState & AgentRunTimelineActions>((set) => ({
  activeTimelineByThread: {},
  timelineByMessageId: {},
  applyStepEvent: (threadId, event) => set(state => applySteps(state, threadId, [event])),
  applyStepEvents: (threadId, events) => set(state => applySteps(state, threadId, events)),
  completeThread: (threadId) =>
    set((state) => {
      const { [threadId]: _removedActive, ...activeTimelineByThread } = state.activeTimelineByThread
      return { activeTimelineByThread }
    }),
  clearThread: (threadId) =>
    set((state) => {
      const { [threadId]: _removedActive, ...activeTimelineByThread } = state.activeTimelineByThread
      const timelineByMessageId = Object.fromEntries(
        Object.entries(state.timelineByMessageId).filter(([, timeline]) => timeline.threadId !== threadId),
      )
      return { activeTimelineByThread, timelineByMessageId }
    }),
  hydrateMessages: (messages) =>
    set((state) => {
      let timelineByMessageId = state.timelineByMessageId
      let activeTimelineByThread = state.activeTimelineByThread
      for (const message of messages) {
        let timeline = timelineFromChatMessage(message)
        const current = timelineByMessageId[message.id]
        if (timeline === current && activeTimelineByThread[message.threadId] !== message.id) continue
        const incomingSteps = new Map(timeline?.steps.map(step => [step.stepId, step]) ?? [])
        const generation = message.generation ?? (timeline ? { runId: timeline.runId, attempt: timeline.attempt ?? 1 } : undefined)
        if (current && generation?.runId === current.runId && generation.attempt < (current.attempt ?? 1)) continue
        if (activeTimelineByThread[message.threadId] === message.id && generation
          && (!current || generation.runId === current.runId && generation.attempt >= (current.attempt ?? 1))
          && (message.generation || !current || current.steps.every(step => (incomingSteps.get(step.stepId)?.lastEventSequence ?? -1) >= step.lastEventSequence))
          && !['streaming', 'retrying'].includes(message.status)) {
          if (activeTimelineByThread === state.activeTimelineByThread) activeTimelineByThread = { ...activeTimelineByThread }
          delete activeTimelineByThread[message.threadId]
        }
        if (!timeline) {
          if (current && generation?.runId === current.runId && generation.attempt > (current.attempt ?? 1)) {
            if (timelineByMessageId === state.timelineByMessageId) timelineByMessageId = { ...timelineByMessageId }
            delete timelineByMessageId[message.id]
          }
          continue
        }
        if (current && current.runId === timeline.runId) {
          const previousAttempt = current.attempt ?? 1
          if ((timeline.attempt ?? 1) < previousAttempt) continue
          if ((timeline.attempt ?? 1) === previousAttempt) {
            const byId = incomingSteps
            for (const step of current.steps) {
              const incoming = byId.get(step.stepId)
              if (!incoming || step.lastEventSequence > incoming.lastEventSequence) byId.set(step.stepId, step)
            }
            timeline = { ...timeline, steps: [...byId.values()].sort((a, b) => a.sequence - b.sequence),
              updatedAt: Math.max(current.updatedAt, timeline.updatedAt) }
          }
        }
        if (current && timelinesEqual(current, timeline)) {
          continue
        }
        if (timelineByMessageId === state.timelineByMessageId) {
          timelineByMessageId = { ...timelineByMessageId }
        }
        timelineByMessageId[message.id] = timeline
      }
      return timelineByMessageId === state.timelineByMessageId && activeTimelineByThread === state.activeTimelineByThread
        ? state : { timelineByMessageId, activeTimelineByThread }
    }),
}))
