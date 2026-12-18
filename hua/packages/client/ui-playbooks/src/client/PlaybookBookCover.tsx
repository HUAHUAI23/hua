/** Book-geometry cover preview adapted from mina `ScriptBookGeometry` for script cards. */
import { formatMessage, type TranslateFn } from './locales.ts'
import styles from './playbooks.module.css'

/** Props for `PlaybookBookCover`. */
export interface PlaybookBookCoverProps {
  /** Number of completed progress bars from 0 to 4. */
  readonly completedStages?: number
  /** Whether this cover represents the "create new script" draft card. */
  readonly draft?: boolean
  /** Localized translator. */
  readonly t: TranslateFn
}

const PROGRESS_SLOTS = [1, 2, 3, 4] as const

/**
 * Open-book visual cover expressing an in-progress script or a new script entry.
 * @param props - Cover progress and draft mode.
 * @returns Book cover element.
 */
export function PlaybookBookCover({ completedStages = 0, draft = false, t }: PlaybookBookCoverProps) {
  const clamped = Math.max(0, Math.min(4, Math.floor(completedStages)))
  const label = draft
    ? t('newBookPreview')
    : formatMessage(t('bookPreview'), { completed: clamped })

  return (
    <div
      aria-label={label}
      className={styles.bookCover}
      data-draft={draft ? 'true' : 'false'}
      data-visual="script-book"
      role="img"
    >
      <div aria-hidden="true" className={styles.bookSpread}>
        <span className={draft ? `${styles.bookPageLeft} ${styles.bookPageDraft}` : styles.bookPageLeft}>
          <span className={styles.bookLineFull} />
          <span className={styles.bookLineShort} />
          <span className={styles.bookLineMid} />
        </span>
        <span className={draft ? `${styles.bookPageRight} ${styles.bookPageDraft}` : styles.bookPageRight}>
          <span className={styles.bookLineFull} />
          <span className={styles.bookLineShortRight} />
          <span className={styles.bookLineMid} />
        </span>
        <span className={styles.bookSpine} />
        {draft ? (
          <span className={styles.bookDraftBadge}>
            <span className={styles.bookDraftPlus}>+</span>
          </span>
        ) : null}
      </div>
      {!draft ? (
        <div aria-hidden="true" className={styles.bookProgressRow}>
          {PROGRESS_SLOTS.map(slot => (
            <span
              key={slot}
              className={slot <= clamped ? `${styles.bookProgressBar} ${styles.bookProgressBarActive}` : styles.bookProgressBar}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}
