/** 集中剧本工作台的系统消息、步骤导航与操作可见性投影。 */
import type { ScriptStageRunStatus,ScriptStageSummary, ScriptDocumentSummary } from '@mina/contracts/modules/screenwriting'

import type { useMessages } from '../../../app/i18n-provider'

export type ScriptStepState = 'done' | 'current' | 'pending'

export interface ScriptStepRailItem {
  no: number
  state: ScriptStepState
  title: string
  readable?: boolean
}

/**
 * System records carry a code and a server-composed sentence. The sentence is
 * written in the script's language, which is not necessarily the reader's, so
 * known codes are rendered from the catalog and the sentence is only a fallback
 * for a code this build does not know yet.
 */
export const systemMessageText = (
  m: ReturnType<typeof useMessages>,
  body: { code: string; text: string; params?: Record<string, string | number> | undefined },
): string => {
  if (body.code === 'SCRIPT_AUTO_WRITE_SUMMARY' && body.params) {
    // One line for a whole auto-write run: what it adopted for review, and where and why it stopped.
    const { count = 0, from = 0, to = 0, reason, episode } = body.params
    const written = Number(count) > 0 ? (from === to ? m.script_auto_write_summary_one({ episode: from }) : m.script_auto_write_summary_many({ from, to })) : ''
    const reasons: Record<string, () => string> = { failed: m.script_auto_write_reason_failed, validation: m.script_auto_write_reason_validation,
      upstream: m.script_auto_write_reason_upstream, blocked: m.script_auto_write_reason_blocked, stopped: m.script_auto_write_reason_stopped }
    const stop = reason ? (reason === 'stopped' || !episode ? m.script_auto_write_summary_stopped({ reason: (reasons[String(reason)] ?? reasons.blocked!)() })
      : m.script_auto_write_paused({ episode, reason: (reasons[String(reason)] ?? reasons.blocked!)() })) : ''
    return [written, stop].filter(Boolean).join(' · ') || m.script_auto_write_summary_stopped({ reason: m.script_auto_write_reason_stopped() })
  }
  if (body.code === 'SCRIPT_STEP_AUTO_ADOPTED' && body.params) {
    return m.script_workbench_system_step_auto_adopted({ step: body.params.step ?? '', title: body.params.title ?? '' })
  }
  if (body.code === 'SCRIPT_STAGE_STARTED') {
    return m.script_workbench_system_stage_started({ stage: stageFromText(body.text) })
  }
  if (body.code === 'SCRIPT_STEP_INTERRUPTED') return m.script_workbench_system_step_interrupted()
  return body.text
}

const stageFromText = (text: string): number => Number(text.match(/\d+/)?.[0] ?? 1)

export const stepRailItems = (
  summary: Pick<ScriptStageSummary, 'status' | 'step' | 'steps'> | undefined,
  fallbackSteps: number,
  m: ReturnType<typeof useMessages>,
  view?: { documents: readonly ScriptDocumentSummary[]; episodeId?: string | undefined; inExecutionCursor: boolean },
): ScriptStepRailItem[] => {
  const steps = summary?.steps?.length
    ? summary.steps
    : Array.from({ length: fallbackSteps }, (_, index) => ({
        no: index + 1,
        title: m.script_workbench_step_label({ number: index + 1 }),
      }))
  const current = summary?.step ?? 1
  const finished = summary?.status === 'stage_done'
  return steps.map((step) => {
    const definition = summary?.steps.find(item => item.no === step.no)
    const hasManuscript = view?.documents.some(document => document.episodeId === view.episodeId && document.hasContent
      && (definition?.outputDocumentIds ? definition.outputDocumentIds.includes(document.id) : definition?.outputDocTypes?.includes(document.docType)))
    const state: ScriptStepState = view && !view.inExecutionCursor ? hasManuscript ? 'done' : 'pending'
      : summary?.status === 'needs_rebase' ? 'pending' : finished || step.no < current ? 'done' : step.no === current ? 'current' : 'pending'
    return { no: step.no, state, title: step.title, ...(view ? { readable: Boolean(hasManuscript) || state === 'current' || state === 'done' } : {}) }
  })
}

export const rebaseBlockingStage = (stages: readonly ScriptStageSummary[], stage: number): ScriptStageSummary | undefined => {
  const index = stages.findIndex(item => item.stage === stage)
  if (index < 0 || stages[index]?.status !== 'needs_rebase') return undefined
  return stages.slice(0, index).find(item => item.status !== 'idle' && item.status !== 'stage_done')
}

/** Which single action moves the stage forward from here. */
export type ScriptPrimaryAction = 'start' | 'gate' | 'run' | 'confirm' | 'reopen' | 'none'

export const primaryActionFor = (status: ScriptStageRunStatus): ScriptPrimaryAction => {
  if (status === 'idle') return 'start'
  if (status === 'awaiting_gate') return 'gate'
  if (status === 'running') return 'run'
  if (status === 'awaiting_checkpoint' || status === 'blocked') return 'confirm'
  return 'reopen'
}

/**
 * A note needs a step to attach to: before a step runs it steers that run, and
 * after one delivers it asks for a revision. A stage that has not started, or
 * one still waiting on its episode-count gate, has neither.
 */
export const canSendRevision = (status: ScriptStageRunStatus): boolean =>
  status !== 'idle' && status !== 'awaiting_gate'

/** 文档面板已经承担产出导航时，会话区不再显示重复浮层。 */
export const shouldShowStageOutputs = (input: {
  hasDocument: boolean
  panelClosed: boolean
}): boolean => !input.hasDocument || input.panelClosed

/**
 * The composer is primarily a revision surface, but people naturally paste the
 * checkpoint sentence that the old prompts used to request. Keep this matcher
 * deliberately narrow and route only unambiguous confirmation text to the
 * runtime confirmation action instead of spending another model call.
 */
export const isCheckpointConfirmation = (input: string): boolean => {
  const text = input.trim().replace(/[。.!！?？]+$/g, '').replace(/\s+/g, ' ')
  const compact = text.replace(/\s+/g, '').toLowerCase()
  if (new Set([
    '确认', '确认并继续', '确认进入下一步', '继续', '继续下一步', '进入下一步',
    'confirm', 'confirmandcontinue', 'continue', 'nextstep', 'continuetonextstep',
  ]).has(compact)) return true
  return /^(?:以|按).{1,160}(?:为基线|为准).{0,40}(?:进入|继续)(?:第\s*\d+\s*步|下一步)/.test(text)
    || /^(?:use|keep|take).{1,160}(?:as (?:the )?baseline|as is).{0,60}(?:continue|proceed|move).{0,30}(?:next step|step \d+)/i.test(text)
}
