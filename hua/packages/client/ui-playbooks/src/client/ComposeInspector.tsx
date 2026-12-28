/** 只编辑当前选中的片段、音乐或字幕。 */
import type { ComposeDraft } from '@hua/compose/types'
import { useEffect, useRef, useState } from 'react'
import { mediaUrl, type Clip, type Selection } from './composeTime.ts'
import type { TranslateFn } from './locales.ts'
import styles from './playbooks.module.css'
import css from './compose.module.css'

/** @returns 选中片段的原件预览，播放至出点暂停。 */
export function ClipPreview({ clip, title, t }: { clip: Clip; title: string; t: TranslateFn }) {
  const ref = useRef<HTMLVideoElement>(null)
  const [missing, setMissing] = useState(false)
  const start = Math.max(0, clip.inMs / 1000 || 0)
  const end = clip.outMs / 1000
  useEffect(() => {
    const video = ref.current
    if (video?.readyState) video.currentTime = start
  }, [start])
  return <div className={css.player}>
    <video ref={ref} controls playsInline preload="auto" aria-label={title} src={mediaUrl(clip.mediaId)}
      muted={clip.audio === 'mute'} onLoadedMetadata={event => { event.currentTarget.currentTime = start }}
      onError={() => { setMissing(true) }} onPlay={event => {
        const video = event.currentTarget
        if (video.currentTime < start || video.currentTime >= end) video.currentTime = start
      }} onTimeUpdate={event => {
        const video = event.currentTarget
        if (!video.paused && video.currentTime >= end) {
          video.pause()
          video.currentTime = end
        }
      }} />
    {missing && <span role="alert">{t('composeBadMedia')}</span>}
  </div>
}

interface Props {
  draft: ComposeDraft
  selected: Selection
  title: string
  edit: (draft: ComposeDraft) => void
  replaceMusic: () => void
  remove: () => void
  t: TranslateFn
}

/** @returns 与预览并排的属性面板。 */
export function ComposeInspector({ draft, selected: { section, index }, title, edit, remove, replaceMusic, t }: Props) {
  function time(label: string, ms: number, change: (ms: number) => void) {
    return <label>{label}
      <span className={css.time}>
        <input className={styles.textInput} type="number" min={0} step={0.1} required aria-label={label}
          value={Number.isFinite(ms) ? Math.round(ms / 100) / 10 : ''}
          onChange={event => { change(Math.round(event.currentTarget.valueAsNumber * 10) * 100) }} />
        {t('composeSecond')}
      </span>
    </label>
  }
  const clip = section === 'clips' && draft.clips[index]
  const music = section === 'tracks' && draft.tracks[index]
  const caption = section === 'captions' && draft.captions[index]
  const patchClip = (patch: Partial<Clip>) => {
    if (clip) edit({ ...draft, clips: draft.clips.with(index, { ...clip, ...patch }) })
  }
  const patchMusic = (patch: Partial<ComposeDraft['tracks'][number]>) => {
    if (music) edit({ ...draft, tracks: draft.tracks.with(index, { ...music, ...patch }) })
  }
  const patchCaption = (patch: Partial<ComposeDraft['captions'][number]>) => {
    if (caption) edit({ ...draft, captions: draft.captions.with(index, { ...caption, ...patch }) })
  }
  return <div className={css.inspector}>
    <div className={css.row}>
      <strong title={title}>{title}</strong>
      <button className={styles.inlineButton} type="button" onClick={remove}>{t('composeRemove')}</button>
    </div>
    <div className={css.fields}>
      {clip && <>
        {time(t('composeIn'), clip.inMs, inMs => { patchClip({ inMs }) })}
        {time(t('composeOut'), clip.outMs, outMs => { patchClip({ outMs }) })}
        {index < draft.clips.length - 1 &&
          time(t('composeFade'), clip.dissolveMs, dissolveMs => { patchClip({ dissolveMs }) })}
        <label className={css.mute}><input type="checkbox" checked={clip.audio === 'mute'}
          onChange={event => { patchClip({ audio: event.target.checked ? 'mute' : 'keep' }) }} />{t('composeMute')}</label>
      </>}
      {music && <>
        <button type="button" className={[styles.secondaryButton, css.full].join(' ')} onClick={replaceMusic}>
          {t('composeReplace')}
        </button>
        {time(t('composeIn'), music.inMs, inMs => { patchMusic({ inMs }) })}
        {time(t('composeOut'), music.outMs, outMs => { patchMusic({ outMs }) })}
        {time(t('composeAt'), music.atMs, atMs => { patchMusic({ atMs }) })}
        <label>{t('composeGain')}<input className={styles.textInput} type="number" min={0} max={200} step={1}
          value={Number.isFinite(music.gain) ? Number((music.gain * 100).toFixed(2)) : ''}
          onChange={event => { patchMusic({ gain: event.currentTarget.valueAsNumber / 100 }) }} /></label>
      </>}
      {caption && <>
        {time(t('composeIn'), caption.startMs, startMs => { patchCaption({ startMs }) })}
        {time(t('composeOut'), caption.endMs, endMs => { patchCaption({ endMs }) })}
        <label className={css.full}>{t('composeText')}<textarea className={styles.textInput} value={caption.text}
          onChange={event => { patchCaption({ text: event.target.value }) }} /></label>
      </>}
    </div>
  </div>
}
