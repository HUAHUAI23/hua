import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ReactFlow, type NodeProps } from '@xyflow/react'
import { ModelKeySchema, type NodeData } from '@hua/contracts'
import { newGenTaskId, type CanvasId, type NodeId } from '@hua/ids'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { PreviewHost, type NodeActions, type PreviewNode } from './preview-host.ts'
import css from './surface.module.css'

type T = PropsLocale<'huaFlow'>['t']

function thumbnail(data: NodeData, actions: NodeActions) {
  if (data.nodeType === 'local_upload' && data.media) return actions.url(data.media.mediaObjectId)
  if (data.nodeType !== 'image_generation') return
  const { selected, versions } = data.mediaView
  const id = selected ? versions.find(v => v.taskId === selected.taskId)?.mediaIds[selected.index] : versions.at(-1)?.mediaIds[0]
  return id && actions.url(id)
}

function Inspector({ node, actions, t }: { node: PreviewNode; actions: NodeActions; t: T }) {
  const { value, status, progress } = node.data
  const abort = useRef<AbortController | null>(null)
  const [invalid, setInvalid] = useState(false)
  const [view, setView] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const viewer = useRef<HTMLDialogElement>(null)
  const viewerClose = useRef<HTMLButtonElement>(null)
  useEffect(() => () => { abort.current?.abort() }, [])
  useEffect(() => {
    if (!view) return
    const dialog = viewer.current
    if (!dialog) return
    if (!dialog.open) dialog.showModal()
    viewerClose.current?.focus()
    return () => {
      if (dialog.open) dialog.close()
      opener.current?.focus()
    }
  }, [view])
  const handleViewerKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      setView(false)
      return
    }
    if (event.key !== 'Tab') return
    const dialog = event.currentTarget
    const focusable = [...dialog.querySelectorAll<HTMLElement>(
      'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])',
    )]
    const first = focusable[0]
    const last = focusable.at(-1)
    if (!first || !last) {
      event.preventDefault()
      dialog.focus()
      return
    }
    if (!dialog.contains(document.activeElement)) {
      event.preventDefault()
      const target = event.shiftKey ? last : first
      target.focus()
    } else if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }
  const save = (next: NodeData) => { actions.save(node.id, next) }
  const url = thumbnail(value, actions)
  const busy = status === 'running' || status === 'queued'
  const image = value.nodeType === 'image_generation' ? value : null
  const spec = actions.models.find(model => model.key === image?.model)
  const fields = (advanced: boolean) => image && spec?.fields.filter(field => !!field.advanced === advanced).map(field => {
    const param = image.params[field.key]
    const current = typeof param === 'string' || typeof param === 'number' || typeof param === 'boolean' ? param : field.initial
    const change = (next: string | number | boolean) => { save({ ...image, params: { ...image.params, [field.key]: next } }) }
    const fieldValid = actions.validField(field, current)
    return <label key={field.key}>{t(field.key)}
      {field.kind === 'select' ? <select value={String(current)} onChange={e => { change(e.target.value) }}>
        {field.options.map(option => <option key={option}>{option}</option>)}</select>
        : field.kind === 'boolean' ? <input type="checkbox" checked={current === true} onChange={e => { change(e.target.checked) }} />
        : field.kind === 'text' ? <input value={String(current)} onChange={e => { change(e.target.value) }} />
        : <><input aria-invalid={!fieldValid} type={field.kind === 'slider' ? 'range' : 'number'} min={field.min} max={field.max}
          value={String(current)} onChange={e => { change(e.target.value === '' ? '' : e.target.valueAsNumber) }} />
          {field.kind === 'slider' && <output>{String(current)}</output>}</>}
      {!fieldValid && <small role="alert">{t('invalidParameter')}</small>}
    </label>
  })
  return <aside className={css.inspector}>
    <strong>{value.title}</strong>
    {url && <button ref={opener} aria-haspopup="dialog" onClick={() => { setView(true) }}><img src={url} alt={value.title} /></button>}
    {view && url && <dialog ref={viewer} className={css.viewer} aria-modal="true" aria-label={value.title}
      onCancel={event => { event.preventDefault(); setView(false) }} onKeyDown={handleViewerKeyDown}
      onClick={event => { if (event.target === event.currentTarget) setView(false) }}>
      <button ref={viewerClose} className={css.viewerClose} type="button" aria-label={t('close')} onClick={() => { setView(false) }}>
        {t('close')}
      </button>
      <img src={url} alt={value.title} />
    </dialog>}
    {value.nodeType === 'text' && <label>{t('body')}<textarea value={value.text} onChange={e => { save({ ...value, text: e.target.value }) }} /></label>}
    {image && status && <p role={status === 'failed' ? 'alert' : 'status'}>{status === 'failed' ? t('taskError') : t(status)}</p>}
    {image && <form onSubmit={event => {
      event.preventDefault()
      if (!busy && image.prompt.trim()) void actions.run(node.id, newGenTaskId())
    }}>
      <fieldset disabled={busy}>
        <label>{t('prompt')}<textarea value={image.prompt} onChange={e => { save({ ...image, prompt: e.target.value }) }} /></label>
        {!image.prompt.trim() && <small>{t('missing')}</small>}
        <label>{t('model')}<select value={image.model} onChange={e => { save({ ...image, model: ModelKeySchema.parse(e.target.value), params: {} }) }}>
          {actions.models.map(model => <option key={model.key}>{model.key}</option>)}</select></label>
        {fields(false)}
        <details><summary>{t('advanced')}</summary>{fields(true)}</details>
        <button className={css.run} disabled={!image.prompt.trim() || !actions.validParams(image.model, image.params)}>{t('run')}</button>
      </fieldset>
      {image.mediaView.versions.length > 0 && <label>{t('versions')}
        <select disabled={busy} value={image.mediaView.selected?.taskId} onChange={event => {
          const version = image.mediaView.versions.find(v => v.taskId === event.target.value)
          if (version) save({ ...image, mediaView: { ...image.mediaView, selected: { taskId: version.taskId, index: 0 } } })
        }}>{image.mediaView.versions.map((v, i) => <option key={v.taskId} value={v.taskId}>{i + 1}</option>)}</select></label>}
    </form>}
    {value.nodeType === 'local_upload' && <>
      <label>{t('upload')}<input type="file" accept="image/png,image/webp,image/jpeg" disabled={progress !== undefined} onChange={e => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (!file) return
        setInvalid(false)
        const controller = new AbortController()
        abort.current = controller
        void actions.upload(node.id, file, controller.signal).catch(() => { if (!controller.signal.aborted) setInvalid(true) })
      }} /></label>
      {invalid && <p role="alert">{t('invalid')}</p>}
      {progress !== undefined ? <><progress max={100} value={progress} /><button onClick={() => { abort.current?.abort() }}>{t('cancel')}</button></>
        : value.media && <button onClick={() => { save({ nodeType: value.nodeType, title: value.title }) }}>{t('remove')}</button>}
    </>}
  </aside>
}

