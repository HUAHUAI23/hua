import * as uiMessages from '@mina/i18n/messages'
import { Button } from '@mina/ui/components/button'
import type { useScriptChecks } from '../hooks/use-screenwriting'

/** Only interrupted drafts and delivery errors; active progress lives in the conversation process. */
export function ScriptIntegrityPanel({ checks, busy, onLocate, locale }: {
  checks: ReturnType<typeof useScriptChecks>
  locale: 'en' | 'zh-Hans'
  busy: boolean
  onLocate: (documentId: string, sectionId?: string) => void
}) {
  const state = checks.query.data
  const failures = state?.current?.results.filter(result => result.origin === 'system' && ['fail', 'error'].includes(result.status)) ?? []
  const tasks = state?.round?.status === 'active' || state?.round?.candidate?.status === 'proposed' ? [] : state?.round?.targetTasks ?? []
  if (!failures.length && !tasks.length) return null
  return <div className="grid gap-2 text-xs">
    {!!tasks.length && <details className="rounded-md border border-border p-3">
      <summary className="cursor-pointer text-foreground">
        {uiMessages.ui_drafts_retained_after_interruption_complete({ value1: tasks.filter(task => task.status === 'complete').length }, { locale })}
      </summary>
      <p className="my-2 text-muted-foreground">{uiMessages.ui_generated_text_is_retained_retry_reuses_complete_drafts_with({}, { locale })}</p>
      {tasks.map(task => <details key={task.id} className="mt-2 border-t border-border pt-2">
        <summary className="cursor-pointer">{task.episodeNumber ? (uiMessages.ui_episode({ value1: task.episodeNumber }, { locale })) : (uiMessages.ui_step_draft({}, { locale }))}
          {' · '}{task.status === 'running' && state?.round?.status !== 'active' ? (uiMessages.ui_interrupted_text_retained({}, { locale })) : ({ running: uiMessages.ui_draft_status_running({}, { locale }), complete: uiMessages.ui_draft_status_complete({}, { locale }), failed: uiMessages.ui_draft_status_failed({}, { locale }) })[task.status]}
          {task.reusedFromId ? (uiMessages.ui_reused_2({}, { locale })) : ''}</summary>
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words py-2 font-sans text-foreground-secondary">{task.content}</pre>
      </details>)}
    </details>}
    <div className="flex flex-wrap items-center gap-2 text-destructive">
    {failures.map(result => <Button key={result.checkId} size="sm" variant="outline" disabled={busy || !result.location.documentId}
      onClick={() => result.location.documentId && onLocate(result.location.documentId, result.location.sectionId)}>
      {uiMessages.ui_review_incomplete_step_document({}, { locale })}
    </Button>)}
    </div>
  </div>
}
