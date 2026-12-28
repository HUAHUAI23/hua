/** 配乐选择在确认前不写草稿。独立画布合成要求原件有画布节点引用。 */
import { useEffect, useRef, useState } from 'react'
import { LocalUploadMediaSchema } from '@hua/contracts'
import type { ComposeScope } from '@hua/compose/types'
import type { Soundtrack, SoundtrackList } from '../types.ts'
import type { PlaybooksLocaleKey, TranslateFn } from './locales.ts'
import type { ComposeActions } from './queries.ts'
import { mediaUrl, seconds } from './composeTime.ts'
import styles from './playbooks.module.css'
import css from './compose.module.css'

interface Props {
  scope: ComposeScope
  actions: ComposeActions
  choose: (item: Soundtrack) => void
  close: () => void
  t: TranslateFn
}

async function upload(file: File, signal: AbortSignal): Promise<Soundtrack | PlaybooksLocaleKey> {
  if (!file.size || !/\.(mp3|m4a|ogg|wav)$/i.test(file.name)) return 'composeAudioFormat'
  const response = await fetch('/api/hua.canvas.upload', { method: 'POST', body: file, signal })
  if (response.status === 413) return 'composeAudioLarge'
  if (response.status === 415) return 'composeAudioFormat'
  const body: unknown = await response.json()
  if (!response.ok) {
    const code = body && typeof body === 'object' && 'code' in body ? body.code : undefined
    if (code === 'HUA_MEDIA_TOO_LARGE') return 'composeAudioLarge'
    return code === 'HUA_MEDIA_UNSUPPORTED_TYPE' ? 'composeAudioFormat' : 'composeAudioSave'
  }
  const media = LocalUploadMediaSchema.parse(body)
  if (media.kind !== 'audio' || !media.durationMs) return 'composeAudioFormat'
  return { mediaId: media.mediaObjectId, name: file.name.trim(), durationMs: media.durationMs, mimeType: media.mimeType, source: 'canvas' }
}

/** @returns 上传文件或试听并选用已有音频的面板。 */
export function SoundtrackPicker({ scope, actions, choose, close, t }: Props) {
  const [list, setList] = useState<SoundtrackList>()
  const [attempt, retry] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<PlaybooksLocaleKey>()
  const file = useRef<HTMLInputElement>(null)
  const playing = useRef<HTMLAudioElement | null>(null)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    pending.current = controller
    void actions.audio(scope.canvasId).then(value => {
      if (!controller.signal.aborted) setList(value)
    }, () => {
      if (!controller.signal.aborted) setError('composeAudioLoad')
    })
    return () => { controller.abort() }
  }, [actions, scope.canvasId, attempt])

  async function pick(input: File | Soundtrack) {
    const signal = pending.current?.signal
    if (!list || !signal || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const item = input instanceof File ? await upload(input, signal) : input
      signal.throwIfAborted()
      if (typeof item === 'string') {
        setError(item)
        return
      }
      if (input instanceof File || (item.source === 'asset' && !scope.projectId)) {
        await actions.insertAudio(scope.canvasId, {
          mediaObjectId: item.mediaId, name: item.name.slice(0, 500) || t('composeTrack'),
          durationMs: item.durationMs, mimeType: item.mimeType, kind: 'audio',
        }, list.x)
      }
      if (!signal.aborted) choose(item)
    } catch {
      // 画布写入未确认时保留原草稿，重新打开列表可检查上传节点。
      if (!signal.aborted) setError('composeAudioSave')
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  return <div className={css.picker} aria-busy={busy}>
    <div className={css.row}>
      <strong>{t('composePickAudio')}</strong>
      <button type="button" className={styles.secondaryButton} disabled={busy} onClick={close}>{t('cancel')}</button>
      <input hidden type="file" ref={file} accept=".mp3,.wav,.m4a,.ogg" aria-label={t('composeUpload')}
        onChange={event => {
          const selected = event.target.files?.[0]
          event.target.value = ''
          if (selected) void pick(selected)
        }} />
      <button type="button" className={styles.primaryButton} disabled={busy || !list}
        onClick={() => { file.current?.click() }}>{t(busy ? 'composeUploading' : 'composeUpload')}</button>
    </div>
    <span className={css.audioHint}>{t('composeAudioHint')}</span>
    {error && <div className={css.row} role="alert">{t(error)}
      {!list && <button type="button" className={styles.secondaryButton} onClick={() => {
        setError(undefined)
        retry(attempt + 1)
      }}>{t('retry')}</button>}
    </div>}
    <div className={css.audioList}>
      {!list && !error && <progress aria-label={t('composePickAudio')} />}
      {list && !list.items.length && <span>{t('composeNoAudio')}</span>}
      {list?.items.map(item => <div className={css.row} key={item.mediaId}>
        <span>{t(item.source === 'canvas' ? 'composeFromCanvas' : 'composeFromAssets')}</span>
        <strong title={item.name}>{item.name || t('composeTrack')}</strong>
        {item.durationMs ? <>
          <span>{seconds(item.durationMs, t)}</span>
          <audio aria-label={item.name} controls preload="none" src={mediaUrl(item.mediaId)}
            onPlay={event => {
              if (playing.current !== event.currentTarget) playing.current?.pause()
              playing.current = event.currentTarget
            }}
            onError={() => { setError('composeBadMusic') }} />
        </> : <span role="alert">{t('composeBadMusic')}</span>}
        <button type="button" className={styles.secondaryButton} disabled={busy || !item.durationMs}
          aria-label={t('composeChoose') + ' ' + item.name} onClick={() => { void pick(item) }}>{t('composeChoose')}</button>
      </div>)}
    </div>
  </div>
}
