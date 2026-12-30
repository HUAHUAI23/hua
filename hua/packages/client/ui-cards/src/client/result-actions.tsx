/** Actions belong to a specific output, even after a later generation on the same node. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CanvasId, MediaObjectId, NodeId } from '@hua/ids'
import type { AssetType, VariantId } from '@hua/story-assets/types'
import { Field, Select, TextInput } from '@hua/ui-kit/client'
import { useCallback, useState, type ChangeEvent } from 'react'
import type { CardTaskMedia } from '../types.ts'
import { ASSET_TYPE_KEYS } from './asset-changed-card.tsx'
import css from './cards.module.css'

/** The layout owns the active input. Regeneration uses the same Session and spend policy as a typed request. */
export interface ResultActions {
  edit(session: SessionId, canvas: CanvasId, node: NodeId, label: string, ref: string): Promise<boolean>
  regenerate(session: SessionId, prompt: string): Promise<void>
  createAsset(canvas: CanvasId, type: AssetType, name: string, video?: MediaObjectId): Promise<VariantId>
  attachImage(variant: VariantId, media: MediaObjectId): Promise<void>
}

interface Props {
  session: SessionId
  canvas: CanvasId
  node: NodeId
  item: CardTaskMedia
  index: number
  video: boolean
  actions: ResultActions
  t: PropsLocale<'huaCards'>['t']
}

/**
 * @param props - Displayed Session and the chosen media within the task.
 * @returns Per-output controls and inline asset form.
 */
export function ResultActionsRow({ session, canvas, node, item, index, video, actions, t }: Props) {
  const label = t(video ? 'videoResult' : 'imageResult', { number: String(index + 1) })
  const ref = `@[${label} · ${item.id}](node:${node})`
  const [form, setForm] = useState(false)
  const [type, setType] = useState<AssetType>('scene')
  const [name, setName] = useState(label)
  const changeName = useCallback((event: ChangeEvent<HTMLInputElement>) => { setName(event.target.value) }, [])
  const [pending, setPending] = useState<'edit' | 'regenerate' | 'save'>()
  const [failure, setFailure] = useState<'editFailed' | 'regenerateFailed' | 'saveFailed' | 'attachFailed'>()
  const [saved, setSaved] = useState(false)
  const [created, setCreated] = useState<VariantId>()
  const busy = pending !== undefined

  const request = async (action: 'edit' | 'regenerate') => {
    if (busy) return
    setPending(action)
    setFailure(undefined)
    try {
      if (action === 'edit') {
        if (!await actions.edit(session, canvas, node, label, ref)) setFailure('editFailed')
      } else {
        await actions.regenerate(session, t('regenerateRequest', { ref, canvas }))
      }
    } catch {
      setFailure(action === 'edit' ? 'editFailed' : 'regenerateFailed')
    } finally {
      setPending(undefined)
    }
  }

  const save = async () => {
    if (busy || !name.trim()) return
    setFailure(undefined)
    setPending('save')
    let variant = created
    try {
      variant ??= await actions.createAsset(canvas, type, name.trim(), video ? item.id : undefined)
      if (!video) {
        setCreated(variant)
        await actions.attachImage(variant, item.id)
      }
      setSaved(true)
      setForm(false)
    } catch {
      setFailure(variant ? 'attachFailed' : 'saveFailed')
    } finally {
      setPending(undefined)
    }
  }

  return <>
    <button type="button" disabled={busy} onClick={() => { void request('edit') }}>{t('editResult')}</button>
    <button type="button" disabled={busy} onClick={() => { void request('regenerate') }}>
      {t(pending === 'regenerate' ? 'sending' : 'regenerate')}
    </button>
    <a href={item.fullUrl} download={item.fileName ?? label}>{t('downloadResult')}</a>
    {saved ? <span role="status">{t('saved')}</span> : <button type="button" disabled={busy} aria-expanded={form}
      onClick={() => { setForm(!form); setFailure(undefined) }}>{t('saveResult')}</button>}
    {form && <form className={css.assetForm} aria-label={t('saveResult')} onSubmit={event => {
      event.preventDefault()
      void save()
    }}>
      <Field label={t('assetName')}>
        <TextInput required maxLength={160} value={name} disabled={busy || !!created} onChange={changeName} />
      </Field>
      <Field label={t('assetType')}>
        <Select<AssetType> value={type} disabled={busy || !!created} onChange={setType}
          options={(['character', 'scene', 'prop'] as const).map(value => ({ value, label: t(ASSET_TYPE_KEYS[value]) }))} />
      </Field>
      <button type="submit" disabled={busy || !name.trim()}>{t(pending === 'save' ? 'saving' : created ? 'retry' : 'save')}</button>
      <button type="button" disabled={busy} onClick={() => { setForm(false); setFailure(undefined) }}>{t('dismiss')}</button>
    </form>}
    {failure && <p role="alert">{t(failure)}</p>}
  </>
}
