/** 参考 mina ScriptMaterialsPanel 的正文与参考列表，以及 ScriptMessageAttachments 的附件预览。 */
import { readWritingAttachment } from './writingAttachment.ts'
import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import {
  IconEditOutlineRegular, IconFlatListOutlineRegular, IconFolderOpenOutlineRegular, IconLayersOutlineRegular,
  IconListPenOutlineRegular, IconPaperclipOutlineRegular, IconPlusOutlineRegular, IconSkillOutlineRegular, IconUsersOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useQuery } from '@tanstack/react-query'
import { Button, Dialog, Field, isSaveShortcut, Notice, TextArea, TextInput, ToolbarButton } from '@hua/ui-kit/client'
import { DocumentPlateEditor, type TranslateFn as DocumentCopy } from '@hua/ui-documents/client'
import { editorLabels } from './editorLabels.ts'
import { locationLabel } from './BasisPath.tsx'
import { useCreativeNotes } from './useCreativeNotes.tsx'
import { CharacterDialog } from './CharacterDialog.tsx'
import { MethodPreview } from './MethodPreview.tsx'
import type { EpisodeSpec, Position, ScriptChange, ScriptView, StageDefinition, StageProgress, WorkMaterial } from '@hua/playbooks/types'
import { isDocumentVersionConflict, mapPlaybookErrorKey, MAX_SCRIPT_TITLE_LENGTH } from './domain.ts'
import { episodeLabel, formatMessage, type TranslateFn } from './locales.ts'
import { playbooksKeys, type PlaybookNavigateTarget, type PlaybooksActions } from './queries.ts'
import { useHandler } from './useHandler.ts'
import styles from './workspace.module.css'

interface Draft {
  readonly item?: WorkMaterial
  readonly revision?: number
  readonly original: string
  readonly text: string
  readonly title: string
  readonly fileName?: string
}

const empty: Draft = { original: '', text: '', title: '' }

interface MaterialsProps {
  readonly material?: PlaybookNavigateTarget['document']
  readonly navigate: (target: Position, revealManuscript: boolean) => void
  readonly view: ScriptView
  readonly actions: PlaybooksActions
  readonly locked: boolean
  readonly reload: () => void
  readonly documentCopy: DocumentCopy
  readonly onClose: () => void
  readonly t: TranslateFn
}

const entries = {
  episodeStructure: IconFlatListOutlineRegular,
  materials: IconFolderOpenOutlineRegular,
  characterStage: IconUsersOutlineRegular,
}

function MaterialEntry({ id, open, label }: {
  id: keyof typeof entries
  label: string
  open: (id: keyof typeof entries) => void
}) {
  const Icon = entries[id]
  const show = useHandler(() => { open(id) })
  return <ToolbarButton label={label} className={id === 'characterStage' ? styles.castButton : undefined} onClick={show}><Icon aria-hidden="true" size={16} /></ToolbarButton>
}

/**
 * @param props - 当前作品和参考资料的读写操作。
 * @returns 顶栏入口与当前选中的资料窗口。
 */
