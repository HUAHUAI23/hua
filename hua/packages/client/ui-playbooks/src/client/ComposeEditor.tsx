/** 画布成片编辑器。只有当前草稿的预检结果可以用于合成。 */
import { VideoPoster } from '@hua/ui-kit/client'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { uuidv7 } from '@hua/ids'
import type { ComposeDraft, ComposeReply, ComposeScope } from '@hua/compose/types'
import { ClipPreview, ComposeInspector } from './ComposeInspector.tsx'
import type { Soundtrack } from '../types.ts'
import { SoundtrackPicker } from './SoundtrackPicker.tsx'
import { ComposeTasks } from './ComposeTasks.tsx'
import { ComposeTimeline } from './ComposeTimeline.tsx'
import { incomplete, issueText, layoutClips, mediaUrl, seconds, type Clip, type Selection } from './composeTime.ts'
import type { ComposeSession } from './composeSession.ts'
import type { TranslateFn } from './locales.ts'
import type { ComposeActions } from './queries.ts'
import styles from './playbooks.module.css'
import css from './compose.module.css'

interface Props {
  session: ComposeSession
  sources?: Extract<ComposeReply, { kind: 'planned' }> | undefined
  scope: ComposeScope
  actions: ComposeActions
  t: TranslateFn
}

const first: Selection = { section: 'clips', index: 0 }

function disambiguateClipTitles(count: number, rawTitles: readonly string[] | undefined, fallbackPrefix: string): string[] {
  const base = Array.from({ length: count }, (_, index) => rawTitles?.[index]?.trim() || `${fallbackPrefix} ${String(index + 1)}`)
  const totals = new Map<string, number>()
  for (const title of base) totals.set(title, (totals.get(title) ?? 0) + 1)
  const used = new Set<string>()
  for (const [title, total] of totals) {
    if (total === 1) used.add(title)
  }
  const nextIndex = new Map<string, number>()
  return base.map(title => {
    if ((totals.get(title) ?? 0) <= 1) return title
    let seq = (nextIndex.get(title) ?? 0) + 1
    while (used.has(`${title} ${String(seq)}`)) seq += 1
    nextIndex.set(title, seq)
    const numbered = `${title} ${String(seq)}`
    used.add(numbered)
    return numbered
  })
}

function Picker({ sources, sourceTitles, add, close, t }: Pick<Props, 'sources' | 't'> & {
  sourceTitles: readonly string[]
  add: (clips: readonly Clip[]) => void
  close?: (() => void) | undefined
}) {
  const [checked, setChecked] = useState<readonly number[]>([])
  if (!sources) return null
  const clips = sources.draft.clips.map((clip, index) => ({ ...clip, title: sourceTitles[index] }))
  return <div className={css.picker}>
    <div className={css.grid}>
      {clips.map((clip, index) => {
        const title = sourceTitles[index] || t('composeClip') + ' ' + String(index + 1)
        return <label key={index} title={title}>
          <VideoPoster src={mediaUrl(clip.mediaId, true)} original={mediaUrl(clip.mediaId)} />
          <span className={css.clipInfo}><input type="checkbox" checked={checked.includes(index)} onChange={event => {
            setChecked(event.target.checked ? [...checked, index] : checked.filter(item => item !== index))
          }} /><strong>{title}</strong>{seconds(clip.outMs - clip.inMs, t)}</span>
        </label>
      })}
    </div>
    <div className={css.row}>
      <button type="button" className={styles.secondaryButton} onClick={() => { add(clips) }}>{t('composeAll')}</button>
      <div className={css.spacer} />
      {close && <button type="button" className={styles.secondaryButton} onClick={close}>{t('cancel')}</button>}
      <button type="button" className={styles.primaryButton} disabled={!checked.length}
        onClick={() => { add(checked.flatMap(index => clips[index] ?? [])) }}>{t('composeAdd')} ({checked.length})</button>
    </div>
  </div>
}

/**
 * @param props - 当前画布、Host 操作与工作台词典。
 * @returns 按画布保留的成片编辑器。
 */