/** Isolated preview with a separate simulated Host per mount. */
export function Preview({ canvasId, close, t }: { canvasId: CanvasId; close: () => void; t: T }) {
  const [nodes, setNodes] = useState<PreviewNode[]>([])
  const [selected, select] = useState<NodeId>()
  const [host, setHost] = useState<PreviewHost>()
  const currentT = useRef(t)
  useEffect(() => { currentT.current = t }, [t])
  useEffect(() => {
    const service = new PreviewHost(canvasId, setNodes)
    setHost(service)
    select(service.add('image_generation', currentT.current('image')))
    return () => { service.dispose() }
  }, [canvasId])
  const types = useMemo(() => ({ preview: ({ data: { value, status }, selected: active }: Pick<NodeProps<PreviewNode>, 'data' | 'selected'>) => {
    const url = host && thumbnail(value, host)
    return <article className={css.card} data-selected={active}>
      <strong>{value.title}</strong>
      {url && <img className={css.thumb} src={url} alt={value.title} />}
      {value.nodeType === 'image_generation' && <>
        <div>{value.model} · {value.mediaView.versions.length} {t('versions')}</div>
        <div role="status">{status === 'failed' ? t('taskError') : status === 'queued' || status === 'running' || status === 'succeeded' ? t(status) : null}</div>
        <p>{value.prompt || t('missing')}</p></>}
      {value.nodeType === 'text' && <p>{value.text}</p>}
      {value.nodeType === 'local_upload' && <p>{value.media?.name ?? t('upload')}</p>}
    </article>
  } }), [host, t])
  const choose = useCallback((_: React.MouseEvent, node: PreviewNode) => { select(node.id) }, [])
  const current = nodes.find(n => n.id === selected)
  if (!host) return null
  return <section className={css.preview}>
    <header><strong>{t('mock')}</strong>
      <button onClick={() => { select(host.add('image_generation', t('image'))) }}>{t('image')}</button>
      <button onClick={() => { select(host.add('text', t('title'))) }}>{t('add')}</button>
      <button onClick={() => { select(host.add('local_upload', t('upload'))) }}>{t('upload')}</button>
      <label><input type="checkbox" checked={host.failNext} onChange={event => { host.failNext = event.target.checked; setNodes([...host.nodes]) }} />{t('simulate')}</label>
      <button onClick={close}>{t('close')}</button>
    </header>
    <div className={css.stage}><ReactFlow<PreviewNode> nodes={nodes.map(n => ({ ...n, selected: n.id === selected }))} nodeTypes={types}
      onNodeClick={choose} nodesDraggable={false} nodesConnectable={false} deleteKeyCode={null} /></div>
    {current && <Inspector key={current.id} node={current} actions={host} t={t} />}
  </section>
}
