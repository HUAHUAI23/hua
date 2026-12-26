/** 参考片面板。重连和重新打开都以 Host 快照为准。 */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { MediaObjectIdSchema } from '@hua/contracts'
import type { CanvasId } from '@hua/ids'
import type { Catalog, Offer, Selection, Snapshot } from '@hua/reference-video-local/types'
import { mediaOriginalUrl } from '@hua/ui-media/client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { unpricedModel, type Connection, type PanelActions } from './actions.ts'
import { Editor, type DraftCache } from './editor.tsx'
import css from './card.module.css'

type Copy = Pick<PropsLocale<'huaReference'>, 't'>
type Target = { session?: string; id?: string; canvas?: CanvasId; drafts?: DraftCache; leave?: () => boolean }
type Props = Copy & { actions: PanelActions; target: Target }

export function ReferencePanel({ actions, target, t }: Props) {
  target.drafts ??= new Map()
  const [choices, setChoices] = useState<Awaited<ReturnType<PanelActions['canvases']>>>([])
  const [canvas, setCanvas] = useState(target.canvas)
  const [connection, setConnection] = useState<Connection>()
  const [failure, setFailure] = useState(false)
  const [epoch, refresh] = useState(0)
  useEffect(() => {
    const release = actions.reset(() => { refresh(n => n + 1) })
    return () => { release() }
  }, [actions])
  useEffect(() => {
    let closed = false
    const isClosed = () => closed
    let active: Connection | undefined
    setConnection(undefined)
    setFailure(false)
    void actions.canvases().then(async items => {
      if (isClosed()) return
      setChoices(items)
      const item = items.find(row => target.session ? row.sessionId === target.session : row.id === target.canvas)
      const id = item?.id ?? (target.session ? undefined : items[0]?.id)
      if (!id) { setFailure(true); return }
      target.canvas = id
      setCanvas(id)
      active = await actions.connect(id)
      if (isClosed()) active.release()
      else setConnection(active)
    }).catch(() => { if (!closed) setFailure(true) })
    return () => { closed = true; active?.release() }
  }, [actions, epoch, target])
  return <main className={css.panel}>
    <header className={css.row}><h2>{t('reference_read')}</h2>
      <select aria-label={t('canvas')} value={canvas ?? ''} onChange={event => {
        const next = choices.find(item => item.id === event.target.value)
        if (!next || target.leave?.() === false) return
        delete target.session
        delete target.id
        target.canvas = next.id
        refresh(n => n + 1)
      }}>{choices.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select>
      <button type="button" onClick={() => { if (target.leave?.() !== false) refresh(n => n + 1) }}>{t('refresh')}</button>
    </header>
    {failure ? <p role="alert">{t('connectError')}</p> : connection
      ? <Library api={connection} t={t} target={target} /> : <p role="status">{t('loading')}</p>}
  </main>
}

function Library({ api, target, t }: Copy & { api: Connection; target: Target }) {
  const [revision, invalidate] = useState(0)
  const [disconnected, setDisconnected] = useState(false)
  const [catalog, setCatalog] = useState<Catalog>()
  const [id, select] = useState(target.id)
  const [media, setMedia] = useState('')
  const [doc, setDoc] = useState('')
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const choose = (value: string) => { if (value === target.id || target.leave?.() === false) return; target.id = value; select(value) }
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function follow() {
      for await (const event of api.watch(signal)) {
        if (signal.aborted) return
        if (event === 'catalog') {
          const value = await api.list()
          signal.throwIfAborted()
          setCatalog(value)
          if (!target.id && value.bindings[0]) choose(value.bindings[0].id)
        }
        invalidate(n => n + 1)
      }
    }
    const ended = () => { if (!signal.aborted) setDisconnected(true) }
    void follow().then(ended, ended)
    return () => { controller.abort() }
  }, [api])
  async function update(file?: File) {
    setBusy(true)
    setError(false)
    try {
      const result = file ? await api.upload(file) : await api.attach(media, doc, title.trim())
      setCatalog(await api.list())
      if (file) setMedia(result)
      else choose(result)
    } catch { setError(true) } finally { setBusy(false) }
  }
  const binding = catalog?.bindings.find(item => item.id === id)
  return <>
    {disconnected && <p role="alert">{t('offline')}</p>}
    {error && <p role="alert">{t('bindError')}</p>}
    {catalog && <>
      <details open={!binding} className={css.card}>
        <summary>{t('bind')}</summary>
        <fieldset disabled={busy} className={css.row}>
          <label>{t('import')}<input type="file" accept="video/*" onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void update(file)
          }} /></label>
          <select aria-label={t('media')} value={media} onChange={event => { setMedia(event.target.value) }}>
            <option value="">{t('media')}</option>
            {catalog.videos.map(item => <option key={item.id} value={item.id}>{item.title} · {item.id.slice(-6)}</option>)}
          </select>
          <select aria-label={t('document')} value={doc} onChange={event => { setDoc(event.target.value) }}>
            <option value="">{t('newDoc')}</option>
            {catalog.documents.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>
          {!doc && <input value={title} aria-label={t('document')} placeholder={t('document')} onChange={event => { setTitle(event.target.value) }} />}
          <button type="button" disabled={!media || (!doc && !title.trim())} onClick={() => void update()}>{t(busy ? 'loading' : 'attach')}</button>
        </fieldset>
      </details>
      <nav className={css.row}>{catalog.bindings.map(item =>
        <button type="button" key={item.id} aria-pressed={item.id === id} onClick={() => { choose(item.id) }}>
          {catalog.documents.find(d => d.id === item.documentId)?.title} · {catalog.videos.find(v => v.id === item.mediaId)?.title ?? item.mediaId}
        </button>)}</nav>
      {binding ? <Analysis target={target} revision={revision} disconnected={disconnected} key={binding.id} api={api} t={t} binding={binding} models={catalog.models} /> : <p>{t('noSources')}</p>}
    </>}
  </>
}

