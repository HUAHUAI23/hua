/** 卡片只打开原会话的拆解，不创建会话或选择另一份分镜。 */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { MediaObjectIdSchema } from '@hua/contracts'
import type { BriefEdit, ReferenceBrief, Snapshot } from '@hua/reference-video-local/types'
import { Button, CloseButton } from '@hua/ui-kit/client'
import { mediaOriginalUrl } from '@hua/ui-media/client'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Connection, PanelActions } from './actions.ts'
import type { CompileTarget } from './compile.tsx'
import { Editor, type DraftCache } from './editor.tsx'
import css from './card.module.css'

type Copy = Pick<PropsLocale<'huaReference'>, 't'>
type BriefDraft = { base: ReferenceBrief; edit: BriefEdit }
export type Target = CompileTarget & { session: string; id: string; drafts: DraftCache; brief?: BriefDraft; leave?: () => boolean }
type Props = Copy & { actions: PanelActions; target: Target; close?: () => void }
const layers = ['style', 'camera', 'structure', 'narrative', 'cast'] as const
const fields = ['cast', 'style', 'structure', 'narrative'] as const

export function ReferencePanel({ actions, target, t, close }: Props) {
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
    const opening = new AbortController()
    let active: Connection | undefined
    setConnection(undefined)
    setFailure(false)
    void actions.canvases().then(async items => {
      if (closed) return
      const item = items.find(row => row.sessionId === target.session)
      if (!item) { setFailure(true); return }
      active = await actions.connect(item.id, target.session, opening.signal)
      if (isClosed()) active.release()
      else setConnection(active)
    }).catch(() => { if (!closed) setFailure(true) })
    return () => { closed = true; opening.abort(); active?.release() }
  }, [actions, epoch, target])

  const leave = useCallback(() => {
    if (target.brief && !window.confirm(t('discard'))) return false
    if (target.leave?.() === false) return false
    delete target.brief
    return true
  }, [target, t])
  const reload = useCallback(() => { if (leave()) refresh(n => n + 1) }, [leave])
  const dismiss = useCallback(() => { if (leave()) close?.() }, [close, leave])
  return <section className={css.panel} aria-label={t('reference_read')}>
    <header className={css.row}>
      <h2>{t('reference_read')}</h2>
      <Button onClick={reload}>{t('refresh')}</Button>
      {close && <CloseButton label={t('close')} onClick={dismiss} />}
    </header>
    {failure && <p role="alert">{t('connectError')}</p>}
    {!failure && !connection && <p role="status">{t('loading')}</p>}
    {connection && <Breakdown api={connection} t={t} target={target} />}
  </section>
}

type State = { title: string; mediaId: string; durationMs: number; snapshot: Snapshot; brief: ReferenceBrief }

function Breakdown({ api, target, t }: Copy & { api: Connection; target: Target }) {
  const { id } = target
  const [state, setState] = useState<State>()
  const [offline, disconnect] = useState(false)
  const [error, fail] = useState('')
  const [collapsed, collapse] = useState(false)
  const [cancelling, cancel] = useState(false)
  const player = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function follow() {
      let source: Pick<State, 'title' | 'mediaId' | 'durationMs'> | undefined
      for await (const event of api.watch(signal)) {
        if (signal.aborted) return
        if (!source || event === 'catalog') {
          const catalog = await api.list()
          const binding = catalog.bindings.find(item => item.id === id)
          signal.throwIfAborted()
          if (!binding) { fail(t('connectError')); return }
          const title = catalog.videos.find(item => item.id === binding.mediaId)?.title ?? t('preview')
          source = { title, mediaId: binding.mediaId, durationMs: binding.durationMs }
        }
        const [snapshot, brief] = await Promise.all([api.read(id), api.readBrief(id)])
        signal.throwIfAborted()
        setState({ ...source, snapshot, brief })
      }
    }
    const ended = () => { if (!signal.aborted) disconnect(true) }
    void follow().then(ended, ended)
    return () => { controller.abort() }
  }, [api, id, t])

  const seek = useCallback((time: number) => {
    collapse(false)
    const video = player.current
    if (!video) return
    video.currentTime = time / 1000
    void video.play().catch(() => { fail(t('unavailable')) })
  }, [t])
  if (!state) return offline || error ? <p role="alert">{error || t('offline')}</p> : <p role="status">{t('loading')}</p>
  const { snapshot, brief, mediaId, durationMs, title } = state
  const { run } = snapshot
  const active = !!run && ['queued', 'running', 'cancelling'].includes(run.state)
  const partial = snapshot.unreadableDraft || (run && run.done > 0 && run.state !== 'succeeded')
  return <>
    <div className={css.row}>
      <strong>{title}</strong>
      <small>{durationMs / 1000}s · {t('shotCount', { n: snapshot.shots.length })}</small>
      {run && <span role="status">{t(run.state)} · {t('batches', run)}</span>}
      {active && <button type="button" disabled={cancelling || run.state === 'cancelling'}
        onClick={() => {
          cancel(true)
          void api.cancel(run.id).catch(() => { cancel(false); fail(t('cancelFailed')) })
        }}>{t('cancel')}</button>}
    </div>
    {active && <progress aria-label={t('running')} value={run.done} max={run.total} />}
    <div className={css.player}>
      <video ref={player} hidden={collapsed} controls preload="metadata" aria-label={t('preview')}
        src={mediaOriginalUrl(MediaObjectIdSchema.parse(mediaId))} onError={() => { fail(t('unavailable')) }} />
      <button type="button" aria-expanded={!collapsed} onClick={() => {
        if (!collapsed) player.current?.pause()
        collapse(!collapsed)
      }}>{t(collapsed ? 'expand' : 'collapse')}</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {offline && <p role="alert">{t('offline')}</p>}
    {snapshot.unreadableDraft && <p role="alert">{t('unreadableDraft')}</p>}
    {run?.unknownSpend && <p>{t('unknown')}</p>}
    {snapshot.limitations.map(note => <small key={note}>{note}</small>)}
    {!active && <Brief api={api} target={target} value={brief} t={t} disabled={offline} />}
    <h3>{t('shots')}</h3>
    {partial && snapshot.shots.map((shot, index) => <div key={shot.id} className={css.shot}>
      <button type="button" onClick={() => { seek(shot.startMs) }}>{t('shotNumber', { n: index + 1 })} · {shot.startMs / 1000}–{shot.endMs / 1000}s</button>
      <div>{shot.action}</div>
    </div>)}
    {!snapshot.unreadableDraft && !active && <Editor api={api} id={id} t={t} target={target}
      run={brief.candidateId ?? run?.id ?? ''} disabled={offline}
      hasPreviewShots={!!partial && snapshot.shots.length > 0} seek={seek} />}
    <small>{t('note')}</small>
  </>
}

