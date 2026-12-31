/** 资产页管理本机备案，原件及画布引用独立保留。 */
import { useCallback, useRef, useState, type MouseEvent } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { IconLayersOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ReviewSummary } from '@hua/media-review/types'
import { Button, ConfirmDeleteDialog, Dialog, EmptyState, reviewFailureText } from '@hua/ui-kit/client'
import type { StoryAssetsBoardProps } from './StoryAssetsBoard.tsx'
import type { LibraryActions } from './LibraryActions.tsx'
import { assetMediaThumbUrl } from './ref-preview.ts'
import css from './library.module.css'

type Translate = StoryAssetsBoardProps['t']

export interface ReviewActions {
  list(): Promise<ReviewSummary[]>
  retry(id: string): Promise<string>
  remove(id: string, remoteDeletion: boolean): Promise<void>
}

const states = {
  pending: 'registrationPending', submitting: 'registrationSubmitting', processing: 'registrationProcessing',
  ready: 'registrationReady', failed: 'registrationFailed', rejected: 'registrationRejected', deleting: 'registrationDeleting',
} as const

function account(item: ReviewSummary, t: Translate) {
  return item.provider + ' · ' + (item.accounts.map(row => row.name + ' (' + row.id.slice(-6) + ')').join(', ') || t('registrationUnlinked'))
}

/** @param props 备案操作与原件的画布使用位置。@returns 从资产页打开的备案列表。 */
export function ReviewManager({ actions, library, t, close }: {
  actions: ReviewActions; library: LibraryActions; t: Translate; close: () => void
}) {
  const [confirm, setConfirm] = useState<ReviewSummary>()
  const lock = useRef(false)
  const query = useQuery({
    queryKey: ['hua', 'media-review'], queryFn: () => actions.list(), refetchInterval: 3000, retry: false,
  })
  const items = query.data ?? []
  const ids = [...new Set(items.map(item => item.mediaId))]
  const locations = useQuery({
    queryKey: ['hua', 'library-uses', ids], enabled: ids.length > 0, queryFn: () => library.uses(ids),
  })
  const mutation = useMutation({
    mutationFn: async ({ item, remove }: { item: ReviewSummary; remove: boolean }) => {
      if (remove) await actions.remove(item.id, item.remoteDeletion)
      else await actions.retry(item.id)
    },
    onSuccess: () => { setConfirm(undefined) },
    onSettled: async (_, error, { item, remove }) => {
      const result = await query.refetch()
      if (error && remove && item.remoteDeletion && result.data?.some(row => row.id === item.id && row.deletionRefusal)) {
        setConfirm(undefined)
        mutation.reset()
      }
      lock.current = false
    },
  })
  const run = useCallback((item: ReviewSummary, remove: boolean) => {
    if (lock.current) return
    lock.current = true
    mutation.mutate({ item, remove })
  }, [mutation])
  const retry = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    const item = items.find(row => row.id === event.currentTarget.value)
    if (item?.canRetry) run(item, false)
  }, [items, run])
  const ask = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    mutation.reset()
    const item = items.find(row => row.id === event.currentTarget.value)
    if (item) setConfirm(event.currentTarget.name === 'local' ? { ...item, remoteDeletion: false } : item)
  }, [items, mutation])
  const refresh = useCallback(() => { void query.refetch() }, [query])
  const cancel = useCallback(() => { setConfirm(undefined); mutation.reset() }, [mutation])
  const accept = useCallback(() => { if (confirm) run(confirm, true) }, [confirm, run])
  if (confirm) return <ConfirmDeleteDialog t={t} title={t('registrationDelete')} confirmLabel={t(!confirm.remoteDeletion ? 'registrationLocalOnly' : confirm.deletionRefusal ? 'registrationRetryDelete' : 'delete')}
    description={t(confirm.remoteDeletion ? 'registrationRemove' : 'registrationLocal', { account: account(confirm, t) })}
    busy={mutation.isPending} error={mutation.isError ? t('registrationError') : undefined}
    onConfirm={accept} onClose={cancel} />
  return <Dialog t={t} title={t('registrations')} description={t('registrationHint')} onClose={close}>
    {query.isError && <div role="alert">{t('libraryError')} <Button onClick={refresh}>{t('retry')}</Button></div>}
    {mutation.isError && <div role="alert">{t('registrationError')}</div>}
    {query.isPending && <div role="status" className={css.grid}><span className={css.frame} /></div>}
    {query.isSuccess && items.length === 0 && <EmptyState icon={<IconLayersOutlineRegular />}
      title={t('registrationEmpty')} description={t('registrationGuide')} />}
    <div className={css.reviews}>
      {items.map(item => {
        const uses = locations.data?.filter(use => use.mediaId === item.mediaId) ?? []
        const terminal = item.state === 'rejected' || item.state === 'failed'
        const failure = item.deletionRefusal
          ? t(item.deletionRefusal === 'auth_failed' ? 'registrationAuth' : 'registrationPermission')
          : item.state === 'deleting'
            ? item.failure && !item.cleanupPaused && t('registrationRetryCleanup')
            : reviewFailureText(item.failure ?? (terminal ? 'unspecified' : undefined), undefined, t)
        const busy = mutation.isPending && mutation.variables.item.id === item.id
        return <article key={item.id} className={css.review}>
          <img src={assetMediaThumbUrl(item.mediaId)} alt="" loading="lazy" />
          <div>
            <strong>{t(item.deletionRefusal ? 'registrationRefused' : states[item.state])}</strong>
            {failure && <div>{failure}</div>}
            <div>{t('registrationAccount')} · {account(item, t)}</div>
            <div>{t('registrationUsage')} · {uses.map(use => use.canvasTitle + ' / ' + use.nodeTitle).join(', ')
              || (locations.isError ? t('usesFailed') : locations.isPending ? t('checkingUses') : t('registrationUnused'))}</div>
            <div>{t('registrationCleanup')} · {item.cleanupAt === null
              ? t('registrationActive', { count: String(item.tasks.length) })
              : item.cleanupPaused ? t('registrationPaused') : new Date(item.cleanupAt).toLocaleString()}</div>
          </div>
          <div className={css.reviewActions}>
            {item.canRetry && <Button disabled={mutation.isPending} busy={busy} value={item.id} onClick={retry}>{t('retry')}</Button>}
            {item.remoteDeletion && <Button variant="ghost" disabled={!item.canDelete || mutation.isPending}
              value={item.id} onClick={ask}>{t(item.deletionRefusal ? 'registrationRetryDelete' : 'delete')}</Button>}
            {(!item.remoteDeletion || item.deletionRefusal) && <Button variant="ghost" disabled={!item.canDelete || mutation.isPending}
              name="local" value={item.id} onClick={ask}>{t('registrationLocalOnly')}</Button>}
          </div>
        </article>
      })}
    </div>
  </Dialog>
}
