/** 本地修改按顺序提交，拆合后的镜号只取自 Host 预览。 */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { extractReferences, ReferenceTokenSchema } from '@hua/contracts'
import type { Comparison, EditorDraft, PanelEdit } from '@hua/reference-video-local/types'
import { useEffect, useRef, useState } from 'react'
import type { Connection } from './actions.ts'
import { Compile, type CompileTarget } from './compile.tsx'
import css from './card.module.css'

type Shot = EditorDraft['shots'][number]
type Draft = { base: EditorDraft; shots: readonly Shot[]; edits: PanelEdit[] }
export type DraftCache = Map<string, Draft>
type Props = Pick<PropsLocale<'huaReference'>, 't'> & {
  target: CompileTarget & { drafts?: DraftCache; leave?: () => boolean }
  api: Connection
  id: string
  disabled: boolean
  hasPreviewShots: boolean
  run: string
  seek: (ms: number) => void
}

function initial(base: EditorDraft): Draft {
  const runId = base.runId
  return { base, shots: base.shots, edits: runId ? base.shots.map(({ shotId }) => ({ kind: 'adopt', runId, shotId })) : [] }
}

const fields = ['framing', 'camera', 'action', 'transition', 'refs', 'imagePrompt', 'videoPrompt'] as const

type Patch = Extract<PanelEdit, { kind: 'update' }>['fields']

function replaceToken(shot: Shot, from: string, to: string): Patch {
  function replace(text: string) {
    let result = text
    for (const ref of extractReferences(text).reverse()) {
      if (ref.token === from) result = result.slice(0, ref.start) + to + result.slice(ref.end)
    }
    return result
  }
  return {
    refs: shot.refs.map(replace), framing: replace(shot.framing), action: replace(shot.action),
    transition: replace(shot.transition), camera: replace(shot.camera), videoPrompt: replace(shot.videoPrompt),
    ...(shot.imagePrompt && { imagePrompt: replace(shot.imagePrompt) }),
  }
}

