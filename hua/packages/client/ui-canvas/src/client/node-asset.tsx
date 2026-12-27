/** Canvas media targets are captured when the dialog opens, even if a new run finishes. */
import { useEffect, useRef, useState } from 'react'
import { IconCheckOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CanvasNode } from '@hua/contracts'
import type { CanvasId, MediaObjectId } from '@hua/ids'
import type { AssetId, AssetType, AssetView, VariantId } from '@hua/story-assets/types'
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

function RecordingDialog({ canvasId, mediaId, urlFor, t, actions, close, kind }: DialogProps & { kind: 'audio' | 'video' }) {
  const video = kind === 'video'
  const heading = video ? 'saveVideo' : 'saveVoice'
  const [type, setType] = useState<AssetType>('character')
  const dialog = useRef<HTMLDialogElement>(null)
  const [assets, setAssets] = useState<readonly AssetView[]>()
  const [target, setTarget] = useState<AssetId>()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    let active = true
    void actions.list(canvasId).then(items => {
      if (active) setAssets(items)
    }, () => { if (active) setFailed(true) })
    return () => { active = false; element?.close() }
  }, [actions, canvasId])
  const disabled = busy || !assets || (!target && !name.trim())
  async function save() {
    if (disabled) return
    setBusy(true)
    setFailed(false)
    try {
      await actions.saveRecording(canvasId, mediaId, target, name.trim(), type, kind)
      close(true)
    } catch {
      setFailed(true)
      setBusy(false)
    }
  }
  return <dialog ref={dialog} className={css.assetDialog} aria-label={t(heading)}
    onCancel={event => { event.preventDefault(); if (!busy) close(false) }}>
    <form onSubmit={event => { event.preventDefault(); void save() }}>
      <strong>{t(heading)}</strong>
      {video ? <>
        <small>{t('videoHint')}</small>
        <video controls src={urlFor(mediaId)} poster={urlFor(mediaId, 'poster')} />
      </> : <audio controls src={urlFor(mediaId)} />}
      <fieldset disabled={busy || !assets}>
        {video && <label>{t('assetType')}<select value={type} onChange={event => {
          const value = event.target.value
          if (value === 'character' || value === 'scene' || value === 'prop') setType(value)
          setTarget(undefined)
        }}>
          <option value="character">{t('assetCharacter')}</option>
          <option value="scene">{t('assetScene')}</option>
          <option value="prop">{t('assetProp')}</option>
        </select></label>}
        <label>{t(video ? 'assetPicker' : 'assetCharacter')}<select value={target ?? ''} onChange={event => {
          const id = event.target.value
          setTarget(assets?.find(item => item.id === id)?.id)
        }}>
          <option value="">{t(video ? 'newAsset' : 'newCharacter')}</option>
          {assets?.filter(item => item.type === type).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        {!target && <label>{t('assetName')}<input required maxLength={160} value={name}
          onChange={event => { setName(event.target.value) }} /></label>}
      </fieldset>
      {failed && <div role="alert">{t(!assets ? 'assetsFailed' : video ? 'videoSaveFailed' : 'recordingFailed')}</div>}
      <footer>
        <button type="button" disabled={busy} onClick={() => { close(false) }}>{t('cancel')}</button>
        <button type="submit" disabled={disabled}>{t(busy ? 'savingImage' : heading)}</button>
      </footer>
    </form>
  </dialog>
}

function ImageDialog({ canvasId, mediaId, title, urlFor, t, actions, close }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState(title.slice(0, 160))
  const [type, setType] = useState<AssetType>('prop')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [created, setCreated] = useState<VariantId>()
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    element?.querySelector('input')?.select()
    return () => element?.close()
  }, [])
  async function save() {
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
  }
  return <dialog ref={dialog} className={css.assetDialog} aria-label={t('saveAsset')}
    onCancel={event => { event.preventDefault(); if (!busy) close(false) }}>
    <form onSubmit={event => { event.preventDefault(); void save() }}>
      <strong>{t('saveAsset')}</strong>
      <small>{t('assetHint')}</small>
      <img src={urlFor(mediaId, 'thumb')} alt={title} />
      <fieldset disabled={busy || Boolean(created)}>
        <label>{t('assetName')}<input required maxLength={160} value={name} onChange={event => { setName(event.target.value) }} /></label>
        <label>{t('assetType')}<select value={type} onChange={event => {
          const value = event.target.value
          if (value === 'character' || value === 'scene' || value === 'prop') setType(value)
        }}>
          <option value="character">{t('assetCharacter')}</option>
          <option value="scene">{t('assetScene')}</option>
          <option value="prop">{t('assetProp')}</option>
        </select></label>
        <label>{t('assetDescription')}<textarea maxLength={1000} value={description} onChange={event => { setDescription(event.target.value) }} /></label>
      </fieldset>
      {failed && <div role="alert">{t(created ? 'assetPartial' : 'assetFailed')}</div>}
      <footer>
        <button type="button" disabled={busy} onClick={() => { close(false) }}>{t('cancel')}</button>
        <button type="submit" disabled={busy || !name.trim()}>{t(busy ? 'savingImage' : 'saveImage')}</button>
      </footer>
    </form>
  </dialog>
}
