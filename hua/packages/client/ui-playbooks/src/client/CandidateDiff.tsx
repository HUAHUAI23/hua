/** Read-only comparison of the pending PLY candidate against the adopted DOC version. */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ChainRunId } from '@hua/chains/types'
import type { Checkpoint } from '@hua/playbooks/types'
import { writingTokens, type TranslateFn } from './locales.ts'
import type { PlaybooksActions } from './queries.ts'
import styles from './playbooks.module.css'

function changedLines(before: string, after: string) {
  const a = before.split('\n')
  const b = after.split('\n')
  let start = 0
  while (start < a.length && a[start] === b[start]) start++
  let end = 0
  while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end++
  return [a.slice(start, a.length - end).join('\n'), b.slice(start, b.length - end).join('\n')]
}

/** @param props - Session and candidate of the focused checkpoint.
 * @returns Changed paragraphs, basis versions and actual cost, without any write operation.
 */
export function CandidateDiff({ session, id, saved, actions, t }: {
  session: SessionId
  id: ChainRunId
  saved: Checkpoint | undefined
  actions: Pick<PlaybooksActions, 'readChainOutcome' | 'readDraft'>
  t: TranslateFn
}) {
  const [open, expand] = useState(false)
  const query = useQuery({
    queryKey: ['hua', 'playbooks', 'candidate', session, id, saved?.id],
    enabled: open,
    retry: false,
    queryFn: async () => {
      const result = await actions.readChainOutcome(session, id)
      if (result?.status !== 'succeeded' || result.runId !== id || result.receipts.length
        || result.candidate.chain !== 'screenplay') throw new Error('Candidate unavailable')
      const base = saved ? (await actions.readDraft(saved.documentId, saved.version)).content : ''
      const { content, basisRefs } = result.candidate
      return { usage: result.usage, basisRefs, changes: base === content ? null : changedLines(base, content) }
    },
  })
  const data = query.data
  return <details onToggle={event => { expand(event.currentTarget.open) }}>
    <summary className={styles.detailStepButton}>{t('chainDiff')}</summary>
    {query.isFetching ? <p role="status">{t('detailLoading')}</p> : query.isError
      ? <p role="alert">{t('draftError')} <button type="button" className={styles.secondaryButton}
        onClick={() => { void query.refetch() }}>{t('detailReload')}</button></p>
      : data && <>
        <p>{t('chainReadOnly')} · {data.usage.metrics.unpriced
          ? writingTokens(data.usage.metrics, t)
          : `${t('chainCost')} ${data.usage.amount} ${data.usage.currency}`}</p>
        {data.basisRefs.map(ref => <p key={ref.documentId}>{ref.documentId} · v{ref.version}</p>)}
        {data.changes ? <div className={styles.manuscripts}>
          {saved && <article><strong>{t('chainBefore')} · v{saved.version}</strong><pre><del>{data.changes[0]}</del></pre></article>}
          <article><strong>{t('chainAfter')}</strong><pre><ins>{data.changes[1]}</ins></pre></article>
        </div> : <p>{t('chainSame')}</p>}
      </>}
  </details>
}