export function ComposeEditor({ session, scope, actions, sources, t }: Props) {
  const { draft, result, busy, failed, storageFailed } = useSyncExternalStore(session.subscribe, session.read)
  const [selected, select] = useState(first)
  const [picking, setPicking] = useState<'clips' | number>()
  const [musicNames, setMusicNames] = useState<ReadonlyMap<string, string>>(new Map())
  const restoringTracks = !!draft?.tracks.length
  useEffect(() => {
    if (!restoringTracks) return
    let stale = false
    void actions.audio(scope.canvasId).then(({ items }) => {
      if (!stale) setMusicNames(new Map(items.map(item => [item.mediaId, item.name])))
    }, () => {
      // 名称不属于草稿。列表不可用时仍可按轨道编号编辑和预检。
    })
    return () => { stale = true }
  }, [actions, scope.canvasId, restoringTracks])
  const submitted = result?.kind === 'submitted'
  const { projectId, canvasId } = scope
  const owner = useMemo(() => projectId ? { projectId } : { canvasId }, [projectId, canvasId])
  const issues = result?.kind === 'invalid' ? result.issues : []
  const [draftMaterialsState, setDraftMaterialsState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle')
  const [jianyingConnected, setJianyingConnected] = useState(() => Boolean(sources?.jianyingConnected))
  useEffect(() => {
    if (sources?.jianyingConnected !== undefined) setJianyingConnected(sources.jianyingConnected)
  }, [sources?.jianyingConnected])
  const sourceTitles = useMemo(
    () => disambiguateClipTitles(sources?.draft.clips.length ?? 0, sources?.titles, t('composeClip')),
    [sources?.draft.clips.length, sources?.titles, t],
  )
  const source = useCallback((clip: Clip) => {
    const available = sources?.draft.clips.find(item => item.mediaId === clip.mediaId)
    return {
      title: clip.title ?? t('composeClip') + ' ' + String((draft?.clips.indexOf(clip) ?? 0) + 1),
      duration: available?.outMs ?? clip.outMs,
    }
  }, [draft, sources, t])
  const activeExport = useRef<symbol | undefined>(undefined)
  useEffect(() => () => { activeExport.current = undefined }, [session])
  const edit = useCallback((next?: ComposeDraft) => {
    activeExport.current = undefined
    setDraftMaterialsState('idle')
    session.update({ draft: next, result: undefined, failed: false })
  }, [session])
  const closePicker = useCallback(() => { setPicking(undefined) }, [])
  const choose = useCallback((item: Selection) => {
    select(item)
    setPicking(undefined)
  }, [])

  useEffect(() => {
    if (!draft?.clips.length || busy || result || failed) return
    const missing = incomplete(draft)
    if (missing.length) {
      session.update({ result: { kind: 'invalid', issues: missing } })
      return
    }
    let stale = false
    const timer = setTimeout(() => {
      void actions.validate({ ...owner, draft }).then(reply => {
        if (!stale && session.read().draft === draft) session.update({ result: reply })
      }, () => {
        if (!stale && session.read().draft === draft) session.update({ failed: true })
      })
    }, 250)
    return () => { stale = true; clearTimeout(timer) }
  }, [actions, busy, draft, failed, owner, result, session])

  async function request(call: () => Promise<ComposeReply>) {
    if (session.read().busy) return
    activeExport.current = undefined
    setDraftMaterialsState('idle')
    session.update({ busy: true, failed: false })
    try {
      const reply = await call()
      if (reply.kind === 'planned') {
        select(first)
        edit(reply.draft)
      } else session.update({ result: reply })
    } catch {
      // 提交结果不确定，检查任务列表后只能从预检重试。
      session.update({ failed: true, result: undefined })
    } finally {
      session.update({ busy: false })
    }
  }

  async function exportDraftMaterials() {
    if (!draft || activeExport.current || session.read().busy || result?.kind !== 'validated') return
    const token = Symbol()
    activeExport.current = token
    const current = () => activeExport.current === token && session.read().draft === draft && session.read().result === result
    setDraftMaterialsState('saving')
    try {
      const outcome = await actions.exportMaterials({ ...owner, canvasId, draft })
      if (!current()) return
      if (outcome.kind === 'saved') {
        setJianyingConnected(outcome.jianyingConnected)
        setDraftMaterialsState('saved')
      } else if (outcome.kind === 'cancelled') {
        setDraftMaterialsState('idle')
      } else {
        session.update({ result: { kind: 'invalid', issues: outcome.issues } })
        setDraftMaterialsState('failed')
      }
    } catch {
      if (current()) setDraftMaterialsState('failed')
    } finally {
      if (activeExport.current === token) activeExport.current = undefined
    }
  }

  const add = useCallback((clips: readonly Clip[]) => {
    if (!sources) return
    select({ section: 'clips', index: draft?.clips.length ?? 0 })
    edit({ ...(draft ?? sources.draft), clips: [...(draft?.clips ?? []), ...clips] })
    setPicking(undefined)
  }, [draft, sources, edit])

  const move = useCallback((from: number, to?: number) => {
    if (!draft || from === to) return
    const clips = [...draft.clips]
    const [clip] = clips.splice(from, 1)
    if (clip && to !== undefined) clips.splice(to, 0, clip)
    const last = clips.at(-1)
    if (last) clips[clips.length - 1] = { ...last, dissolveMs: 0 }
    select({ section: 'clips', index: to ?? Math.max(0, Math.min(from, clips.length - 1)) })
    edit({ ...draft, clips })
  }, [draft, edit])

  const remove = useCallback(() => {
    if (!draft) return
    const { section, index } = selected
    if (section === 'clips') move(index)
    else {
      edit({ ...draft, [section]: draft[section].toSpliced(index, 1) })
      select(first)
    }
  }, [draft, selected, move, edit])

  const addMusic = useCallback(() => { setPicking(draft?.tracks.length) }, [draft?.tracks.length])
  const replaceMusic = useCallback(() => { setPicking(selected.index) }, [selected.index])
  const setMusic = useCallback((item: Soundtrack) => {
    if (!draft || typeof picking !== 'number') return
    const duration = layoutClips(draft.clips).at(-1)?.end
    if (!duration) return
    const track = {
      mediaId: item.mediaId, inMs: 0, outMs: Math.min(item.durationMs, duration),
      atMs: 0, gain: draft.tracks[picking]?.gain ?? 1,
    }
    setMusicNames(names => new Map(names).set(item.mediaId, item.name))
    choose({ section: 'tracks', index: picking })
    edit({ ...draft, tracks: draft.tracks.toSpliced(picking, 1, track) })
  }, [draft, picking, choose, edit])

  const clip = draft?.clips[selected.section === 'clips' ? selected.index : 0]
  const issue = issues.find(item => item.section === selected.section && item.index === selected.index)
  const music = selected.section === 'tracks' && draft?.tracks[selected.index]
  const title = selected.section === 'clips' && clip ? source(clip).title :
    (music && musicNames.get(music.mediaId)) || t(selected.section === 'tracks' ? 'composeTrack' : 'composeCaption') + ' ' + String(selected.index + 1)
  return <div className={css.editor} aria-busy={busy}>
    <ComposeTasks actions={actions} owner={owner} t={t}
      taskId={submitted ? result.taskId : undefined} editing={!!clip} submitted={submitted}
      jianyingConnected={jianyingConnected} />
    {busy && <span role="status">{t('composeBusy')}</span>}
    {storageFailed && <p role="alert">{t('composeStorageFailed')}</p>}
    {failed && <div role="alert">{t('composeFailed')}
      {clip && <button type="button" className={styles.secondaryButton} onClick={() => { edit(draft) }}>{t('retry')}</button>}
    </div>}
    {issues.map((item, i) => {
      const { section, index } = item
      if (draft && section !== 'general' && index !== undefined && draft[section][index]) return null
      return <p key={i} role="alert">{index !== undefined && t('composeClip') + ' ' + String(index + 1) + ' · '}{issueText(item, t)}</p>
    })}
    {!draft || !clip ? <fieldset disabled={busy} className={css.empty}>
      <div className={css.row}>
        <span className={css.spacer}>{t('composeEmpty')}</span>
        {projectId && <button type="button" className={styles.secondaryButton}
          onClick={() => { void request(() => actions.plan(scope)) }}>{t('composeLoad')}</button>}
      </div>
      <Picker sources={sources} sourceTitles={sourceTitles} t={t} add={add} />
    </fieldset> : <>
      <fieldset disabled={busy || submitted} className={css.work}>
        {!submitted && (typeof picking === 'number'
          ? <SoundtrackPicker scope={scope} actions={actions} t={t} close={closePicker} choose={setMusic} />
          : picking === 'clips'
          ? <Picker sources={sources} sourceTitles={sourceTitles} t={t} add={add} close={closePicker} />
          : <div className={css.stage}>
            <ClipPreview key={clip.mediaId + '/' + String(selected.index)} clip={clip} title={source(clip).title} t={t} />
            <div className={css.side}>
              <ComposeInspector draft={draft} selected={selected} title={title} edit={edit} remove={remove} t={t}
                replaceMusic={replaceMusic} />
              {issue && <div role="alert">{issueText(issue, t)}</div>}
            </div>
          </div>)}
        <fieldset className={css.controls} disabled={typeof picking === 'number'}>
          <div className={css.row}>
            {!submitted && sources && picking === undefined && <button type="button" className={styles.secondaryButton}
              onClick={() => { setPicking('clips') }}>{t('composeAdd')}</button>}
            <span className={css.spacer}>{!submitted && t('composeHint')}</span>
            <label>{t('composeSize')} <select className={styles.scopeSelect} value={draft.output.size} onChange={event => {
              const size = event.target.value === '1080x1920' ? '1080x1920' : '1920x1080'
              edit({ ...draft, output: { ...draft.output, size } })
            }}>
              <option value="1920x1080">{t('composeWide')}</option>
              <option value="1080x1920">{t('composeTall')}</option>
            </select></label>
          </div>
          <ComposeTimeline draft={draft} selected={selected} select={choose}
            edit={edit} move={move} source={source} issues={issues} disabled={busy || submitted || typeof picking === 'number'} t={t}
            musicNames={musicNames} addMusic={addMusic} />
        </fieldset>
      </fieldset>
      <div className={css.row}>
        {submitted ? <button type="button" className={styles.primaryButton}
          onClick={() => { edit(structuredClone(draft)) }}>{t('composeCopy')}</button> : <>
          <button type="button" className={styles.secondaryButton} disabled={busy || typeof picking === 'number'}
            onClick={() => { select(first); setPicking(undefined); edit() }}>{t('composeReset')}</button>
          <div className={css.spacer} />
          {result?.kind === 'validated' && <span role="status">{t('composeEstimate')} {seconds(result.durationMs, t)} · {Math.ceil(result.requiredBytes / 1048576)} MiB</span>}
          {!result && !busy && !failed && <span role="status">{t('composeChecking')}</span>}
          {draftMaterialsState === 'failed' && <span role="alert">{t('composeMaterialsFailed')}</span>}
          {draftMaterialsState === 'saved' && <span role="status">{t('composeMaterialsSaved')}</span>}
          {'dshDesktop' in globalThis && <button type="button" className={styles.secondaryButton}
            disabled={busy || failed || picking !== undefined || result?.kind !== 'validated' || draftMaterialsState === 'saving'}
            title={!jianyingConnected ? t('composeMaterialsHint') : undefined}
            onClick={() => { void exportDraftMaterials() }}>
            {t(draftMaterialsState === 'saving' ? 'composeExportingMaterials' : 'composeExportMaterials')}
          </button>}
          <button type="button" className={styles.primaryButton} disabled={busy || failed || picking !== undefined || result?.kind !== 'validated'}
            onClick={() => { void request(() => actions.create({ ...owner, canvasId, draft }, uuidv7())) }}>{t('composeCreate')}</button>
        </>}
      </div>
      {!submitted && draftMaterialsState === 'saved' && !jianyingConnected && <p className={css.note}>{t('composeMaterialsHint')}</p>}
    </>}
  </div>
}
