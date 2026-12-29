/** 作品卡片：书本封面、标题、集数和更新时间。版式参考 mina `ScriptListPage` 的 `ScriptCard`。 */
import { useCallback } from 'react'
import type { ScriptSummary } from '@hua/playbooks/types'
import { ProjectCard, ProjectTime } from '@hua/ui-kit/client'
import { computeBookCompletedStages } from './domain.ts'
import { formatMessage, type TranslateFn } from './locales.ts'
import { PlaybookBookCover } from './PlaybookBookCover.tsx'
import { WorkActions } from './WorkActions.tsx'
import type { PlaybooksActions } from './queries.ts'

/** Props for `ScriptCard`. */
export interface ScriptCardProps {
  readonly actions: PlaybooksActions
  readonly script: ScriptSummary
  readonly workspaceTitle?: string | undefined
  readonly onOpen: (script: ScriptSummary) => void
  readonly t: TranslateFn
}

/**
 * @param props - Summary and open callback.
 * @returns One card of the script grid.
 */
export function ScriptCard({ actions, script, onOpen, t, workspaceTitle }: ScriptCardProps) {
  const open = useCallback(() => { onOpen(script) }, [onOpen, script])
  return <ProjectCard name={script.title} title={[script.title, script.excerpt].filter(Boolean).join(' · ')}
    aria-label={formatMessage(t('openScriptLabel'), { title: script.title })}
    data-testid={`playbook-script-card-${script.id}`} onClick={open}
    cover={<PlaybookBookCover completedStages={computeBookCompletedStages(script.progress)} t={t} />}
    meta={<>
      {workspaceTitle && <><span title={workspaceTitle}>{workspaceTitle}</span> · </>}
      {script.episodeCount !== null && <>{formatMessage(t('episodeTotal'), { count: script.episodeCount })} · </>}
      <ProjectTime updatedAt={script.updatedAt} t={t} />
    </>}
    actions={<WorkActions actions={actions} script={script} t={t} />} />
}