export function MaterialEntries(props: Omit<MaterialsProps, 'onClose'>) {
  const { view, actions, navigate, t } = props
  const [panel, setPanel] = useState<keyof typeof entries>()
  const [link, setLink] = useState<PlaybookNavigateTarget['document']>()
  useEffect(() => {
    if (!props.material) return
    setLink(props.material)
    setPanel('materials')
  }, [props.material])
  const onClose = useHandler(() => { setPanel(undefined); setLink(undefined) })
  const episodic = view.method.stages.flatMap(stage => {
    const step = stage.episodic && stage.steps.findLast(item => item.scope === 'episode')
    return step ? [{ stage, stepId: step.id }] : []
  })
  const open = useHandler((id: keyof typeof entries) => { setPanel(id) })
  const entry = (id: keyof typeof entries, label = t(id)) => <MaterialEntry id={id} open={open} label={label} />
  const count = view.characters?.length ?? 0
  const pending = view.characterSync?.some(job => job.state === 'pending')
  const cast = count ? formatMessage(t('castCount'), { count }) : t('characterStage')
  const label = count > 0 && pending ? cast + ' · ' + t('castPending') : cast

  return <>
    {episodic.some(item => item.stage.id === view.focus.stageId) && view.episodes.length > 0 && view.episodeCount !== null && entry('episodeStructure')}
    {entry('materials')}
    {entry('characterStage', label)}
    {panel === 'characterStage' && <CharacterDialog key={view.id} {...props} onClose={onClose} />}
    {panel === 'materials' ? <MaterialsDialog key={view.id} {...props} material={link} onClose={onClose} /> : panel === 'episodeStructure' ? (
      <Dialog size="lg" title={t(panel)} onClose={onClose} t={t}>
        <ol className={styles.episodeList}>
          {view.episodes.map(item => <EpisodeRow key={item.episode} item={item} stages={episodic}
            {...{ view, actions, navigate, t, onClose }} />)}
        </ol>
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

type Selection = 'source' | 'notes' | 'method' | 'supplement' | Pick<WorkMaterial, 'documentId'>

function MaterialsDialog({ material: link, view, actions, locked, reload, documentCopy, onClose, t }: MaterialsProps) {
  const items = view.supplements ?? []
  const labels = useMemo(() => editorLabels(documentCopy), [documentCopy])
  const file = useRef<HTMLInputElement>(null)
  const [selection, select] = useState<Selection>('source')
  const [historical, setHistorical] = useState(link?.version === undefined ? undefined : link)
  const [draft, setDraft] = useState<Draft>(empty)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [removing, setRemoving] = useState(false)
  const notes = useCreativeNotes({ view, actions, locked, reload, t })
  const source = !historical && selection === 'source'
  const adopted = typeof selection === 'object'
    ? view.previousDrafts.find(entry => entry.documentId === selection.documentId)
    : undefined
  const supplement = selection === 'supplement'
  const editingNotes = selection === 'notes'
  const body = useQuery({
    queryKey: ['hua', 'playbooks', 'material-body', view.id, selection, adopted?.version, historical],
    enabled: !!historical || source || typeof selection === 'object',
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async () => {
      if (historical) return actions.readDraft(historical.documentId, historical.version)
      if (typeof selection !== 'object') return actions.readDraft(view.source.documentId)
      if (!adopted) throw new Error('HUA_PLY_MISSING_INPUT')
      return actions.readDraft(adopted.documentId, adopted.version)
    },
  })
  const [sourceEdit, setSourceEdit] = useState<{ text: string, version: number }>()
  const content = sourceEdit?.text ?? body.data?.content ?? ''
  const { item, title, text, original, fileName } = draft
  const renamed = title !== (item?.title ?? '')
  const edited = text !== original || fileName !== undefined
  const dirty = editingNotes ? notes.dirty : source ? !!sourceEdit : renamed || edited
  const busy = pending || notes.busy
  const disabled = locked || busy
  const blocked = busy || dirty || removing
  const saveDisabled = disabled || !dirty || (source ? !content.trim() : !title.trim() || !text.trim())

  function open(next: Selection, value = empty) {
    setHistorical(undefined)
    setDraft(value)
    setRemoving(false)
    setError('')
    if (notes.preview) notes.toggle()
    select(next)
  }

  async function preview(material: WorkMaterial) {
    setPending(true)
    setError('')
    try {
      const doc = await actions.readDraft(material.documentId, material.version)
      open('supplement', { item: material, revision: view.revision, title: material.title, original: doc.content, text: doc.content })
    } catch (cause) {
      setError(t(mapPlaybookErrorKey(cause)))
    } finally {
      setPending(false)
    }
  }

  async function attach(event: ChangeEvent<HTMLInputElement>) {
    const attachment = event.target.files?.[0]
    event.target.value = ''
    if (!attachment) return
    setPending(true)
    setError('')
    try {
      const body = await readWritingAttachment(attachment)
      setDraft({ ...draft, title: title || attachment.name, text: body, fileName: attachment.name })
    } catch (_unreadableFile) {
      setError(t('errorAttachment'))
    } finally {
      setPending(false)
    }
  }

  async function update(change: ScriptChange) {
    setPending(true)
    setError('')
    try {
      const expectedRevision = change.kind === 'selectMaterials' ? view.revision : draft.revision ?? view.revision
      const updated = await actions.updateScript({ scriptId: view.id, expectedRevision }, change)
      if (change.kind !== 'selectMaterials') open('supplement')
      else if (item && draft.revision === expectedRevision) setDraft({ ...draft, revision: updated.revision })
      reload()
    } catch (cause) {
      setError(t(mapPlaybookErrorKey(cause)))
      reload()
    } finally {
      setPending(false)
    }
  }

  async function saveOriginal() {
    if (!sourceEdit) return
    setPending(true)
    setError('')
    try {
      await actions.saveSource(view.source.documentId, sourceEdit.text, sourceEdit.version)
      await body.refetch()
      setSourceEdit(undefined)
      reload()
    } catch (cause) {
      setError(t(isDocumentVersionConflict(cause) ? 'materialsConflict' : 'draftSaveFailed'))
    } finally {
      setPending(false)
    }
  }

  const save = useHandler(() => {
    if (editingNotes) { void notes.save(); return }
    if (saveDisabled || removing || (!source && !supplement)) return
    if (source) { void saveOriginal(); return }
    const attachment = fileName === undefined ? {} : { fileName }
    if (!item) void update({ kind: 'addMaterial', title, text, ...attachment })
    else if (renamed) void update({ kind: 'renameMaterial', documentId: item.documentId, title })
    else void update({ kind: 'replaceMaterial', target: { documentId: item.documentId, version: item.version }, text, ...attachment })
  })

  const openLatest = useHandler(() => {
    if (!link || link.documentId === view.source.documentId) { open('source'); return }
    const material = items.find(candidate => candidate.documentId === link.documentId)
    if (material) void preview(material)
    else setError(t('contentUnavailable'))
  })
  useEffect(() => {
    if (link && link.version === undefined && link.documentId !== view.source.documentId) openLatest()
  }, [link, openLatest, view.source.documentId])
  const cancel = useHandler(() => {
    if (source) {
      setSourceEdit(undefined)
      void body.refetch()
    }
    open(selection)
  })
  const editSource = useHandler((value: string) => {
    const doc = body.data
    if (doc && source && !disabled && !body.isFetching) {
      const version = sourceEdit?.version ?? doc.version
      setSourceEdit(value === doc.content ? undefined : { text: value, version })
    }
  })
  const addMaterial = useHandler(() => { open('supplement') })
  const askRemove = useHandler(() => { setRemoving(true) })
  const keep = useHandler(() => { setRemoving(false) })
  const remove = useHandler(() => {
    if (item) void update({ kind: 'removeMaterial', documentId: item.documentId })
  })
  const changeTitle = useHandler((event: ChangeEvent<HTMLInputElement>) => { setDraft({ ...draft, title: event.target.value }) })
  const changeText = useHandler((event: ChangeEvent<HTMLTextAreaElement>) => { setDraft({ ...draft, text: event.target.value }) })
  const chooseFile = useHandler(() => { file.current?.click() })
  const retry = useHandler(() => { void body.refetch() })

  function toggle(material: WorkMaterial) {
    const selected = items.filter(s => s === material ? !s.selected : s.selected)
    void update({ kind: 'selectMaterials', position: view.focus, documentIds: selected.map(s => s.documentId) })
  }

  function entry(next: Selection, Icon: typeof IconLayersOutlineRegular, label: string, detail?: string) {
    const selected = typeof next === 'object' ? adopted?.documentId === next.documentId : !historical && next === selection
    return <button type="button" className={styles.materialName} aria-pressed={selected}
      aria-label={detail ? label + ' ' + detail : undefined} disabled={blocked} onClick={() => { open(next) }}>
      <Icon aria-hidden="true" size={16} />
      <span>{label}{detail && <span className={styles.muted}>{detail}</span>}</span>
    </button>
  }

  const heading = adopted ? locationLabel(view, adopted.position, t)
    : items.find(material => material.documentId === historical?.documentId)?.title ?? t('sourceText')
  const library = (
    <aside className={styles.materialLibrary} aria-label={t('supplementStep')}>
      <h3>{t('supplementStep')}</h3>
      <section>
        <div className={styles.materialHeading}>
          <h4>{t('materialsMine')}</h4>
          <ToolbarButton label={t('materialsNew')} className={styles.materialAdd} disabled={locked || blocked} onClick={addMaterial}>
            <IconPlusOutlineRegular aria-hidden="true" size={16} />
          </ToolbarButton>
        </div>
        <ul className={styles.materials}>
          <li>{entry('source', IconFlatListOutlineRegular, t('sourceText'))}</li>
          {items.map(material => (
            <li key={material.documentId}>
              <button type="button" className={styles.materialName} aria-pressed={material.documentId === (historical ?? item)?.documentId}
                disabled={blocked} onClick={() => { void preview(material) }}>
                <IconPaperclipOutlineRegular aria-hidden="true" size={16} />
                <span>{material.title}</span>
              </button>
              <span className={styles.muted}>{material.version ? 'v' + String(material.version) : t('unavailable')}</span>
              <input type="checkbox" aria-label={material.title} disabled={locked || blocked}
                checked={material.selected} onChange={() => { toggle(material) }} />
            </li>
          ))}
          <li>{entry('notes', IconEditOutlineRegular, t('creativeNotes'))}</li>
        </ul>
      </section>
      <section>
        <h4>{t('materialsAdopted')}</h4>
        <ul className={styles.materials} aria-label={t('materialsAdopted')}>
          {view.previousDrafts.map(({ position, documentId, version }) => {
            const stage = view.method.stages.find(item => item.id === position.stageId)
            const step = stage?.steps.find(item => item.id === position.stepId)
            const meta = [
              stage?.title ?? position.stageId,
              position.episode && formatMessage(t('episodeNumberLabel'), { episode: position.episode }),
              'v' + String(version),
            ].filter(Boolean).join(' · ')
            return <li key={documentId}>{entry({ documentId }, IconListPenOutlineRegular, step?.title ?? position.stepId, meta)}</li>
          })}
        </ul>
        {!view.previousDrafts.length && <p className={styles.muted}>{t('materialsEmpty')}</p>}
      </section>
      <section>
        <h4>{t('materialsMethod')}</h4>
        {entry('method', IconSkillOutlineRegular, view.method.name)}
      </section>
    </aside>
  )

  return (
    <Dialog busy={busy} dirty={dirty} onClose={onClose} onSubmit={save} size="lg" t={t} testId="writing-materials"
      title={t('materials')} description={t('supplementHint')} sidebar={library}
      footer={editingNotes ? notes.footer : removing && item ? <>
        <span className={styles.muted}>{t('supplementRemoveHint')}</span>
        <Button disabled={busy} onClick={keep}>{t('kitCancel')}</Button>
        <Button disabled={disabled} variant="danger" onClick={remove}>{t('supplementConfirm')}</Button>
      </> : (source || supplement) && <>
        {item && <Button disabled={disabled || dirty} onClick={askRemove} variant="ghost">{t('composeRemove')}</Button>}
        {dirty && <Button disabled={busy} onClick={cancel}>{t('kitCancel')}</Button>}
        <Button disabled={saveDisabled} type="submit" variant="primary">{source || item ? t('saveTitle') : t('supplementAdd')}</Button>
      </>}>
      {locked && <Notice>{t('materialsLocked')}</Notice>}
      {error && <Notice tone="error">{error}</Notice>}
      <section className={styles.materialEditor} onKeyDown={event => {
        if (isSaveShortcut(event.nativeEvent)) {
          event.preventDefault()
          if (!event.repeat) save()
        }
      }}>
        {editingNotes ? notes.body : selection === 'method' ? <>
          <strong>{view.method.name}</strong>
          <MethodPreview method={view.method} t={t} />
        </> : supplement ? <>
          <Field label={t('supplementTitle')}>
            <TextInput disabled={disabled || removing || Boolean(item && edited)}
              maxLength={MAX_SCRIPT_TITLE_LENGTH} value={title} onChange={changeTitle} />
          </Field>
          <Field label={t('supplementBody')}>
            <TextArea className={styles.materialText} disabled={disabled || removing || Boolean(item && renamed)}
              readOnly={fileName !== undefined} value={text} placeholder={t('supplementPlaceholder')} onChange={changeText} />
          </Field>
          <div className={styles.materialUpload}>
            <input type="file" hidden ref={file} accept=".txt,.md,.markdown" aria-label={t('supplementFile')}
              onChange={event => { void attach(event) }} />
            <Button disabled={disabled || removing || Boolean(item && renamed) || (edited && !fileName)}
              onClick={chooseFile}>{item || fileName ? t('supplementReplace') : t('supplementFile')}</Button>
            <span className={styles.muted}>{fileName ?? t('supplementFormats')}</span>
            <span className={styles.muted}>{formatMessage(t('supplementCount'), { count: text.trim().length })}</span>
          </div>
        </> : body.isError ? <>
          <Notice tone="error">{t('contentUnavailable')}</Notice>
          <Button onClick={retry}>{t('retry')}</Button>
        </> : body.data ? <>
          <div className={styles.materialUpload}>
            <strong>{heading}</strong>
            {historical && <Button disabled={busy} onClick={openLatest}>{documentCopy('showLatest')}</Button>}
            <span className={styles.muted}>{adopted ? formatMessage(t('adoptedDraft'), { version: body.data.version }) : 'v' + String(body.data.version)}</span>
            <span className={styles.muted}>{formatMessage(t('supplementCount'), { count: content.trim().length })}</span>
          </div>
          <DocumentPlateEditor ariaLabel={heading}
            format={body.data.document.kind === 'text' ? 'free' : 'protocol'} content={content}
            labels={labels} onChange={editSource} readOnly={!!historical || !!adopted || disabled || body.isFetching}
            readOnlyHint={historical ? labels.readOnly : t(adopted ? 'materialsAdopted' : 'materialsLocked')} />
        </> : <p role="status">{t('detailLoading')}</p>}
      </section>
    </Dialog>
  )
}
