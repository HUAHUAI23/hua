/** Canvas media targets are captured when the dialog opens, even if a new run finishes. */
import { useEffect, useRef, useState } from 'react'
import { IconCheckOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { CanvasNode } from '@hua/contracts'
import type { CanvasId, MediaObjectId } from '@hua/ids'
import type { AssetType, VariantId } from '@hua/story-assets/types'
import type { CanvasNodeUiProps } from './node-registry.ts'
import { resolveEffectiveMediaId } from './version-gallery-model.ts'
import css from './surface.module.css'

export interface AssetActions {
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

export function NodeAssetDialog({ canvasId, mediaId, title, urlFor, t, actions, close }: Pick<CanvasNodeUiProps, 'urlFor' | 't'> & {
  canvasId: CanvasId; mediaId: MediaObjectId; title: string; actions: AssetActions; close: (saved: boolean) => void
}) {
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