type AnalysisProps = Copy & { target: Target; revision: number; disconnected: boolean; api: Connection; binding: Catalog['bindings'][number]; models: string[] }

function Analysis({ target, revision, disconnected, api, binding, models, t }: AnalysisProps) {
  const { id, mediaId, durationMs } = binding
  const video = useRef<HTMLVideoElement>(null)
  const locate = useCallback((ms: number) => {
    if (video.current) { video.current.pause(); video.current.currentTime = ms / 1000 }
  }, [])
  const [start, setStart] = useState(0)
  const [end, setEnd] = useState(durationMs)
  const [sample, setSample] = useState<Selection>()
  const [model, setModel] = useState(models[0] ?? '')
  const [preview, setPreview] = useState<Pick<Offer, 'summary' | 'frameCount'>>()
  const [cancelling, setCancelling] = useState(false)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [offline, setOffline] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [unpriced, setUnpriced] = useState<string>()
  const [epoch, refresh] = useState(0)
  useEffect(() => {
    let closed = false
    async function read() {
      try {
        const next = await api.read(id)
        if (closed) return
        setOffline(false)
        setSnapshot(old => old?.run && old.run.id === next.run?.id && old.run.seq > next.run.seq ? old : next)
      } catch { if (!closed) setOffline(true) }
    }
    void read()
    return () => { closed = true }
  }, [api, id, epoch, revision])
  const run = snapshot?.run
  const showPreview = Boolean(snapshot?.shots.length && (snapshot.unreadableDraft ||
    (run && run.state !== 'succeeded' && run.done > 0)))
  const active = run && ['queued', 'running', 'cancelling'].includes(run.state)
  const valid = Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 && end > start && end <= durationMs
  function seek(ms: number) {
    if (video.current) video.current.currentTime = ms / 1000
  }
  async function perform(action: () => Promise<void>, pending = setBusy) {
    pending(true)
    setError('')
    setUnpriced(undefined)
    try { await action() } catch (cause) {
      const missing = unpricedModel(cause)
      if (missing !== undefined) setUnpriced(missing)
      else setError(t('operationError') + (cause instanceof Error && /^HUA_REF_\w+$/.test(cause.message) ? ' ' + cause.message : ''))
    } finally {
      pending(false)
      refresh(n => n + 1)
    }
  }
  async function prepare(selection: Selection, selected: string) {
    setPreview(undefined)
    if (!selected) return
    const { summary, frameCount } = await api.estimate({ referenceId: id, sampleId: selection.sampleId, model: selected })
    setPreview({ summary, frameCount })
  }
  const proposal = sample && { referenceId: id, sampleId: sample.sampleId, model }
  async function analyze() {
    if (!proposal || !preview) return
    try {
      const latest = await api.estimate(proposal)
      const { summary, frameCount } = latest
      if (summary !== preview.summary || frameCount !== preview.frameCount) {
        setPreview({ summary, frameCount })
        setError(t('scopeChanged'))
        return
      }
      await api.analyze(proposal, latest)
    } catch (cause) {
      setPreview(undefined)
      throw cause
    }
  }
  return <section className={css.card}>
    <video ref={video} controls preload="metadata" aria-label={t('preview')} src={mediaOriginalUrl(MediaObjectIdSchema.parse(mediaId))}
      onError={() => { setError(t('unavailable')) }}
      onPlay={event => {
        const ms = event.currentTarget.currentTime * 1000
        if (valid && (ms < start || ms >= end)) seek(start)
      }}
      onTimeUpdate={event => {
        const player = event.currentTarget
        if (!player.paused && valid && player.currentTime * 1000 >= end) { player.pause(); seek(start) }
      }} />
    <fieldset disabled={busy || active} className={css.row}>
      {(['startMs', 'endMs'] as const).map(key => <label key={key}>{t(key)} (ms)
        <input type="number" min={0} max={durationMs} value={Number.isNaN(key === 'startMs' ? start : end) ? '' : key === 'startMs' ? start : end} onChange={event => {
          const value = event.target.valueAsNumber
          setPreview(undefined)
          setSample(undefined)
          if (key === 'startMs') { setStart(value); if (value >= 0 && value < durationMs) seek(value) }
          else setEnd(value)
        }} /></label>)}
      <button type="button" disabled={!valid} onClick={() => void perform(async () => {
        setPreview(undefined)
        setSample(undefined)
        const selection = await api.sample(id, start, end)
        setSample(selection)
        await prepare(selection, model)
      })}>{t('reference_sample')}</button>
    </fieldset>
    {!valid && <p role="alert">{t('rangeError')}</p>}
    {busy && <progress aria-label={t('loading')} />}
    {error && <p role="alert">{error}</p>}
    {unpriced && <div className={css.row} role="alert">
      <span>{t('priceMissing', { model: unpriced.slice(unpriced.indexOf('/') + 1) })}</span>
      <button type="button" onClick={() => { api.openModelPrice(unpriced) }}>{t('priceSettings')}</button>
    </div>}
    {snapshot?.unreadableDraft && <p role="alert">{t('unreadableDraft')}</p>}
    {offline && <p role="alert">{t('offline')}</p>}
    {sample && proposal && <>
      <div className={css.row}>{sample.times.map(ms =>
        <button type="button" key={ms} onClick={() => { seek(ms) }}>{ms / 1000}s</button>)}</div>
      <small>{sample.limitations.join(' · ')}</small>
      {models.length ? <fieldset className={css.row} disabled={busy || active || offline || disconnected || !snapshot}>
        <select aria-label={t('model')} value={model} onChange={event => {
          const selected = event.target.value
          setModel(selected)
          void perform(() => prepare(sample, selected))
        }}>
          {models.map(name => <option key={name}>{name}</option>)}
        </select>
        {!preview && !busy && <button type="button" onClick={() => void perform(() => prepare(sample, model))}>{t('retry')}</button>}
        {preview && <>
          <p>{t('purpose')} · {preview.summary} · {t('frames', { n: preview.frameCount })}</p>
          <button type="button" onClick={() => void perform(analyze)}>{t('analyze')}</button>
        </>}
      </fieldset> : <small>{t('noModel')}</small>}
    </>}
    {run && <div className={css.row} role="status">
      <strong>{t(run.state)} · {t('batches', { done: run.done, total: run.total })}</strong>
      {active && <button type="button" disabled={cancelling || run.state === 'cancelling'}
        onClick={() => void perform(() => api.cancel(run.id), setCancelling)}>{t('cancel')}</button>}
      {run.error && <p>{run.error} · {t('operationError')}</p>}
      {run.unknownSpend && <p>{t('unknown')}</p>}
    </div>}
    {snapshot?.limitations.map(note => <small key={note}>{note}</small>)}
    {snapshot && !snapshot.unreadableDraft && <Editor api={api} id={id} t={t} target={target}
      run={run?.state === 'succeeded' ? run.id : ''} disabled={offline || disconnected}
      hasPreviewShots={showPreview} seek={locate} />}
    {showPreview && snapshot?.shots.map(shot => <div key={shot.id} className={css.shot}>
      <button type="button" onClick={() => { locate(shot.startMs) }}>{shot.id} · {shot.startMs / 1000}–{shot.endMs / 1000}s</button>
      <div>{shot.action}</div>
    </div>)}
  </section>
}
