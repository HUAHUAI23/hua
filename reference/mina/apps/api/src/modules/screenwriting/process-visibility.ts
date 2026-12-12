import { isPromptDetailsVisible } from '@mina/contracts/modules/market'
import type { ScriptRunEvent, ScriptStepRun, ScriptSessionMessage } from '@mina/contracts/modules/screenwriting'
import { ScriptContextMissSchema, ScriptContextUseSchema, ScriptLiveTextSchema, ScriptRunEventSchema } from '@mina/contracts/modules/screenwriting'
import { ModelCallProgressSchema } from '@mina/contracts/schemas/model-call'

export const canViewScriptProcess = (run: ScriptStepRun | undefined, isAdmin: boolean): boolean =>
  isAdmin || isPromptDetailsVisible(run?.promptSource)

export const projectScriptStep = (run: ScriptStepRun, isAdmin: boolean): ScriptStepRun => {
  if (canViewScriptProcess(run, isAdmin)) return { ...run, detailsVisible: true }
  return {
    id: run.id, accountId: run.accountId, stageRunId: run.stageRunId, stage: run.stage, step: run.step,
    cursorFrom: run.cursorFrom, cursorTo: run.cursorTo, attempt: run.attempt, status: run.status,
    startedAt: run.startedAt, ...(run.finishedAt ? { finishedAt: run.finishedAt } : {}),
    ...(run.errorCode === 'SCRIPT_STEP_CANCELLED' ? { errorCode: run.errorCode } : {}),
    // What the turn cost belongs to the author, even when the method behind it stays hidden.
    ...(run.promptTokens !== undefined ? { promptTokens: run.promptTokens } : {}),
    ...(run.completionTokens !== undefined ? { completionTokens: run.completionTokens } : {}),
    ...(run.cachedTokens !== undefined ? { cachedTokens: run.cachedTokens } : {}),
    // A hidden method stays hidden: no module names and no routing verdicts, only that the step ran.
    moduleKeys: [], moduleCount: run.moduleKeys.length, moduleFingerprints: {}, violations: [], detailsVisible: false,
  }
}

/** Creative replies are user-facing output, independent of permission to inspect method internals. */
export const projectScriptMessage = (message: ScriptSessionMessage, detailsVisible: boolean): ScriptSessionMessage => {
  if (message.body.type !== 'step_report' || detailsVisible) return message
  return { ...message, body: { ...message.body, moduleKeys: [],
    sections: message.body.sections.filter(section => section.id === 'assistant_reply') } }
}

const phases = new Set(['model_progress', 'generating', 'validating', 'routing_started', 'routing_completed', 'routing_failed', 'target_started', 'target_completed', 'target_failed', 'reply_started', 'reply_completed', 'reply_failed', 'cast_started', 'cast_completed', 'cast_failed', 'cast_obsolete'])

export const projectScriptEvent = (event: ScriptRunEvent, visible: boolean): ScriptRunEvent => {
  if (visible) return { ...event, payload: { ...event.payload, detailsVisible: true } }
  // The manuscript being written is the author's own text, whatever the method behind it hides.
  const liveText = ScriptLiveTextSchema.safeParse(event.payload)
  if (liveText.success) return { ...event, payload: { ...liveText.data, detailsVisible: false } }
  const payload: ScriptRunEvent['payload'] = { detailsVisible: false }
  const progress = ModelCallProgressSchema.safeParse(event.payload)
  if (progress.success) Object.assign(payload, progress.data)
  for (const key of ['stepRunId', 'stage', 'step', 'stepTitle']) {
    const value = event.payload[key]
    if (typeof value === 'string' || typeof value === 'number') payload[key] = value
  }
  if (typeof event.payload.phase === 'string' && phases.has(event.payload.phase)) payload.phase = event.payload.phase
  if (Array.isArray(event.payload.contextSources)) payload.contextSources = event.payload.contextSources.slice(0, 100).flatMap(source => {
    const parsed = ScriptContextUseSchema.safeParse(source)
    return parsed.success ? [parsed.data] : []
  })
  // Which of the author's own manuscripts were not there to read is theirs to see, whatever the method hides.
  if (Array.isArray(event.payload.contextMisses)) payload.contextMisses = event.payload.contextMisses.slice(0, 100).flatMap(miss => {
    const parsed = ScriptContextMissSchema.safeParse(miss)
    return parsed.success ? [parsed.data] : []
  })
  return { ...event, payload }
}

/** Step provenance is immutable; cache it across progress events, including socket replay. */
export const createScriptEventProjector = (isAdmin: boolean, canViewStep: (id: string) => Promise<boolean>) => {
  const permissions = new Map<string, Promise<boolean>>()
  const project = async (event: ScriptRunEvent): Promise<ScriptRunEvent> => {
    if (event.type === 'stream.reset') {
      const rows = Array.isArray(event.payload.events) ? event.payload.events.slice(-300) : []
      const events = rows.flatMap(row => {
        const parsed = ScriptRunEventSchema.safeParse(row)
        return parsed.success && parsed.data.type !== 'stream.reset' && parsed.data.scriptId === event.scriptId ? [parsed.data] : []
      })
      return { ...event, payload: { streamEpoch: event.payload.streamEpoch, replayFloor: event.payload.replayFloor,
        events: await Promise.all(events.map(project)) } }
    }
    if (isAdmin) return projectScriptEvent(event, true)
    const id = event.payload.stepRunId
    if (typeof id !== 'string') return projectScriptEvent(event, false)
    let permission = permissions.get(id)
    if (!permission) {
      permission = canViewStep(id).catch(() => false)
      permissions.set(id, permission)
      if (permissions.size > 256) permissions.delete(permissions.keys().next().value!)
    }
    return projectScriptEvent(event, await permission)
  }
  return project
}
