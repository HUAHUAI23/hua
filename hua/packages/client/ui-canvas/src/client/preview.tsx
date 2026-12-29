import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ReactFlow, type NodeProps } from '@xyflow/react'
import { isSettledGenTaskStatus, ModelKeySchema, type NodeData } from '@hua/contracts'
import { newGenTaskId, type CanvasId, type MediaObjectId, type NodeId } from '@hua/ids'
import { CloseButton } from '@hua/ui-kit/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { MediaViewerItem, MediaViewerOpenRequest } from '@hua/ui-media/client'
import { ExpandEditor } from './expanded-editor.tsx'
import { PreviewHost, type Images, type NodeActions, type PreviewNode } from './preview-host.ts'
import { ModelParamsForm, type GenerationNodeParams } from './model-params-form.tsx'
import { imageModelToParamsUi, reconcileModelParams } from './model-params.ts'
import type { ModelParamField } from '../types.ts'
import css from './surface.module.css'

type T = PropsLocale<'huaFlow'>['t']

interface PreviewMedia {
  readonly mediaId: MediaObjectId
  readonly thumbUrl: string
  readonly fullUrl: string
  readonly title: string
  readonly mime?: string
}

function previewMedia(data: NodeData, actions: NodeActions): PreviewMedia | undefined {
  if (data.nodeType === 'local_upload' && data.media) {
    const mediaId = data.media.mediaObjectId
    const thumbUrl = actions.url(mediaId, 'thumb')
    const fullUrl = actions.url(mediaId, 'original')
    if (!thumbUrl || !fullUrl) return undefined
    return { mediaId, thumbUrl, fullUrl, title: data.title, mime: data.media.mimeType }
  }
  if (data.nodeType !== 'image_generation') return undefined
  const { selected, versions } = data.mediaView
  const mediaId = selected
    ? versions.find(v => v.taskId === selected.taskId)?.mediaIds[selected.index]
    : versions.at(-1)?.mediaIds[0]
  if (!mediaId) return undefined
  const thumbUrl = actions.url(mediaId, 'thumb')
  const fullUrl = actions.url(mediaId, 'original')
  if (!thumbUrl || !fullUrl) return undefined
  return { mediaId, thumbUrl, fullUrl, title: data.title }
}

function toViewerItem(media: PreviewMedia): MediaViewerItem {
  const isLocal = !media.fullUrl.startsWith('/hua/media/')
  return {
    mediaId: media.mediaId,
    ...(isLocal ? { src: media.fullUrl, thumbSrc: media.thumbUrl } : {}),
    kind: 'image',
    title: media.title,
    ...(media.mime ? { mime: media.mime } : {}),
  }
}

