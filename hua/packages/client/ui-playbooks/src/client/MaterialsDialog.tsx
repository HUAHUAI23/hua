/** 参考 mina ScriptMaterialsPanel 的正文与参考列表，以及 ScriptMessageAttachments 的附件预览。 */
import { readWritingAttachment } from './writingAttachment.ts'
import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import {
  IconFlatListOutlineRegular, IconFolderOpenOutlineRegular, IconListPenOutlineRegular, IconLayersOutlineRegular, IconUsersOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useQuery } from '@tanstack/react-query'
import { Button, Dialog, Field, Notice, TextArea, TextInput, ToolbarButton } from '@hua/ui-kit/client'
import { MAX_CREATIVE_NOTES_LENGTH } from '@hua/playbooks/types'
import type { CanvasId } from '@hua/ids'
import { StepPreview } from './StepPreview.tsx'
import type { EpisodeSpec, Position, ScriptChange, ScriptView, StageDefinition, StageProgress, WorkMaterial } from '@hua/playbooks/types'
import { mapPlaybookErrorKey, MAX_SCRIPT_TITLE_LENGTH } from './domain.ts'
import { episodeLabel, formatMessage, type TranslateFn } from './locales.ts'
import { playbooksKeys, type PlaybooksActions } from './queries.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

interface Draft {
  readonly item?: WorkMaterial
  readonly original: string
  readonly text: string
  readonly title: string
  readonly fileName?: string
}

const empty: Draft = { original: '', text: '', title: '' }

interface MaterialsProps {
  readonly navigate: (target: Position, revealManuscript: boolean) => void
  readonly view: ScriptView
  readonly actions: PlaybooksActions
  readonly locked: boolean
  readonly reload: () => void
  readonly onOpenMethod: () => void
  readonly onClose: () => void
  readonly t: TranslateFn
}

const entries = {
  episodeStructure: IconFlatListOutlineRegular,
  materials: IconFolderOpenOutlineRegular,
  creativeNotes: IconListPenOutlineRegular,
  characterStage: IconUsersOutlineRegular,
  storyBible: IconLayersOutlineRegular,
}

function MaterialEntry({ id, open, t }: {
  id: keyof typeof entries
  open: (id: keyof typeof entries) => void
  t: TranslateFn
}) {
  const Icon = entries[id]
  const show = useHandler(() => { open(id) })
  return <ToolbarButton label={t(id)} onClick={show}><Icon aria-hidden="true" size={16} /></ToolbarButton>
}

/**
 * @param props - 当前作品和参考资料的读写操作。
 * @returns 顶栏入口与当前选中的资料窗口。
 */
export function MaterialEntries(props: Omit<MaterialsProps, 'onClose'> & { selectedCanvas?: CanvasId | undefined }) {
  const { view, actions, selectedCanvas, navigate, t } = props
  const [panel, setPanel] = useState<keyof typeof entries>()
  const onClose = useHandler(() => { setPanel(undefined) })
  const episodic = view.method.stages.flatMap(stage => {
    const step = stage.episodic && stage.steps.findLast(item => item.scope === 'episode')
    return step ? [{ stage, stepId: step.id }] : []
  })
  const assets = useQuery({
    queryKey: ['hua', 'playbooks', 'materials', view.id, selectedCanvas],
    refetchInterval: 10_000,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    queryFn: () => actions.listStoryAssets(selectedCanvas),
  })
  const retry = useHandler(() => { void assets.refetch() })
  const people = assets.data?.filter(item => item.type === 'character') ?? []
  const settings = assets.data?.filter(item => item.type !== 'character') ?? []
  const open = useHandler((id: keyof typeof entries) => {
    setPanel(id)
    if (id === 'characterStage' || id === 'storyBible') void assets.refetch()
  })
  const entry = (id: keyof typeof entries) => <MaterialEntry id={id} open={open} t={t} />

  return <>
    {episodic.some(item => item.stage.id === view.focus.stageId) && view.episodes.length > 0 && view.episodeCount !== null && entry('episodeStructure')}
    {entry('materials')}
    {entry('creativeNotes')}
    {people.length > 0 && entry('characterStage')}
    {settings.length > 0 && entry('storyBible')}
    {assets.isError && <Button title={t('materialsError')} aria-label={`${t('materialsError')} · ${t('retry')}`} onClick={retry}>{t('retry')}</Button>}
    {panel === 'creativeNotes' ? <CreativeNotesDialog key={view.id} {...props} onClose={onClose} />
      : panel === 'materials' ? <MaterialsDialog {...props} onClose={onClose} /> : panel ? (
      <Dialog size="lg" title={t(panel)} onClose={onClose} t={t}>
        {panel === 'episodeStructure' ? (
          <ol className={styles.episodeList}>
            {view.episodes.map(item => <EpisodeRow key={item.episode} item={item} stages={episodic}
              {...{ view, actions, navigate, t, onClose }} />)}
          </ol>
        ) : <div className={styles.materialGroup}>
          {(panel === 'characterStage' ? people : settings).map(item => (
            <div key={item.refKey}>
              <strong>{item.name}</strong>
              {item.type !== 'character' && <small> · {t(item.type === 'scene' ? 'storyScene' : 'storyProp')}</small>}
              {item.description && <p>{item.description}</p>}
            </div>
          ))}
        </div>}
      </Dialog>
    ) : null}
  </>
}

