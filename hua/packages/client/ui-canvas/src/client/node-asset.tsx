/** Canvas media targets are captured when the dialog opens, even if a new run finishes. */
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react'
import { IconCheckOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CanvasNode } from '@hua/contracts'
import type { CanvasId, MediaObjectId } from '@hua/ids'
import type { AssetId, AssetType, AssetView, VariantId } from '@hua/story-assets/types'
import { AudioPlayer, Button, Dialog, Field, Notice, Select, TextArea, TextInput } from '@hua/ui-kit/client'
import type { CanvasNodeUiProps } from './node-registry.ts'
import { resolveEffectiveMediaId } from './version-gallery-model.ts'
import css from './surface.module.css'

export interface AssetActions {
  list(canvasId: CanvasId): Promise<readonly AssetView[]>
  saveRecording(canvasId: CanvasId, mediaId: MediaObjectId, target: AssetId | undefined, name: string, type: AssetType, kind: 'audio' | 'video'): Promise<void>
  create(canvasId: CanvasId, type: AssetType, name: string, description: string): Promise<VariantId>
  attach(variantId: VariantId, mediaId: MediaObjectId): Promise<void>
}

/** Match the toolbar and context menu to the visible (possibly pinned) output. */
export function nodeMedia({ data }: CanvasNode) {
  if ('mediaView' in data) return {
    mediaId: resolveEffectiveMediaId(data.mediaView),
    kind: data.nodeType === 'image_generation' ? 'image' as const : 'video' as const,
    title: data.title,
  }
  if (data.nodeType === 'local_upload') return {
    mediaId: data.media?.mediaObjectId, kind: data.media?.kind, title: data.media?.name ?? data.title,
  }
  return undefined
}

export function AssetIcon({ saved }: { saved: boolean }) {
  return saved ? <IconCheckOutlineRegular size={15} /> :
    <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M3 3v18M8 3v18M13 5v16M17 4l4 16" />
    </svg>
}

type DialogProps = Pick<CanvasNodeUiProps, 'urlFor' | 't'> & {
  canvasId: CanvasId; mediaId: MediaObjectId; title: string; actions: AssetActions; close: (saved: boolean) => void
}

export function NodeAssetDialog({ kind, ...props }: DialogProps & { kind: 'image' | 'audio' | 'video' }) {
  return kind === 'image' ? <ImageDialog {...props} /> : <RecordingDialog {...props} kind={kind} />
}

function RecordingDialog({ canvasId, mediaId, title, urlFor, t, actions, close, kind }: DialogProps & { kind: 'audio' | 'video' }) {
  const video = kind === 'video'
  const heading = video ? 'saveVideo' : 'saveVoice'
  const [type, setType] = useState<AssetType>('character')
  const [assets, setAssets] = useState<readonly AssetView[]>()
  const [target, setTarget] = useState<AssetId>()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    void actions.list(canvasId).then(items => {
      if (active) setAssets(items)
    }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [actions, canvasId])
  const fieldsDisabled = busy || !assets
  const disabled = fieldsDisabled || (!target && !name.trim())
  const cancel = useCallback(() => { close(false) }, [close])
  const changeType = useCallback((value: AssetType) => {
    setType(value)
    setTarget(undefined)
  }, [])
  const changeTarget = useCallback((id: AssetId | '') => { setTarget(id || undefined) }, [])
  const changeName = useCallback((event: ChangeEvent<HTMLInputElement>) => { setName(event.target.value) }, [])
  const save = useCallback(() => {
    if (disabled) return
    setBusy(true)
    setFailed(false)
    void actions.saveRecording(canvasId, mediaId, target, name.trim(), type, kind).then(() => {
      close(true)
    }, () => {
      setFailed(true)
      setBusy(false)
    })
  }, [actions, canvasId, close, disabled, kind, mediaId, name, target, type])
  return (
    <Dialog
      title={t(heading)}
      description={video ? t('videoHint') : undefined}
      t={t}
      busy={busy}
      onClose={cancel}
      onSubmit={save}
      footer={<>
        <Button disabled={busy} onClick={cancel}>{t('cancel')}</Button>
        <Button type="submit" variant="primary" disabled={disabled}>{t(busy ? 'savingImage' : heading)}</Button>
      </>}
    >
      {video
        ? <video className={css.recordingVideo} controls src={urlFor(mediaId)} poster={urlFor(mediaId, 'poster')} />
        : <AudioPlayer t={t} title={title} src={urlFor(mediaId)} />}
      {video && <Field label={t('assetType')}>
        <Select<AssetType>
          value={type}
          disabled={fieldsDisabled}
          options={[
            { value: 'character', label: t('assetCharacter') },
            { value: 'scene', label: t('assetScene') },
            { value: 'prop', label: t('assetProp') },
          ]}
          onChange={changeType}
        />
      </Field>}
      <Field label={t(video ? 'assetPicker' : 'assetCharacter')}>
        <Select<AssetId | ''>
          value={target ?? ''}
          disabled={fieldsDisabled}
          options={[
            { value: '', label: t(video ? 'newAsset' : 'newCharacter') },
            ...(assets ?? []).filter(item => item.type === type).map(item => ({ value: item.id, label: item.name })),
          ]}
          onChange={changeTarget}
        />
      </Field>
      {!target && <Field label={t('assetName')}>
        <TextInput required disabled={fieldsDisabled} maxLength={160} value={name} onChange={changeName} />
      </Field>}
      {failed && <Notice tone="error">{t(!assets ? 'assetsFailed' : video ? 'videoSaveFailed' : 'recordingFailed')}</Notice>}
    </Dialog>
  )
}

