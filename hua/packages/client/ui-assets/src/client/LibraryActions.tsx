/** Global original preview, single and batch actions, and removal confirmation. */
import { useCallback, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { CanvasId, NodeId } from '@hua/ids'
import { reserveMediaName, type LibraryMedia } from '@hua/media-store/library-types'
import { AudioPlayer, Button, Dialog, Select } from '@hua/ui-kit/client'
import type { LibraryIds, LibraryNode, LibraryRemoval, LibraryUses } from '../types.ts'
import type { StoryAssetsBoardProps } from './StoryAssetsBoard.tsx'
import { ASSET_MEDIA_ROUTE_PREFIX } from './ref-preview.ts'
import type { ReviewActions } from './ReviewManager.tsx'
import css from './library.module.css'

type Translate = StoryAssetsBoardProps['t']
type Destination = { value: CanvasId; label: string }

/** Effects owned by the active application and the authenticated library remote. */
export interface LibraryActions {
  reviews?: ReviewActions
  currentCanvas(): CanvasId | undefined
  uses(ids: LibraryIds): Promise<LibraryUses>
  remove(items: LibraryRemoval, uses: LibraryUses): Promise<boolean>
  view(canvasId: CanvasId, nodeId?: NodeId): void
  add(canvasId: CanvasId, items: LibraryNode[]): Promise<void>
  reference(item: LibraryNode, canvasId: CanvasId | undefined): Promise<'inserted' | 'unavailable' | 'needsLink'>
  save(item: LibraryMedia, name: string): Promise<boolean>
}

/** Use the dimensions instead of a raw ID for old untitled originals. */
export function mediaTitle(item: LibraryMedia, t: Translate) {
  const size = item.width && item.height ? String(item.width) + ' × ' + String(item.height) : item.mime
  return item.title.trim() || t(item.kind) + ' · ' + size
}

function Original({ item, t }: { item: LibraryMedia; t: Translate }) {
  const [failed, setFailed] = useState(false)
  const src = ASSET_MEDIA_ROUTE_PREFIX + '/' + item.id
  const title = mediaTitle(item, t)
  const fail = useCallback(() => { setFailed(true) }, [])
  if (failed) return <span role="alert">{t('libraryUnavailable')}</span>
  if (item.kind === 'image') return <img alt={title} src={src} onError={fail} />
  if (item.kind === 'audio') return <AudioPlayer title={title} t={t} durationMs={item.durationMs} src={src} onError={fail} />
  return <video controls playsInline aria-label={title} src={src} poster={src + '?v=poster'} onError={fail} />
}

interface Controls {
  readonly items: LibraryMedia[]
  readonly detail: boolean
  readonly library: LibraryActions
  readonly destinations: Destination[]
  readonly t: Translate
  readonly close: () => void
  readonly removed: () => Promise<void>
}

/** Share one action set and one confirmation flow between a single original and a selection. */
export function LibraryControls({ items, detail, library, destinations, t, close, removed }: Controls) {
  const [target, setTarget] = useState(() => library.currentCanvas())
  const canvasId = destinations.find(entry => entry.value === target)?.value
  const targetMissing = target !== undefined && canvasId === undefined
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const item = items[0]
  const ids = items.map(entry => entry.id)
  const usage = useQuery({
    queryKey: ['hua', 'library-uses', ids],
    enabled: detail || confirm,
    queryFn: () => library.uses(ids),
    gcTime: 0,
  })
  const uses = usage.data ?? []
  const source = destinations.find(entry => entry.value === item?.sourceCanvasId)
  const location = uses.find(use => use.canvasId === item?.sourceCanvasId) ?? uses[0]
  const labels = new Map(destinations.map(({ value, label }) => [value, label]))
  const byMedia = Map.groupBy(uses, use => use.mediaId)
  function usedCanvases(id: LibraryMedia['id']) {
    return new Map((byMedia.get(id) ?? []).map(use => [use.canvasId, labels.get(use.canvasId) ?? use.canvasTitle]))
  }
  const date = new Date(item?.createdAt ?? 0)
  const request = useCallback((entry: LibraryMedia) => ({ id: entry.id, title: mediaTitle(entry, t) }), [t])
  const run = useCallback(async (operation: () => Promise<void>) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch {
      setError(t('mediaActionFailed'))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }, [t])
  const save = useCallback(() => {
    void run(async () => {
      const used = new Set<string>()
      const locations = usage.data ?? await library.uses(items.map(entry => entry.id))
      for (const entry of items) {
        const origin = locations.find(use => use.mediaId === entry.id && use.canvasId === entry.sourceCanvasId)
        const title = entry.kind === 'movie' ? entry.title || destinations.find(dest => dest.value === entry.sourceCanvasId)?.label : origin?.nodeTitle
        const name = reserveMediaName(used, title?.trim() || mediaTitle(entry, t), entry.mime)
        try {
          if (!await library.save(entry, name)) return
        } catch {
          setError(t('saveFailed', { name }))
          return
        }
      }
    })
  }, [items, library, run, t, usage.data, destinations])
  const remove = useCallback(() => {
    void run(async () => {
      if (!usage.data || usage.isFetching || usage.isError) return
      let deleted: boolean
      try {
        deleted = await library.remove(items.map(({ id, revision }) => ({ id, revision })), usage.data)
      } catch (error) {
        // A canvas may have become unreadable since the confirmation opened.
        if ((await usage.refetch()).isError) return
        throw error
      }
      if (deleted) await removed()
      else {
        setError(t('changedUses'))
        await usage.refetch()
      }
    })
  }, [items, library, removed, run, t, usage])
  const retry = useCallback(() => { void usage.refetch() }, [usage])
  const cancel = useCallback(() => { setError(''); setConfirm(false) }, [])
  const ask = useCallback(() => { setError(''); setConfirm(true) }, [])
  const change = useCallback((id: string) => {
    const destination = destinations.find(entry => entry.value === id)
    if (!destination) return
    setError('')
    setTarget(destination.value)
  }, [destinations])
  const add = useCallback(() => {
    if (canvasId) void run(() => library.add(canvasId, items.map(request)))
  }, [canvasId, items, library, request, run])
  const reference = useCallback(() => {
    if (item && !targetMissing) void run(async () => {
      const result = await library.reference(request(item), target)
      if (result === 'needsLink') setError(t('linkBeforeReference'))
      if (result === 'unavailable') setError(t('insertError'))
    })
  }, [item, library, request, run, t, target, targetMissing])
  const view = useCallback(() => {
    if (location) library.view(location.canvasId, location.nodeId)
    else if (source) library.view(source.value)
  }, [library, location, source])
  if (!item) return null
  const title = mediaTitle(item, t)
  const status = error && <span role="alert">{error}</span>
  const checkError = usage.isError && <div role="alert">{t('deletionBlocked')}
    <Button variant="ghost" onClick={retry}>{t('retry')}</Button>
  </div>
  const confirmation = confirm && <Dialog t={t} title={t('removeMedia', { count: String(items.length) })}
    description={t('removeHint')} size="sm" busy={busy} onClose={cancel}
    footer={<>
      <Button onClick={cancel} disabled={busy}>{t('cancel')}</Button>
      <Button variant="danger" disabled={!usage.data || usage.isFetching || usage.isError} busy={busy}
        onClick={remove}>{t('delete')}</Button>
    </>}>
    <div className={css.removal}>
      {checkError}
      {usage.isFetching && <span role="status">{t('checkingUses')}</span>}
      {uses.length > 0 && <strong>{t('mediaUsed')}</strong>}
      {items.map(entry => <div key={entry.id}>
        <strong>{mediaTitle(entry, t)}</strong>
        {Array.from(usedCanvases(entry.id), ([id, label]) => <div key={id}>{label}</div>)}
      </div>)}
      {status}
    </div>
  </Dialog>
  const controls = <>
    {!!destinations.length && <div className={css.destination}>
      <Select aria-label={t('destination')} value={canvasId ?? ''} disabled={busy}
        options={canvasId ? destinations : [{ value: '', label: t('chooseCanvas') }, ...destinations]}
        onChange={change} />
    </div>}
    <Button variant="primary" disabled={!canvasId || busy} title={!canvasId ? t('chooseCanvas') : undefined}
      onClick={add}>{t('addMedia')}</Button>
    {detail && <Button disabled={busy || targetMissing} onClick={reference}>{t('referenceAsset')}</Button>}
    <Button disabled={busy} onClick={save}>{t('dshDesktop' in globalThis ? 'saveMedia' : 'libraryDownload')}</Button>
    <Button disabled={busy} variant="danger" onClick={ask}>{t('delete')}</Button>
  </>
  if (!detail) return <>
    <div className={css.batch}>
      <strong>{t('selection', { count: String(items.length) })}</strong>
      {controls}
      <Button variant="ghost" disabled={busy} onClick={close}>{t('clearSelection')}</Button>
      {!confirm && status}
    </div>
    {confirmation}
  </>
  return <>
    <Dialog title={t('mediaDetails')} t={t} onClose={close} busy={busy} footer={<div className={css.actions}>{controls}</div>}>
      <div className={css.detail}>
        <div className={css.original}><Original item={item} t={t} /></div>
        <div className={css.info}>
          <strong>{title}</strong>
          <span>{t(item.kind)} · {t(item.source)} · {item.mime}</span>
          <dl>
            <dt>{t('sourceCanvas')}</dt><dd>{source?.label ?? t('noMetadata')}</dd>
            <dt>{t('mediaTime')}</dt><dd>{date.toLocaleDateString() + ' ' + date.toLocaleTimeString(undefined, { hour12: false })}</dd>
            <dt>{t('mediaModel')}</dt><dd>{item.model || t('noMetadata')}</dd>
            <dt>{t('mediaPrompt')}</dt><dd>{item.prompt || t('noMetadata')}</dd>
          </dl>
          {checkError}
          <Button disabled={(!location && !source) || busy || usage.isPending} title={location ? labels.get(location.canvasId) ?? location.canvasTitle : source?.label} onClick={view}>{t('viewCanvas')}</Button>
          {!confirm && status}
        </div>
      </div>
    </Dialog>
    {confirmation}
  </>
}
