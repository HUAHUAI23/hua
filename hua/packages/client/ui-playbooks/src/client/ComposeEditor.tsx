/** 工作台成片清单。每次编辑使预检失效，提交后只允许另建副本。 */
import { ComposeTasks } from './ComposeTasks.tsx'
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { uuidv7 } from '@hua/ids'
import { Select } from '@hua/ui-kit/client'
import type { ComposeDraft, ComposeIssue, ComposeReply, ComposeScope } from '@hua/compose/types'
import type { ComposeSession } from './composeSession.ts'
import type { TranslateFn } from './locales.ts'
import type { ComposeActions } from './queries.ts'
import styles from './playbooks.module.css'

interface Props {
  /** 随画布保留的清单，关闭编辑器后请求结果仍写入这里。 */
  session: ComposeSession
  sources?: Extract<ComposeReply, { kind: 'planned' }> | undefined
  scope: ComposeScope
  actions: ComposeActions
  t: TranslateFn
}

/**
 * @param props - 当前画布、Host 操作与工作台词典。
 * @returns 按项目、画布和剧本独立挂载的清单编辑器。
 */
export function ComposeEditor({ session, scope, actions, sources, t }: Props) {
  const { draft, result, busy, failed, storageFailed } = useSyncExternalStore(session.subscribe, session.read)
  const submitted = result?.kind === 'submitted'
  const issues = result?.kind === 'invalid' ? result.issues : []
  const { projectId, canvasId } = scope
  const owner = useMemo(() => projectId ? { projectId } : { canvasId }, [projectId, canvasId])
  const available = sources?.draft.clips ?? []
  const label = (index: number) => sources?.titles?.[index] || available[index]?.mediaId
  const edit = useCallback((next?: ComposeDraft) => {
    session.update({ draft: next, result: undefined, failed: false })
  }, [session])
  const addClip = useCallback((value: string) => {
    const clip = sources?.draft.clips[Number(value)]
    if (sources && clip) edit({ ...(draft ?? sources.draft), clips: [...(draft?.clips ?? []), clip] })
  }, [sources, draft, edit])
  const picker = sources && !submitted && <label>{t('composeAdd')}
    <Select aria-label={t('composeAdd')} disabled={busy} value="" placeholder={t('composeChoose')}
      options={available.map((clip, index) => ({
        value: String(index), label: `${index + 1} · ${label(index)} · ${clip.outMs} ms`,
      }))}
      onChange={addClip} />
  </label>

  async function request(call: () => Promise<ComposeReply>) {
    if (session.read().busy) return
    session.update({ busy: true, failed: false })
    try {
      const reply = await call()
      if (reply.kind === 'planned') edit(reply.draft)
      else session.update({ result: reply })
    } catch {
      // A transport failure leaves submission uncertain. Require a new check before retrying.
      session.update({ failed: true })
    } finally {
      session.update({ busy: false })
    }
  }

  function errors(section: ComposeIssue['section'], index: number) {
    return issues.filter(issue => issue.section === section && issue.index === index).map((issue, i) =>
      <span key={i} className={styles.warningBanner} role="alert">{t('composeInvalid')} · {issue.code}</span>)
  }

  function number(label: string, value: number, change: (value: number) => void, step: number | 'any' = 1) {
    return <label>{label}
      <input className={styles.textInput} type="number" min={0} step={step} required
        value={Number.isFinite(value) ? value : ''}
        onChange={event => { change(event.currentTarget.valueAsNumber) }} />
    </label>
  }

  function move(index: number, delta?: number) {
    if (!draft) return
    const clips = [...draft.clips]
    const [clip] = clips.splice(index, 1)
    if (clip && delta !== undefined) clips.splice(index + delta, 0, clip)
    edit({ ...draft, clips: clips.map((item, i) => i === clips.length - 1 ? { ...item, dissolveMs: 0 } : item) })
  }

  return (
    <form className={styles.compose} aria-busy={busy} onSubmit={event => {
      event.preventDefault()
      if (draft && !busy && !submitted) void request(() => actions.validate({ ...owner, draft }))
    }}>
      <ComposeTasks actions={actions} owner={owner} t={t} />
      {busy && <span role="status">{t('composeBusy')}</span>}
      {storageFailed && <p role="alert">{t('composeStorageFailed')}</p>}
      {failed && <p role="alert">{t('composeFailed')}</p>}
      {issues.map(({ section, index, code }, i) => {
        if (draft && section !== 'general' && index !== undefined && draft[section][index]) return null
        return <p key={i} role="alert">{index !== undefined && `${t('composeClip')} ${index + 1} · `}{t('composeInvalid')} · {code}</p>
      })}
      {!draft?.clips.length ? (
        <>
          <p>{t('composeEmpty')}</p>
          <div className={styles.composeButtons}>
            {picker}
            {sources && <button type="button" disabled={busy} className={styles.secondaryButton}
              onClick={() => { edit(sources.draft) }}>{t('composeAll')}</button>}
            {projectId && <button type="button" className={styles.secondaryButton} disabled={busy}
              onClick={() => { void request(() => actions.plan(scope)) }}>{t('composeLoad')}</button>}
          </div>
        </>
      ) : (
        <>
          {submitted && <p role="status">{t('composeSubmitted')} · {result.taskId}</p>}
          <fieldset disabled={busy || submitted}>
            {picker}
            <label>{t('composeSize')}
              <select className={styles.scopeSelect} value={draft.output.size} onChange={event => {
                const size = event.target.value === '1080x1920' ? '1080x1920' : '1920x1080'
                edit({ ...draft, output: { ...draft.output, size } })
              }}>
                <option value="1920x1080">{t('composeWide')}</option>
                <option value="1080x1920">{t('composeTall')}</option>
              </select>
            </label>
            {draft.clips.map((clip, i) => {
              const last = i === draft.clips.length - 1
              const patch = (changes: Partial<typeof clip>) => { edit({ ...draft, clips: draft.clips.with(i, { ...clip, ...changes }) }) }
              return <fieldset key={i}>
                <legend>{t('composeClip')} {i + 1} · {label(available.findIndex(item => item.mediaId === clip.mediaId)) ?? clip.mediaId}</legend>
                {number(t('composeIn'), clip.inMs, inMs => { patch({ inMs }) })}
                {number(t('composeOut'), clip.outMs, outMs => { patch({ outMs }) })}
                {!last && number(t('composeFade'), clip.dissolveMs, dissolveMs => { patch({ dissolveMs }) })}
                <label><input type="checkbox" checked={clip.audio === 'mute'}
                  onChange={event => { patch({ audio: event.target.checked ? 'mute' : 'keep' }) }} />{t('composeMute')}</label>
                <div className={styles.composeButtons}>
                  <button type="button" className={styles.secondaryButton} disabled={!i} onClick={() => { move(i, -1) }}>{t('composeUp')}</button>
                  <button type="button" className={styles.secondaryButton} disabled={last} onClick={() => { move(i, 1) }}>{t('composeDown')}</button>
                  <button type="button" className={styles.secondaryButton} onClick={() => { move(i) }}>{t('composeRemove')}</button>
                </div>
                {errors('clips', i)}
              </fieldset>
            })}
            {draft.tracks.map((track, i) => {
              const patch = (changes: Partial<typeof track>) => { edit({ ...draft, tracks: draft.tracks.with(i, { ...track, ...changes }) }) }
              return <fieldset key={i}>
                <legend>{t('composeTrack')} {i + 1}</legend>
                <label>{t('composeMedia')}<input className={styles.textInput} value={track.mediaId}
                  onChange={event => { patch({ mediaId: event.target.value }) }} /></label>
                {number(t('composeIn'), track.inMs, inMs => { patch({ inMs }) })}
                {number(t('composeOut'), track.outMs, outMs => { patch({ outMs }) })}
                {number(t('composeAt'), track.atMs, atMs => { patch({ atMs }) })}
                {number(t('composeGain'), track.gain, gain => { patch({ gain }) }, 'any')}
                <button type="button" className={styles.secondaryButton}
                  onClick={() => { edit({ ...draft, tracks: draft.tracks.toSpliced(i, 1) }) }}>{t('composeRemove')}</button>
                {errors('tracks', i)}
              </fieldset>
            })}
            <button type="button" className={styles.secondaryButton} onClick={() => {
              edit({ ...draft, tracks: [...draft.tracks, { mediaId: '', inMs: 0, outMs: 1000, atMs: 0, gain: 1 }] })
            }}>+ {t('composeTrack')}</button>
            {draft.captions.map((caption, i) => {
              const patch = (changes: Partial<typeof caption>) => { edit({ ...draft, captions: draft.captions.with(i, { ...caption, ...changes }) }) }
              return <fieldset key={i}>
                <legend>{t('composeCaption')} {i + 1}</legend>
                {number(t('composeIn'), caption.startMs, startMs => { patch({ startMs }) })}
                {number(t('composeOut'), caption.endMs, endMs => { patch({ endMs }) })}
                <label>{t('composeText')}<textarea className={styles.textInput} value={caption.text}
                  onChange={event => { patch({ text: event.target.value }) }} /></label>
                <button type="button" className={styles.secondaryButton}
                  onClick={() => { edit({ ...draft, captions: draft.captions.toSpliced(i, 1) }) }}>{t('composeRemove')}</button>
                {errors('captions', i)}
              </fieldset>
            })}
            <button type="button" className={styles.secondaryButton} onClick={() => {
              const startMs = draft.captions.at(-1)?.endMs ?? 0
              edit({ ...draft, captions: [...draft.captions, { startMs, endMs: startMs + 1000, text: '' }] })
            }}>+ {t('composeCaption')}</button>
          </fieldset>
          {result?.kind === 'validated' && <span role="status">{t('composeEstimate')} · {result.durationMs} ms · {Math.ceil(result.requiredBytes / 1048576)} MiB</span>}
          {submitted ? (
            <button type="button" className={styles.secondaryButton} onClick={() => { edit(structuredClone(draft)) }}>{t('composeCopy')}</button>
          ) : (
            <div className={styles.composeButtons}>
              <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => { edit() }}>{t('composeReset')}</button>
              <button type="submit" className={styles.secondaryButton} disabled={busy}>{t('composeCheck')}</button>
              <button type="button" className={styles.primaryButton} disabled={busy || failed || result?.kind !== 'validated'}
                onClick={() => { void request(() => actions.create({ ...owner, draft }, uuidv7())) }}>{t('composeCreate')}</button>
            </div>
          )}
        </>
      )}
    </form>
  )
}