function ImageDialog({ canvasId, mediaId, title, urlFor, t, actions, close }: DialogProps) {
  const input = useRef<HTMLInputElement>(null)
  const [name, setName] = useState(title.slice(0, 160))
  const [type, setType] = useState<AssetType>('prop')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [created, setCreated] = useState<VariantId>()
  useEffect(() => {
    input.current?.select()
  }, [])
  const cancel = useCallback(() => { close(false) }, [close])
  const changeName = useCallback((event: ChangeEvent<HTMLInputElement>) => { setName(event.target.value) }, [])
  const changeDescription = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => { setDescription(event.target.value) }, [])
  const save = useCallback(async () => {
    if (busy || !name.trim()) return
    setBusy(true)
    setFailed(false)
    try {
      const variant = created ?? await actions.create(canvasId, type, name.trim(), description.trim())
      setCreated(variant)
      await actions.attach(variant, mediaId)
      close(true)
    } catch {
      setFailed(true)
      setBusy(false)
    }
  }, [actions, busy, canvasId, close, created, description, mediaId, name, type])
  const submit = useCallback(() => { void save() }, [save])
  const disabled = busy || Boolean(created)
  return <Dialog title={t('saveAsset')} description={t('assetHint')} t={t} busy={busy} onClose={cancel} onSubmit={submit}
    footer={<>
      <Button disabled={busy} onClick={cancel}>{t('cancel')}</Button>
      <Button variant="primary" type="submit" disabled={busy || !name.trim()}>{t(busy ? 'savingImage' : 'saveImage')}</Button>
    </>}>
    <img className={css.recordingVideo} src={urlFor(mediaId, 'thumb')} alt={title} />
    <Field label={t('assetName')}>
      <TextInput ref={input} data-modal-autofocus="" required disabled={disabled} maxLength={160} value={name} onChange={changeName} />
    </Field>
    <Field label={t('assetType')}>
      <Select<AssetType> value={type} disabled={disabled} onChange={setType}
        options={[
          { value: 'character', label: t('assetCharacter') },
          { value: 'scene', label: t('assetScene') },
          { value: 'prop', label: t('assetProp') },
        ]} />
    </Field>
    <Field label={t('assetDescription')}>
      <TextArea rows={3} disabled={disabled} maxLength={1000} value={description} onChange={changeDescription} />
    </Field>
    {failed && <Notice tone="error">{t(created ? 'assetPartial' : 'assetFailed')}</Notice>}
  </Dialog>
}
