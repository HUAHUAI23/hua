/** 作品卡片：书本封面、标题、一句简介、集数和更新时间。版式参考 mina `ScriptListPage` 的 `ScriptCard`。 */
import type { ScriptSummary } from '@hua/playbooks/types'
import { computeBookCompletedStages, formatUpdatedAt } from './domain.ts'
import { formatMessage, type TranslateFn } from './locales.ts'
import { PlaybookBookCover } from './PlaybookBookCover.tsx'
import { WorkActions } from './WorkActions.tsx'
import type { PlaybooksActions } from './queries.ts'
import styles from './playbooks.module.css'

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
  return (
    <article className={styles.scriptCard}>
      <button
        aria-label={formatMessage(t('openScriptLabel'), { title: script.title })}
        className={styles.scriptCardButton}
        data-testid={`playbook-script-card-${script.id}`}
        onClick={() => { onOpen(script) }}
        type="button"
      >
        <PlaybookBookCover completedStages={computeBookCompletedStages(script.progress)} t={t} />
        <span className={styles.scriptCardBody}>
          <span className={styles.scriptCardTitle}>{script.title}</span>
          {workspaceTitle && <span className={styles.scriptCardExcerpt} title={workspaceTitle}>{workspaceTitle}</span>}
          <span className={styles.scriptCardExcerpt}>{script.excerpt}</span>
          <span className={styles.scriptCardMeta}>
            {script.episodeCount !== null && <span>{formatMessage(t('episodeTotal'), { count: script.episodeCount })}</span>}
            <time dateTime={new Date(script.updatedAt).toISOString()}>
              {formatUpdatedAt(script.updatedAt, Date.now(), t('localeTag'))}
            </time>
          </span>
        </span>
      </button>
      <WorkActions actions={actions} script={script} t={t} />
    </article>
  )
}
