/** Two-version diff viewer supporting unified and split layouts with collapsible unchanged context. */
import { useMemo, useState } from 'react'
import type { TranslateFn } from './ConflictDialog.tsx'
import styles from './documents.module.css'
import {
  buildVersionDiff,
  contextWindowItems,
  type SplitDiffRow,
  type UnifiedDiffRow,
} from './version-diff.ts'

/** Display layout mode for `VersionDiffView`. */
export type VersionDiffLayout = 'unified' | 'split'

/** Props for `VersionDiffView`. */
export interface VersionDiffViewProps {
  readonly baseVersion: number
  readonly targetVersion: number
  readonly beforeContent?: string | undefined
  readonly afterContent?: string | undefined
  readonly isLoading?: boolean | undefined
  readonly errorMessage?: string | undefined
  readonly defaultLayout?: VersionDiffLayout | undefined
  /** The scrollable diff rows, separate from the layout controls. */
  readonly scrollRef?: React.Ref<HTMLDivElement>
  readonly contextMargin?: number | undefined
  readonly t: TranslateFn
  readonly onRetry?: (() => void) | undefined
}

const EXPAND_STEP = 20

function UnifiedRows({ rows, keyPrefix }: { readonly rows: readonly UnifiedDiffRow[]; readonly keyPrefix: string }) {
  return (
    <>
      {rows.map((row, index) => {
        const prefix = row.kind === 'removed' ? '-' : row.kind === 'added' ? '+' : ' '
        const rowClass = row.kind === 'removed'
          ? styles.versionDiffRowRemoved
          : row.kind === 'added'
            ? styles.versionDiffRowAdded
            : styles.versionDiffRowSame
        return (
          <div
            key={`${keyPrefix}-${index}`}
            className={`${styles.versionDiffUnifiedRow ?? ''} ${rowClass ?? ''}`.trim()}
            data-diff-kind={row.kind}
          >
            <span className={styles.versionDiffGutter}>{row.beforeLine ?? ''}</span>
            <span className={styles.versionDiffGutter}>{row.afterLine ?? ''}</span>
            <span className={styles.versionDiffSign}>{prefix}</span>
            <span className={styles.versionDiffCode}>{row.text}</span>
          </div>
        )
      })}
    </>
  )
}

function SplitRows({ rows, keyPrefix }: { readonly rows: readonly SplitDiffRow[]; readonly keyPrefix: string }) {
  return (
    <>
      {rows.map((row, index) => {
        const leftClass = row.before
          ? row.kind === 'removed' || row.kind === 'changed'
            ? styles.versionDiffCellRemoved
            : styles.versionDiffCellSame
          : styles.versionDiffCellEmpty
        const rightClass = row.after
          ? row.kind === 'added' || row.kind === 'changed'
            ? styles.versionDiffCellAdded
            : styles.versionDiffCellSame
          : styles.versionDiffCellEmpty
        return (
          <div
            key={`${keyPrefix}-${index}`}
            className={styles.versionDiffSplitRow}
            data-diff-kind={row.kind}
          >
            <div className={`${styles.versionDiffSplitCell ?? ''} ${leftClass ?? ''}`.trim()}>
              <span className={styles.versionDiffGutter}>{row.before?.number ?? ''}</span>
              <span className={styles.versionDiffCode}>{row.before?.text ?? ''}</span>
            </div>
            <div className={`${styles.versionDiffSplitCell ?? ''} ${rightClass ?? ''}`.trim()}>
              <span className={styles.versionDiffGutter}>{row.after?.number ?? ''}</span>
              <span className={styles.versionDiffCode}>{row.after?.text ?? ''}</span>
            </div>
          </div>
        )
      })}
    </>
  )
}

/**
 * Render a deterministic line-by-line comparison between two document versions.
 * Supports toggling between unified and split layouts and expanding collapsed context gaps.
 * @param props - Base/target version metadata, text contents, loading/error states, and translator.
 * @returns Rendered diff viewer element.
 */