function Inspector({
  node,
  actions,
  t,
  onOpenMedia,
}: {
  node: PreviewNode
  actions: NodeActions
  t: T
  onOpenMedia?: ((request: MediaViewerOpenRequest) => boolean) | undefined
}) {
  const { value, status, progress } = node.data
  const abort = useRef<AbortController | null>(null)
  const [paramConflict, setParamConflict] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const [view, setView] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const viewer = useRef<HTMLDialogElement>(null)
  const viewerClose = useRef<HTMLButtonElement>(null)
  const dismiss = useCallback(() => { setView(false) }, [])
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
  const save = useCallback((next: NodeData) => { actions.save(node.id, next) }, [actions, node.id])
  const media = previewMedia(value, actions)
  const busy = status !== undefined && !isSettledGenTaskStatus(status)
  const image = value.nodeType === 'image_generation' ? value : null
  const saveText = useCallback((text: string) => {
    if (value.nodeType === 'text') save({ ...value, text })
  }, [value, save])
  const savePrompt = useCallback((prompt: string) => {
    if (image) save({ ...image, prompt })
  }, [image, save])
  const spec = actions.models.find(model => model.key === image?.model)
  const specUi = spec ? imageModelToParamsUi(spec) : undefined
  const formatImageFieldLabel = useCallback(
    (field: ModelParamField) => (field.key === 'size' || field.key === 'quality' ? t(field.key) : field.label),
    [t],
  )
  const handleImageParamsChange = useCallback(
    (nextParams: GenerationNodeParams) => {
      if (!image) return
      save({ ...image, params: nextParams })
    },
    [image, save],
  )
  const openViewer = () => {
    if (!media) return
    if (onOpenMedia?.({ items: [toViewerItem(media)], index: 0, source: 'canvas' })) return
    setView(true)
  }
  return <aside className={css.inspector}>
    <strong>{value.title}</strong>
    {media && <button ref={opener} type="button" aria-haspopup="dialog" onClick={openViewer}><img src={media.thumbUrl} alt={value.title} /></button>}
    {view && media && <dialog ref={viewer} className={css.viewer} aria-modal="true" aria-label={value.title}
      onCancel={event => { event.preventDefault(); setView(false) }} onKeyDown={handleViewerKeyDown}
      onClick={event => { if (event.target === event.currentTarget) setView(false) }}>
      <CloseButton ref={viewerClose} className={css.viewerClose} label={t('close')} onClick={dismiss} />
      <img src={media.fullUrl} alt={value.title} />
    </dialog>}
    {value.nodeType === 'text' && <ExpandEditor kind="text" t={t} value={value.text}
      description={value.title} onChange={saveText} />}
    {value.nodeType === 'text' && <label>{t('body')}<textarea value={value.text} onChange={e => { saveText(e.target.value) }} /></label>}
    {image && status && <p role={status === 'failed' ? 'alert' : 'status'}>{status === 'failed' ? t('taskError') : t(status)}</p>}
    {image && <form onSubmit={event => {
      event.preventDefault()
      if (!busy && !paramConflict && image.prompt.trim()) void actions.run(node.id, newGenTaskId())
    }}>
      <fieldset disabled={busy}>
        <ExpandEditor kind="prompt" t={t} value={image.prompt} description={image.title} disabled={busy}
          onChange={savePrompt} />
        <label>{t('prompt')}<textarea value={image.prompt} onChange={e => { savePrompt(e.target.value) }} /></label>
        {!image.prompt.trim() && <small>{t('missing')}</small>}
        <label>{t('model')}<select value={image.model} onChange={e => {
          const nextModel = actions.models.find(model => model.key === e.target.value)
          const nextParams = nextModel ? reconcileModelParams(image.params, imageModelToParamsUi(nextModel)) : {}
          save({ ...image, model: ModelKeySchema.parse(e.target.value), params: nextParams })
        }}>
          {actions.models.map(model => <option key={model.key} value={model.key}>{model.displayName}</option>)}</select></label>
        {specUi && <ModelParamsForm
          key={image.model} onConflictChange={setParamConflict}
          ui={specUi}
          values={image.params}
          disabled={busy}
          t={t}
          formatLabel={formatImageFieldLabel}
          onChange={handleImageParamsChange}
        />}
        <button className={css.run} disabled={paramConflict || !image.prompt.trim() || !actions.validParams(image.model, image.params)}>{t('run')}</button>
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

/** Keep the preview drafts stable while the locale changes. */
export function Preview({
  uploadOnly = false,
  canvasId,
  images,
  close,
  t,
  onOpenMedia,
}: {
  uploadOnly?: boolean
  images: Images
  canvasId: CanvasId
  close: () => void
  t: T
  onOpenMedia?: ((request: MediaViewerOpenRequest) => boolean) | undefined
}) {
  const [nodes, setNodes] = useState<PreviewNode[]>([])
  const [selected, select] = useState<NodeId>()
  const [host, setHost] = useState<PreviewHost>()
  const [unavailable, setUnavailable] = useState(false)
  const currentT = useRef(t)
  useEffect(() => { currentT.current = t }, [t])
  useEffect(() => {
    let disposed = false
    let service: PreviewHost | undefined
    void (uploadOnly ? Promise.resolve([]) : images.models()).then(models => {
      if (disposed) return
      service = new PreviewHost(canvasId, setNodes, models, images)
      setHost(service)
      select(uploadOnly ? service.add('local_upload', currentT.current('upload')) : service.add('image_generation', currentT.current('image')))
      setUnavailable(!uploadOnly && !models.length)
    }).catch(() => { if (!disposed) setUnavailable(true) })
    return () => { disposed = true; service?.dispose() }
  }, [canvasId, images, uploadOnly])
  const types = useMemo(() => ({ preview: ({ data: { value, status }, selected: active }: Pick<NodeProps<PreviewNode>, 'data' | 'selected'>) => {
    const media = host && previewMedia(value, host)
    return <article className={css.card} data-selected={active}>
      <strong>{value.title}</strong>
      {media && (
        onOpenMedia ? (
          <button
            type="button"
            className={css.thumbButton}
            aria-haspopup="dialog"
            aria-label={value.title}
            onClick={event => {
              event.stopPropagation()
              onOpenMedia({ items: [toViewerItem(media)], index: 0, source: 'canvas' })
            }}
          >
            <img className={css.thumb} src={media.thumbUrl} alt={value.title} />
          </button>
        ) : (
          <img className={css.thumb} src={media.thumbUrl} alt={value.title} />
        )
      )}
      {value.nodeType === 'image_generation' && <>
        <div>{host?.models.find(model => model.key === value.model)?.displayName} · {t('versions')} {value.mediaView.versions.length}</div>
        <div role="status">{status === 'failed' ? t('taskError') : status ? t(status) : null}</div>
        <p>{value.prompt || t('missing')}</p></>}
      {value.nodeType === 'text' && <p>{value.text}</p>}
      {value.nodeType === 'local_upload' && <p>{value.media?.name ?? t('upload')}</p>}
    </article>
  } }), [host, onOpenMedia, t])
  const choose = useCallback((_: React.MouseEvent, node: PreviewNode) => { select(node.id) }, [])
  const current = nodes.find(n => n.id === selected)
  if (!host) return <section className={css.preview}><header>
    {unavailable ? <p role="alert">{t('noModel')}</p> : <p role="status">{t('loading')}</p>}
    <CloseButton label={t('close')} onClick={close} />
  </header></section>
  return <section className={css.preview}>
    <header><strong>{t('temporary')}</strong>
      {!uploadOnly && <>
      <button onClick={() => { select(host.add('image_generation', t('image'))) }}>{t('image')}</button>
      <button onClick={() => { select(host.add('text', t('title'))) }}>{t('add')}</button>
      <button onClick={() => { select(host.add('local_upload', t('upload'))) }}>{t('upload')}</button>
      </>}
      {unavailable && <p role="alert">{t('noModel')}</p>}
      <CloseButton label={t('close')} onClick={close} />
    </header>
    <div className={css.stage}><ReactFlow<PreviewNode> nodes={nodes.map(n => ({ ...n, selected: n.id === selected }))} nodeTypes={types}
      onNodeClick={choose} nodesDraggable={false} nodesConnectable={false} deleteKeyCode={null} /></div>
    {current && <Inspector key={current.id} node={current} actions={host} t={t} onOpenMedia={onOpenMedia} />}
  </section>
}