export function Editor({ api, id, run, hasPreviewShots, t, target, seek, disabled }: Props) {
  const [draft, setDraft] = useState(() => target.drafts?.get(id))
  const generation = useRef(0)
  const [compared, compare] = useState<{ draft: Draft; result: Comparison }>()
  const preview = compared && compared.draft === draft ? compared.result : undefined
  const [latest, conflict] = useState<EditorDraft>()
  const [busy, pending] = useState(false)
  const [error, fail] = useState(false)
  const [epoch, reload] = useState(0)
  const [replacements, replace] = useState<Record<string, string>>({})
  const [cuts, setCuts] = useState<Record<string, string>>({})
  useEffect(() => () => { generation.current++ }, [])
  useEffect(() => {
    let active = true
    if (!target.drafts?.has(id)) {
      generation.current++
      setDraft(undefined)
      compare(undefined)
      conflict(undefined)
      pending(false)
      fail(false)
      void api.readEditor(id).then(value => {
        if (active && !target.drafts?.has(id)) { setDraft(initial(value)); fail(false) }
      }, () => { if (active) fail(true) })
    }
    return () => { active = false }
  }, [api, id, run, target, epoch])
  useEffect(() => {
    const leave = () => {
      if (!target.drafts?.has(id)) return true
      if (!window.confirm(t('discard'))) return false
      target.drafts.delete(id)
      return true
    }
    const warn = (event: BeforeUnloadEvent) => {
      if (target.drafts?.has(id)) event.preventDefault()
    }
    target.leave = leave
    window.addEventListener('beforeunload', warn)
    return () => {
      delete target.leave
      window.removeEventListener('beforeunload', warn)
      leave()
    }
  }, [id, target, t])
  if (!draft) return error ? <button type="button" onClick={() => { reload(n => n + 1) }}>{t('retry')}</button> : <small>{t('loading')}</small>
  const { base, shots, edits } = draft
  function change(next: Draft) {
    target.drafts?.set(id, next)
    setDraft(next)
    compare(undefined)
    fail(false)
  }
  async function submit(op?: PanelEdit | 'save') {
    if (!draft || (op === 'save' && !preview)) return
    const request = generation.current
    const cached = target.drafts?.get(id)
    if (cached && cached !== draft) return
    const ownsDraft = () => request === generation.current && target.drafts?.get(id) === cached
    pending(true)
    fail(false)
    try {
      if (op === 'save' && preview) {
        const version = await api.save(id, base.version, edits)
        if (!ownsDraft()) return
        target.drafts?.delete(id)
        setDraft(initial({ source: 'document', version, documentId: base.documentId, shots: preview.shots }))
        compare(undefined)
      } else {
        const next = op && op !== 'save' ? [...edits, op] : edits
        const result = await api.compare(id, base.version, next)
        if (!ownsDraft()) return
        const checked = op ? { base, shots: result.shots, edits: next } : draft
        if (op) change(checked)
        compare({ draft: checked, result })
      }
    } catch {
      if (!ownsDraft()) return
      try {
        const current = await api.readEditor(id)
        if (!ownsDraft()) return
        if (current.version !== base.version) conflict(current)
        else fail(true)
      } catch { if (ownsDraft()) fail(true) }
    } finally { if (request === generation.current) pending(false) }
  }
  function summary(shot: Shot, index: number) {
    return <div key={shot.shotId}><strong>{t('shotNumber', { n: index + 1 })} · {shot.startMs}–{shot.endMs} ms</strong>
      {fields.map(key => <p key={key}>{t(key)} · {key === 'refs' ? shot.refs.join(', ') : shot[key]}</p>)}</div>
  }
  if (!shots.length && !error) return hasPreviewShots ? null : <small>{t('empty')}</small>
  return <>
    <strong>{base.source === 'candidate' ? t('candidate') : t('version', { n: base.version })}</strong>
    <fieldset className={css.editor} disabled={busy}>
      {shots.map((shot, index) => {
        const { shotId, startMs, endMs } = shot
        const tokens = new Set(fields.flatMap(key =>
          extractReferences(key === 'refs' ? shot.refs.join(' ') : shot[key] ?? '').map(ref => ref.token)))
        function update(patch: Patch) {
          const previous = edits.at(-1)
          const combine = previous?.kind === 'update' && previous.shotId === shotId
          const updates = combine ? edits.slice(0, -1) : edits
          const values = combine ? { ...previous.fields, ...patch } : patch
          change({ base, shots: shots.map(item => item === shot ? { ...item, ...patch } : item),
            edits: [...updates, { kind: 'update', shotId, fields: values }] })
        }
        const right = shots[index + 1]
        const cut = cuts[shotId] ?? String(Math.floor((startMs + endMs) / 2))
        return <div key={shotId} className={css.shotLine}>
          <button type="button" aria-label={t('seek', { n: index + 1 })} onClick={() => { seek(startMs) }}>
            {t('shotNumber', { n: index + 1 })}<small>{(startMs / 1000).toFixed(1)}s</small>
          </button>
          <details>
          <summary><small>{[shot.framing, shot.camera, ((endMs - startMs) / 1000).toFixed(1) + 's'].filter(Boolean).join(' · ')}</small>
            <span>{shot.action}</span></summary>
          <div className={css.row}>
            <button type="button" onClick={() => { seek(startMs) }}>{startMs / 1000}–{endMs / 1000}s</button>
            <label>{t('cut')}<input type="number" min={startMs + 1} max={endMs - 1} value={cut}
              onChange={event => { setCuts({ ...cuts, [shotId]: event.target.value }) }} /></label>
            <button type="button" disabled={disabled || !(+cut > startMs && +cut < endMs)}
              onClick={() => void submit({ kind: 'split', shotId, atMs: +cut })}>{t('split')}</button>
            {right && <button type="button" disabled={disabled || endMs !== right.startMs}
              onClick={() => void submit({ kind: 'merge', left: shotId, right: right.shotId })}>{t('merge')}</button>}
          </div>
          {Array.from(tokens, token => {
            const key = shotId + ':' + token
            const value = replacements[key] ?? ''
            return <div className={css.row} key={token}>
              <label>{token}<input value={value} placeholder={t('replace')}
                onChange={event => { replace({ ...replacements, [key]: event.target.value }) }} /></label>
              <button type="button" disabled={value === token || !ReferenceTokenSchema.safeParse(value).success}
                onClick={() => { update(replaceToken(shot, token, value)) }}>{t('replace')}</button>
            </div>
          })}
          <div className={css.fields}>{fields.map(key => <label key={key}>{t(key)}
            <textarea rows={2} value={key === 'refs' ? shot.refs.join('\n') : shot[key] ?? ''} onChange={event => {
              const value = event.target.value
              const patch = key === 'refs' ? { refs: value ? value.split('\n') : [] } : { [key]: value }
              update(patch)
            }} />
          </label>)}</div>
          </details>
        </div>
      })}
      {error && <p role="alert">{t('editError')}</p>}
      {busy && <small role="status">{t('loading')}</small>}
      {latest ? <>
        <p role="alert">{t('conflict')}</p>
        <div className={css.compare}><div>{t('local')}{shots.map(summary)}</div>
          <div>{t('version', { n: latest.version })}{latest.shots.map(summary)}</div></div>
        <button type="button" onClick={() => {
          if (target.leave?.() === false) return
          setDraft(initial(latest)); conflict(undefined); compare(undefined)
        }}>{t('reload')}</button>
      </> : <>
        <button type="button" disabled={disabled || !edits.length} onClick={() => void submit()}>{t('changes')}</button>
        {preview && <>
          <div className={css.compare}><strong>{t('latest')}</strong><strong>{t('local')}</strong>
            {preview.changes.flatMap(({ shotId, before, after }) => [
              before ? summary(before, base.shots.findIndex(shot => shot.shotId === shotId)) : <span key={'add' + shotId}>{t('added')}</span>,
              after ? <div key={'new' + after.shotId}>{summary(after, preview.shots.findIndex(shot => shot.shotId === shotId))}</div> : <span key={'del' + shotId}>{t('removed')}</span>,
            ])}</div>
          <button type="button" disabled={disabled || !preview.changes.length} onClick={() => void submit('save')}>{t('save')}</button>
        </>}
      </>}
    </fieldset>
    {!edits.length && base.source === 'document' &&
      <details><summary>{t('optional')}</summary><Compile key={base.version} api={api} target={target} base={base} t={t} disabled={disabled} /></details>}
  </>
}