function editedFields(base: ReferenceBrief, data: ReferenceBrief): BriefDraft | undefined {
  const edit: BriefEdit = { rev: base.rev, ...base.candidateId && { candidateId: base.candidateId } }
  let changed = false
  if (layers.some(key => base.focus.includes(key) !== data.focus.includes(key))) {
    edit.focus = data.focus
    changed = true
  }
  for (const key of [...fields, 'replacements' as const]) {
    if (data[key] === base[key]) continue
    edit[key] = data[key]
    changed = true
  }
  return changed ? { base, edit } : undefined
}

function Brief({ api, value, target, disabled, t }: Copy & {
  api: Connection; value: ReferenceBrief; target: Target; disabled: boolean
}) {
  const [saved, setSaved] = useState({ observed: value, latest: value })
  const [draft, setDraft] = useState(target.brief)
  const [busy, pending] = useState(false)
  const [failed, fail] = useState(false)
  const current = saved.observed === value || saved.latest.rev > value.rev ? saved.latest : value
  const data = draft ? { ...draft.base, ...draft.edit } : current
  const stale = data.rev !== current.rev || data.candidateId !== current.candidateId
  function change(input?: ReferenceBrief, base = draft?.base ?? current) {
    const next = input && editedFields(base, input)
    if (next) target.brief = next
    else delete target.brief
    setDraft(next)
    fail(false)
  }
  async function save() {
    if (!draft || stale) return
    pending(true)
    try {
      setSaved({ observed: value, latest: await api.saveBrief(target.id, draft.edit) })
      change()
    } catch {
      fail(true)
      try { setSaved({ observed: value, latest: await api.readBrief(target.id) }) } catch { fail(true) }
    } finally { pending(false) }
  }
  return <fieldset className={css.editor} disabled={disabled || busy}>
    <legend>{t('focus')}</legend>
    <div className={css.row}>{layers.map(layer => {
      const selected = data.focus.includes(layer)
      return <button type="button" key={layer} aria-pressed={selected} onClick={() => {
        change({ ...data, focus: selected ? data.focus.filter(item => item !== layer) : [...data.focus, layer] })
      }}>{t(layer)}</button>
    })}</div>
    {fields.map(key => <div key={key}>
      <label>{t(key)}<textarea rows={2} maxLength={4000} value={data[key]}
        onChange={event => { change({ ...data, [key]: event.target.value }) }} /></label>
      {key === 'cast' && data.focus.includes('cast') && <label>{t('replacements')}
        <textarea rows={2} maxLength={4000} value={data.replacements}
          onChange={event => { change({ ...data, replacements: event.target.value }) }} /></label>}
    </div>)}
    {failed && <p role="alert">{t('briefError')}</p>}
    {stale && <>
      <div className={css.compare}>{[data, current].map(item => <div key={item === data ? 'local' : 'latest'}>
        <strong>{t(item === data ? 'local' : 'latest')}</strong>
        <p>{item.focus.map(layer => t(layer)).join(' · ')}</p>
        {[...fields, 'replacements' as const].map(key => <p key={key}>{t(key)} · {item[key]}</p>)}
      </div>)}</div>
      <button type="button" onClick={() => { change({ ...current, ...draft?.edit }, current) }}>{t('keepChanges')}</button>
      <button type="button" onClick={() => { change() }}>{t('reload')}</button>
    </>}
    {draft && <button type="button" disabled={stale} onClick={() => void save()}>{t(busy ? 'loading' : 'saveBrief')}</button>}
    {!draft && saved.latest.rev > value.rev && <small role="status">{t('saved')}</small>}
  </fieldset>
}
