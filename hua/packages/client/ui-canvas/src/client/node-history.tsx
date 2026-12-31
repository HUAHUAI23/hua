/** Task history is local to the selected node. Only the pinned output and prompt are shared. */
import { useEffect, useState } from 'react'
import { CloseButton, VideoPoster } from '@hua/ui-kit/client'
import { IconCheckOutlineRegular, IconCloseOutlineRegular, IconClockOutlineRegular, IconLoadingOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { NodeMediaView, SelectedOutput } from '@hua/contracts'
import type { CanvasId, MediaObjectId } from '@hua/ids'
import type { NodeHistoryItem } from '../types.ts'
import type { CanvasNodeUiProps } from './node-registry.ts'
import type { CanvasGenerationBridge } from './surface.tsx'
import css from './node-history.module.css'

type HistoryProps = Pick<CanvasNodeUiProps, 'node' | 't' | 'urlFor' | 'runtime'> & {
  canvasId: CanvasId
  load: CanvasGenerationBridge['nodeHistory']
  select: (selected: SelectedOutput | null, prompt?: string) => Promise<void>
  close: () => void
  disabled: boolean
}

function historyRows(view: NodeMediaView, tasks: NodeHistoryItem[]) {
  const known = new Set(tasks.map(task => task.taskId))
  const missing = view.versions.filter(version => !known.has(version.taskId)).reverse()
  return [...missing.map(({ taskId }): NodeHistoryItem => ({ taskId, status: 'succeeded', createdAt: 0 })), ...tasks]
}

/** Tasks list images and videos alike, and a thumbnail address covers both kinds. */
function Thumbnail({ mediaId, urlFor, t }: Pick<CanvasNodeUiProps, 'urlFor' | 't'> & {
  mediaId: MediaObjectId
}) {
  const [failed, setFailed] = useState<MediaObjectId>()
  return failed === mediaId ? t('thumbUnavailable') :
    <img loading="lazy" alt="" src={urlFor(mediaId, 'thumb')} onError={() => { setFailed(mediaId) }} />
}

export function NodeHistoryRail({ node, canvasId, t, urlFor, load, runtime, select, close, disabled }: HistoryProps) {
  const [tasks, setTasks] = useState<NodeHistoryItem[]>([])
  const [limit, setLimit] = useState(10)
  const [retry, setRetry] = useState(0)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(Boolean(load))
  const [pending, setPending] = useState(false)
  const [selectionFailed, setSelectionFailed] = useState(false)
  const view = 'mediaView' in node.data ? node.data.mediaView : undefined
  useEffect(() => {
    if (!load) return
    let active = true
    setLoading(true)
    setFailed(false)
    void load(canvasId, node.id).then(items => {
      if (active) setTasks(items)
    }, () => { if (active) setFailed(true) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [load, canvasId, node.id, runtime?.status, runtime?.runId, view?.versions.length, retry])
  if (!view) return null
  const rows = historyRows(view, tasks)
  const following = !view.selected
  async function choose(selected: SelectedOutput | null, prompt?: string) {
    if (disabled || pending) return
    setPending(true)
    setSelectionFailed(false)
    try {
      await select(selected, prompt)
    } catch {
      setSelectionFailed(true)
    } finally {
      setPending(false)
    }
  }
  return <section className={css.history} data-node-history={node.id} aria-label={t('historyTitle')}>
    <header>
      <div><small>{t('versions')}</small><strong>{t('historyTitle')} <span>{rows.length}</span></strong></div>
      <CloseButton label={t('closeHistory')} onClick={close} />
    </header>
    <button type="button" className={css.follow} aria-pressed={following} disabled={pending || disabled} onClick={() => { void choose(null) }}>
      <span>{t(following ? 'effectiveAuto' : 'followLatest')}<small>{t('historyHint')}</small></span>
      {following ? <IconCheckOutlineRegular size={14} /> : <IconClockOutlineRegular size={14} />}
    </button>
    <div className={css.historyList}>
      {selectionFailed && <div role="alert">{t('versionSelectFailed')}</div>}
      {failed && <div role="alert">{t('historyFailed')} <button type="button" onClick={() => { setRetry(retry + 1) }}>{t('retrySync')}</button></div>}
      {!rows.length && !failed && <p>{t(loading ? 'loading' : 'versionEmpty')}</p>}
      {rows.slice(0, limit).map(task => {
        const mediaIds = view.versions.find(version => version.taskId === task.taskId)?.mediaIds ?? []
        const pinned = view.selected?.taskId === task.taskId ? view.selected.index : undefined
        const active = task.status === 'running' || task.status === 'queued' || task.status === 'submitting' || task.status === 'downloading'
        const Icon = task.status === 'succeeded' ? IconCheckOutlineRegular : active ? IconLoadingOutlineRegular : IconCloseOutlineRegular
        const output = (index: number) => {
          const mediaId = mediaIds[index]
          return mediaId && <button key={index} type="button" aria-pressed={index === pinned} disabled={disabled || pending}
            aria-label={`${t('selectVersion')} ${index + 1}`} onClick={() => { void choose({ taskId: task.taskId, index }, task.prompt) }}>
            {node.data.nodeType === 'video_generation'
              ? <VideoPoster src={urlFor(mediaId, 'thumb')} alt={t('thumbUnavailable')} />
              : <Thumbnail mediaId={mediaId} urlFor={urlFor} t={t} />}
          </button>
        }
        return <article key={task.taskId} data-history-task={task.taskId} data-pinned={pinned !== undefined}>
          <header>
            <span><Icon size={12} />{t(task.status === 'failed' ? 'taskError' : task.status)}</span>
            {task.createdAt > 0 && <time dateTime={new Date(task.createdAt).toISOString()}>{new Date(task.createdAt).toLocaleString(document.documentElement.lang || undefined)}</time>}
          </header>
          {task.serviceName && <small data-history-service>{t('generationService')} · {task.cloudService ? t('sourceCloud') : task.serviceName}</small>}
          {task.error && <div role="alert">{task.error}</div>}
          {output(pinned ?? 0)}
          {mediaIds.length > 1 && <div className={css.historyStrip}>{mediaIds.map((_, index) => output(index))}</div>}
        </article>
      })}
      {rows.length > limit && <button type="button" onClick={() => { setLimit(limit + 10) }}>{t('historyMore')}</button>}
    </div>
  </section>
}