type EpisodeStage = { stage: StageDefinition; stepId: Position['stepId'] }

function stageLabel(title: string, t: TranslateFn) {
  if (title === '分集细纲' || title === 'Episode outlines') return t('episodeOutline')
  if (title === '分集正文' || title === 'Episode scripts') return t('episodeScript')
  return title
}

type EpisodeTarget = { state: 'stepDone' | 'stepReady' | 'episodeInProgress'; position: Position }

function episodeTarget(progress: StageProgress, last: Position): EpisodeTarget | undefined {
  if (progress.completed === progress.total) return { state: 'stepDone', position: last }
  if (progress.locked) return { state: 'stepReady', position: last }
  const steps = progress.steps.filter(step => step.position.episode === last.episode)
  if (!steps.length) return undefined
  if (steps.every(step => step.state === 'done')) return { state: 'stepDone', position: last }
  const draft = steps.findLast(step => step.state !== 'waiting' && step.state !== 'ready')
  if (!draft) return { state: 'stepReady', position: last }
  const next = steps.find(step => step.state !== 'done' && step.state !== 'waiting')
  return { state: 'episodeInProgress', position: next?.position ?? draft.position }
}

function EpisodeRow({ item, stages, view, actions, navigate, t, onClose }: Pick<MaterialsProps, 'view' | 'actions' | 'navigate' | 't' | 'onClose'> & {
  item: EpisodeSpec
  stages: readonly EpisodeStage[]
}) {
  const { episode } = item
  const current = view.focus.episode === episode
  const row = useRef<HTMLLIElement>(null)
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (!row.current || visible) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisible(true)
    })
    observer.observe(row.current)
    return () => { observer.disconnect() }
  }, [visible])

  // 一次按集读取即可取得该集所有阶段的步骤。只缓存进度，避免每行保留一份完整方法。
  const active = view.activeRun?.position
  const targets = stages.map(({ stage, stepId }) => {
    const label = stageLabel(stage.title, t)
    const last = { stageId: stage.id, stepId, episode }
    if (active?.episode === episode && active.stageId === stage.id) {
      return { last, label, target: { position: active, state: 'episodeInProgress' as const } }
    }
    const progress = view.stages.find(entry => entry.stageId === stage.id)
    return { last, label, target: progress && episodeTarget(progress, last) }
  })
  const missing = targets.find(item => !item.target)?.last
  const query = useQuery({
    queryKey: [...playbooksKeys.script(view.id, 'episodeProgress'), view.revision, episode],
    enabled: visible && !!missing,
    queryFn: async () => (await actions.readScript(view.id, missing)).stages,
  })
  const name = episodeLabel(t, item)
  return <li className={styles.episodeRow} aria-current={current ? 'true' : undefined} ref={row}>
    <div className={styles.episodeName}>
      <strong>{name}</strong>
      {current && <span>{t('episodeCurrent')}</span>}
    </div>
    <div className={styles.episodeActions}>
      {targets.map(({ last, label, target }) => {
        const progress = query.data?.find(entry => entry.stageId === last.stageId)
        const resolved = target ?? (progress && episodeTarget(progress, last))
        const canRetry = !resolved && !query.isPending && query.fetchStatus === 'idle'
        const text = t(resolved?.state ?? (canRetry ? 'episodeProgressRetry' : 'detailLoading'))
        return <button type="button" key={last.stageId} aria-label={`${name} · ${label} · ${text}`}
          disabled={!resolved && !canRetry}
          onClick={() => {
            if (!resolved) {
              void query.refetch()
              return
            }
            navigate(resolved.position, resolved.state !== 'stepReady')
            onClose()
          }}>
          {label}<span data-status={resolved?.state}>{text}</span>
        </button>
      })}
    </div>
  </li>
}

