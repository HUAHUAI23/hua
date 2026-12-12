import { Link } from '@tanstack/react-router'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../app/i18n-provider'
import { stageActionErrorText, stageActionRecovery } from '../domain/stage-action-error'

/** Open settings separately so the author's draft and place in the studio stay intact. */
export function StageActionError({ error, className = '', prominentRecovery = false }: { error: unknown; className?: string; prominentRecovery?: boolean }) {
  const m = useMessages()
  const recovery = stageActionRecovery(error)
  return <span role="alert" className={`inline-flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-5 text-destructive ${className}`}>
    <span className="min-w-0 break-words">{stageActionErrorText(error, m)}</span>
    {recovery ? <Button asChild size="xs" variant={prominentRecovery ? 'default' : 'link'} className={prominentRecovery ? 'shrink-0' : 'h-auto shrink-0 p-0'}><Link to={recovery === 'connection' ? '/account/ai-credentials' : '/account/agent'} target="_blank" rel="noopener noreferrer">
      {recovery === 'connection' ? m.studio_configure_connection() : m.model_defaults_open_preferences()}
    </Link></Button> : null}
  </span>
}