export function VersionDiffView({
  baseVersion,
  targetVersion,
  beforeContent,
  afterContent,
  isLoading = false,
  errorMessage,
  defaultLayout = 'unified',
  contextMargin = 3,
  scrollRef,
  t,
  onRetry,
}: VersionDiffViewProps) {
  const [layout, setLayout] = useState<VersionDiffLayout>(defaultLayout)
  const [expandedBySegment, setExpandedBySegment] = useState<Readonly<Record<string, number>>>({})

  const diff = useMemo(
    () => buildVersionDiff(beforeContent ?? '', afterContent ?? ''),
    [afterContent, beforeContent],
  )

  return (
    <section className={styles.versionDiffSection} data-testid="version-diff-view">
      <div className={styles.versionDiffToolbar}>
        <div className={styles.versionDiffSummary}>
          <span className={styles.versionDiffTitle}>
            {t('diffHeading', { baseVersion, targetVersion })}
          </span>
          {!isLoading && !errorMessage ? (
            <span className={styles.versionDiffStats} data-testid="version-diff-stats">
              <span className={styles.diffStatAdded}>{t('diffStatsAdded', { count: diff.stats.added })}</span>
              <span className={styles.diffStatRemoved}>{t('diffStatsRemoved', { count: diff.stats.removed })}</span>
            </span>
          ) : null}
        </div>

        <div className={styles.versionDiffLayoutGroup} role="group" aria-label={t('diffLayoutLabel')}>
          <button
            type="button"
            className={`${styles.filterTab ?? ''} ${layout === 'unified' ? (styles.filterTabActive ?? '') : ''}`.trim()}
            aria-pressed={layout === 'unified'}
            onClick={() => { setLayout('unified') }}
          >
            {t('diffLayoutUnified')}
          </button>
          <button
            type="button"
            className={`${styles.filterTab ?? ''} ${layout === 'split' ? (styles.filterTabActive ?? '') : ''}`.trim()}
            aria-pressed={layout === 'split'}
            onClick={() => { setLayout('split') }}
          >
            {t('diffLayoutSplit')}
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className={styles.stateBox} role="status" data-testid="version-diff-loading">
          <p className={styles.stateDescription}>{t('diffLoading')}</p>
        </div>
      ) : errorMessage ? (
        <div className={styles.stateBox} role="alert" data-testid="version-diff-error">
          <p className={styles.stateTitle}>{errorMessage}</p>
          {onRetry ? (
            <button type="button" className={styles.secondaryButton} onClick={onRetry}>
              {t('retry')}
            </button>
          ) : null}
        </div>
      ) : !diff.stats.hasChanges ? (
        <div className={styles.stateBox} data-testid="version-diff-empty">
          <p className={styles.stateDescription}>{t('diffNoChanges')}</p>
        </div>
      ) : (
        <div className={styles.versionDiffViewport} ref={scrollRef} data-testid="version-diff-content" data-layout={layout}>
          {layout === 'split' ? (
            <div className={styles.versionDiffSplitHeader}>
              <span>{t('diffBeforeHeading', { version: baseVersion })}</span>
              <span>{t('diffAfterHeading', { version: targetVersion })}</span>
            </div>
          ) : null}

          {diff.segments.map(segment => {
            if (segment.type === 'change') {
              return layout === 'unified'
                ? <UnifiedRows key={segment.id} rows={segment.unifiedRows} keyPrefix={segment.id} />
                : <SplitRows key={segment.id} rows={segment.splitRows} keyPrefix={segment.id} />
            }

            const expandedLines = expandedBySegment[segment.id]
            const windows = contextWindowItems({
              position: segment.position,
              totalLines: segment.unifiedRows.length,
              margin: contextMargin,
              ...(expandedLines !== undefined ? { expandedLines } : {}),
            })

            return (
              <div key={segment.id}>
                {windows.map((window, windowIndex) => {
                  if (window.type === 'gap') {
                    return (
                      <button
                        key={`${segment.id}-gap-${windowIndex}`}
                        type="button"
                        className={styles.versionDiffGapButton}
                        data-testid={`diff-expand-${segment.id}`}
                        onClick={() => {
                          setExpandedBySegment(prev => ({
                            ...prev,
                            [segment.id]: (prev[segment.id] ?? contextMargin * 2) + EXPAND_STEP,
                          }))
                        }}
                      >
                        {t('diffExpandLines', { count: window.count })}
                      </button>
                    )
                  }
                  return layout === 'unified'
                    ? (
                        <UnifiedRows
                          key={`${segment.id}-lines-${windowIndex}`}
                          rows={segment.unifiedRows.slice(window.start, window.end)}
                          keyPrefix={`${segment.id}-${windowIndex}`}
                        />
                      )
                    : (
                        <SplitRows
                          key={`${segment.id}-lines-${windowIndex}`}
                          rows={segment.splitRows.slice(window.start, window.end)}
                          keyPrefix={`${segment.id}-${windowIndex}`}
                        />
                      )
                })}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