function MaterialsDialog({ view, actions, locked, reload, onOpenMethod, onClose, t }: MaterialsProps) {
  const steps = view.method.stages.flatMap(stage => stage.steps)
  const step = steps.find(s => s.id === view.focus.stepId)
  const items = view.supplements ?? []
  const file = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState<Draft>(empty)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const onOpenSource = useHandler(() => {
    setError('')
    void actions.openDocuments?.(view.id, view.source.documentId, undefined).then(ok => {
      if (!ok) setError(t('contentUnavailable'))
    }, () => { setError(t('contentUnavailable')) })
  })
  const [removing, setRemoving] = useState(false)
  const { item, title, text, original, fileName } = draft
  const renamed = title !== (item?.title ?? '')
  const edited = text !== original || fileName !== undefined
  const dirty = renamed || edited
  const disabled = locked || busy
  const saveDisabled = disabled || !dirty || !title.trim() || !text.trim()
  const reset = useHandler(() => {
    setDraft(empty)
    setRemoving(false)
    setError('')
  })

  async function preview(material: WorkMaterial) {
    setBusy(true)
    setError('')
    try {
      const doc = await actions.readDraft(material.documentId, material.version)
      setDraft({ item: material, title: material.title, original: doc.content, text: doc.content })
      setRemoving(false)
    } catch (cause) {
      setError(t(mapPlaybookErrorKey(cause)))
    } finally {
      setBusy(false)
    }
  }

  async function attach(event: ChangeEvent<HTMLInputElement>) {
    const source = event.target.files?.[0]
    event.target.value = ''
    if (!source) return
    setBusy(true)
    setError('')
    try {
      const content = await readWritingAttachment(source)
      setDraft({ ...draft, title: title || source.name, text: content, fileName: source.name })
    } catch (_unreadableFile) {
      setError(t('errorAttachment'))
    } finally {
      setBusy(false)
    }
  }

  async function update(change: ScriptChange) {
    setBusy(true)
    setError('')
    try {
      await actions.updateScript({ scriptId: view.id, expectedRevision: view.revision }, change)
      if (change.kind !== 'selectMaterials') reset()
      reload()
    } catch (cause) {
      setError(t(mapPlaybookErrorKey(cause)))
    } finally {
      setBusy(false)
    }
  }

  const save = useHandler(() => {
    if (saveDisabled || removing) return
    const attachment = fileName === undefined ? {} : { fileName }
    if (!item) void update({ kind: 'addMaterial', title, text, ...attachment })
    else if (renamed) void update({ kind: 'renameMaterial', documentId: item.documentId, title })
    else void update({ kind: 'replaceMaterial', target: { documentId: item.documentId, version: item.version }, text, ...attachment })
  })

  const askRemove = useHandler(() => { setRemoving(true) })
  const keep = useHandler(() => { setRemoving(false) })
  const remove = useHandler(() => {
    if (item) void update({ kind: 'removeMaterial', documentId: item.documentId })
  })
  const changeTitle = useHandler((event: ChangeEvent<HTMLInputElement>) => { setDraft({ ...draft, title: event.target.value }) })
  const changeText = useHandler((event: ChangeEvent<HTMLTextAreaElement>) => { setDraft({ ...draft, text: event.target.value }) })
  const chooseFile = useHandler(() => { file.current?.click() })

  function toggle(material: WorkMaterial) {
    const selected = items.filter(s => s === material ? !s.selected : s.selected)
    void update({ kind: 'selectMaterials', position: view.focus, documentIds: selected.map(s => s.documentId) })
  }

  return (
    <Dialog busy={busy} dirty={dirty} onClose={onClose} onSubmit={save} size="lg" t={t} testId="writing-materials"
      title={t('materials')} description={t('supplementHint')}
      footer={removing && item ? <>
        <span className={styles.muted}>{t('supplementRemoveHint')}</span>
        <Button disabled={busy} onClick={keep}>{t('kitCancel')}</Button>
        <Button disabled={disabled} variant="danger" onClick={remove}>
          {t('supplementConfirm')}
        </Button>
      </> : <>
        {item && <Button disabled={disabled || dirty} onClick={askRemove} variant="ghost">{t('composeRemove')}</Button>}
        {(dirty || item) && <Button disabled={busy} onClick={reset}>{t('kitCancel')}</Button>}
        <Button disabled={saveDisabled} type="submit" variant="primary">{item ? t('saveTitle') : t('supplementAdd')}</Button>
      </>}>
      {error && <Notice tone="error">{error}</Notice>}
      <div className={styles.materialLayout}>
        <section className={styles.materialEditor}>
          <Field label={t('supplementTitle')}>
            <TextInput data-modal-autofocus="" disabled={disabled || removing || Boolean(item && edited)}
              maxLength={MAX_SCRIPT_TITLE_LENGTH} value={title} onChange={changeTitle} />
          </Field>
          <Field label={t('supplementBody')}>
            <TextArea className={styles.materialText} disabled={disabled || removing || Boolean(item && renamed)}
              readOnly={fileName !== undefined} value={text} placeholder={t('supplementPlaceholder')}
              onChange={changeText} />
          </Field>
          <div className={styles.materialUpload}>
            <input type="file" hidden ref={file} accept=".txt,.md,.markdown" aria-label={t('supplementFile')}
              onChange={event => { void attach(event) }} />
            <Button disabled={disabled || removing || Boolean(item && renamed) || (edited && !fileName)}
              onClick={chooseFile}>{item || fileName ? t('supplementReplace') : t('supplementFile')}</Button>
            <span className={styles.muted}>{fileName ?? t('supplementFormats')}</span>
            <span className={styles.muted}>{formatMessage(t('supplementCount'), { count: text.trim().length })}</span>
          </div>
        </section>
        <aside className={styles.materialLibrary}>
          <strong>{formatMessage(t('supplementStep'), { step: step?.title ?? '' })}</strong>
          <p className={styles.muted}>{t(items.length ? 'supplementChoice' : 'supplementEmpty')}</p>
          <ul className={styles.materials}>
            {items.map(material => (
              <li key={material.documentId}>
                <input type="checkbox" aria-label={material.title} disabled={disabled || dirty || removing}
                  checked={material.selected} onChange={() => { toggle(material) }} />
                <button type="button" className={styles.materialName} aria-pressed={material.documentId === item?.documentId}
                  disabled={busy || dirty || removing} onClick={() => { void preview(material) }}>
                  {material.title}
                </button>
                <span className={styles.muted}>{material.version ? `v${String(material.version)}` : t('unavailable')}</span>
              </li>
            ))}
            <li>
              <div><strong>{t('basisSource')}</strong><p className={styles.muted}>{t('materialsSource')}</p></div>
              <Button disabled={busy || dirty || removing} onClick={onOpenSource}>{t('materialsOpen')}</Button>
            </li>
            <li>
              <div>
                <strong>{view.method.name}</strong>
                <p className={styles.muted}>{formatMessage(t('materialsMethod'), { stages: view.method.stages.length, steps: steps.length })}</p>
              </div>
              <Button disabled={busy || dirty || removing} onClick={onOpenMethod}>{t('materialsView')}</Button>
            </li>
          </ul>
        </aside>
      </div>
    </Dialog>
  )
}

function CreativeNotesDialog({ view, actions, locked, reload, onClose, t }: MaterialsProps) {
  const [saved, setSaved] = useState(view)
  const [closing, setClosing] = useState(false)
  const [text, setText] = useState(view.creativeNotes ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ReturnType<typeof mapPlaybookErrorKey>>()
  const [preview, setPreview] = useState(false)
  const [composing, setComposing] = useState(false)
  const [conflict, setConflict] = useState(false)
  const latest = saved.creativeNotes ?? ''
  const dirty = text.trim() !== latest
  if (!busy && !composing && view.revision > saved.revision) {
    const incoming = view.creativeNotes ?? ''
    setSaved(view)
    if (!dirty) setText(incoming)
    setConflict(dirty && text.trim() !== incoming && (conflict || incoming !== latest))
    setError(undefined)
  }
  const stage = view.method.stages.find(item => item.id === view.focus.stageId)
  const step = stage?.steps.find(item => item.id === view.focus.stepId)
  const save = useHandler(async (close: boolean, replace = false) => {
    if (busy || locked || composing || !dirty || conflict !== replace) return
    setConflict(false)
    setClosing(close)
    setBusy(true)
    setError(undefined)
    try {
      const next = await actions.updateScript({ scriptId: view.id, expectedRevision: saved.revision },
        { kind: 'setCreativeNotes', text })
      setSaved(next)
      reload()
      if (close) onClose()
    } catch (cause) {
      setClosing(false)
      const key = mapPlaybookErrorKey(cause)
      setError(key)
      if (key === 'errorRevisionConflict') reload()
    } finally {
      setBusy(false)
    }
  })
  useEffect(() => {
    if (!dirty || busy || locked || composing || conflict || error) return
    const timer = window.setTimeout(() => { void save(false) }, 600)
    return () => { window.clearTimeout(timer) }
  }, [dirty, text, busy, locked, composing, conflict, error, save])
  const close = useHandler(() => {
    if (dirty && !error && !locked && !conflict) void save(true)
    else onClose()
  })
  const toggle = useHandler(() => { setPreview(value => !value) })
  const retry = useHandler(() => {
    if (error === 'errorRevisionConflict') reload()
    else void save(false)
  })
  const acceptLatest = useHandler(() => {
    setConflict(false)
    setText(latest)
    setError(undefined)
  })
  const replaceLatest = useHandler(() => { void save(false, true) })
  const startComposition = useHandler(() => { setComposing(true) })
  const endComposition = useHandler(() => { setComposing(false) })
  const changeNotes = useHandler((event: ChangeEvent<HTMLTextAreaElement>) => {
    setText(event.target.value)
    if (event.target.value.trim() === latest) setConflict(false)
  })
  return <Dialog size="lg" title={t('creativeNotes')} description={t('notesHint')} t={t} testId="creative-notes"
    onClose={close} busy={busy} dirty={dirty && (!!error || locked || conflict)}
    footer={<>
      <span className={styles.muted} role="status">
        {busy ? t('draftUnsavedHint') : dirty ? t('draftUnsaved') : t('draftSaved')}
      </span>
      {error && !conflict && <Button onClick={retry} disabled={locked}>{t(error === 'errorRevisionConflict' ? 'detailReload' : 'retry')}</Button>}
      {stage && step && <Button onClick={toggle}>{t(preview ? 'creativeNotes' : 'stepPreview')}</Button>}
    </>}>
    {conflict && <>
      <Notice tone="error">{t('notesConflict')}</Notice>
      <Field label={t('notesLatest')}>
        <TextArea aria-label={t('notesLatest')} rows={3} readOnly value={latest} />
      </Field>
      <div className={styles.cardActions}>
        <Button onClick={acceptLatest}>{t('draftUseLatest')}</Button>
        <Button onClick={replaceLatest} disabled={locked}>{t('notesReplace')}</Button>
      </div>
    </>}
    {error && !conflict && <Notice tone="error">{t(error)}</Notice>}
    {locked && <Notice>{t('errorBusy')}</Notice>}
    {preview && stage && step
      ? <StepPreview method={view.method} stage={stage} step={step} creativeNotes={text.trim()} t={t} />
      : <Field label={t('creativeNotes')} hint={`${String(text.length)} / ${String(MAX_CREATIVE_NOTES_LENGTH)}`}>
        <TextArea aria-label={t('creativeNotes')} data-modal-autofocus="" rows={7} readOnly={locked || closing}
          maxLength={MAX_CREATIVE_NOTES_LENGTH} value={text} placeholder={t('notesPlaceholder')}
          onCompositionStart={startComposition} onCompositionEnd={endComposition}
          onChange={changeNotes} />
      </Field>}
  </Dialog>
}
